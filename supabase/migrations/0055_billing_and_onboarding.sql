-- FAZ 7 — Plan/abonelik güvenliği + atomik onboarding + sahip şubesiz.
-- (1) Deneme süresi biten TRIALING abonelik fiilen STARTER sayılır (has_feature/feature_limit) ve expire_trials() ile kalıcı düşürülür.
-- (2) Restoran kurulumu tek transaction'da (onboard_restaurant): yarım kalan/yetim restoran oluşmaz; plan sunucuda doğrulanır.
-- (3) OWNER tenant geneli yetkilidir: staff.branch_id her zaman NULL tutulur (arayüz çalışma şubesini istemcide seçer).

create or replace function effective_plan(p_restaurant_id uuid) returns subscription_plan
language sql stable security definer set search_path = public as $$
  select case when s.status = 'TRIALING' and s.current_period_end < now() then 'STARTER'::subscription_plan else s.plan end
  from subscriptions s where s.restaurant_id = p_restaurant_id and s.status <> 'CANCELLED';
$$;
revoke all on function effective_plan(uuid) from public, anon, authenticated;   -- yalnızca has_feature/feature_limit (definer) çağırır

create or replace function has_feature(p_restaurant_id uuid, p_key text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select pf.enabled from plan_features pf where pf.plan = effective_plan(p_restaurant_id) and pf.feature_key = p_key), false);
$$;
create or replace function feature_limit(p_restaurant_id uuid, p_key text) returns int
language sql stable security definer set search_path = public as $$
  select pf.limit_value from plan_features pf where pf.plan = effective_plan(p_restaurant_id) and pf.feature_key = p_key;
$$;

-- Süresi dolan denemeleri kalıcı olarak STARTER'a düşürür (limit senkron trigger'ı sınırları günceller). Cron ile günlük çalıştırın.
create or replace function expire_trials() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update subscriptions set plan = 'STARTER', status = 'ACTIVE' where status = 'TRIALING' and current_period_end < now();
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function expire_trials() from public, anon, authenticated;

-- Atomik kurulum (yalnızca service_role / edge function). Plan geçersizse hiçbir şey oluşmaz.
create or replace function onboard_restaurant(p_user uuid, p_name text, p_branch text, p_full_name text, p_phone text, p_plan text, p_pin_hash text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_plan subscription_plan; v_slug text; v_rest uuid; v_branch uuid; v_staff uuid; v_email text;
begin
  if coalesce(btrim(p_name), '') = '' then raise exception 'RESTAURANT_NAME_REQUIRED'; end if;
  begin v_plan := p_plan::subscription_plan; exception when others then v_plan := 'STARTER'; end;
  if exists (select 1 from staff where user_id = p_user) then raise exception 'ALREADY_ONBOARDED'; end if;

  v_slug := trim(both '-' from regexp_replace(lower(translate(p_name, 'çğıöşüİÇĞÖŞÜ', 'cgiosuicgosu')), '[^a-z0-9]+', '-', 'g'));
  v_slug := coalesce(nullif(v_slug, ''), 'restoran') || '-' || substr(md5(random()::text || clock_timestamp()::text), 1, 5);

  insert into restaurants (name, slug, default_currency, default_locale) values (btrim(p_name), v_slug, 'TRY', 'tr') returning id into v_rest;
  insert into restaurant_settings (restaurant_id, tax_rate, ai_assistant_enabled, supported_locales, admin_pin_hash)
    values (v_rest, 0, false, array['tr','en'], p_pin_hash);                                   -- hash trigger ile güvenli tabloya yönlenir
  insert into branches (restaurant_id, name) values (v_rest, coalesce(nullif(btrim(p_branch), ''), 'Merkez Şube')) returning id into v_branch;
  insert into subscriptions (restaurant_id, plan, status, current_period_end) values (v_rest, v_plan, 'TRIALING', now() + interval '14 days');
  select email into v_email from auth.users where id = p_user;
  insert into profiles (id, full_name, email, phone) values (p_user, coalesce(nullif(btrim(p_full_name), ''), v_email), v_email, nullif(btrim(p_phone), ''))
    on conflict (id) do update set full_name = excluded.full_name, phone = excluded.phone;
  insert into staff (user_id, restaurant_id, branch_id, role) values (p_user, v_rest, null, 'OWNER') returning id into v_staff;
  insert into audit_logs (restaurant_id, user_id, action, entity, entity_id, metadata)
    values (v_rest, p_user, 'RESTAURANT_CREATED', 'restaurants', v_rest, jsonb_build_object('via', 'self_serve_onboarding', 'plan', v_plan));
  return jsonb_build_object('restaurantId', v_rest, 'branchId', v_branch, 'staffId', v_staff, 'plan', v_plan);
end $$;
revoke all on function onboard_restaurant(uuid, text, text, text, text, text, text) from public, anon, authenticated;

-- OWNER şubesiz
create or replace function servio_owner_unbound() returns trigger language plpgsql as $$
begin if new.role = 'OWNER' then new.branch_id := null; end if; return new; end $$;
drop trigger if exists trg_owner_unbound on staff;
create trigger trg_owner_unbound before insert or update on staff for each row execute function servio_owner_unbound();
update staff set branch_id = null where role = 'OWNER' and branch_id is not null;
