-- FAZ 5/7 (ek) — (1) Müşteri AI için OTURUM tabanlı hız sınırı, (2) meslektaş profil sızıntısının kapatılması.
--
-- (1) Oturum modeli (masa + cihaz bazlı; cihaz = Worker'ın ürettiği IP+UA özeti):
--     * Oturum 3 dk. Bu sürede en fazla 5 soru. Sınır aşılırsa → 5 dk beklemesi söylenir (retry_after).
--     * Tekrar ihlalde bekleme büyür: 5 → 10 → 15 dk (üst sınır). Bir saat sorunsuz geçerse ihlal sayacı sıfırlanır.
--     * Oturum sınır altında biterse (kuralına uyan müşteri) sonraki oturum +1 dk uzar (3→4→5 dk) ve sınır +1 artar (5→6→7).
--     * Ek olarak MASA başına tüm cihazlar için oturum sınırı (15 soru / 3 dk) ve mevcut saatlik/günlük/aylık tavanlar sürer.
--     * Bekleme durumu istisna FIRLATMADAN döner (istisna işlemi geri alır ve sayacı silerdi).
create table if not exists ai_rate_state (
  rl_key text primary key,
  window_start timestamptz not null default now(),
  window_seconds int not null default 180 check (window_seconds between 180 and 300),
  cnt int not null default 0,
  strikes int not null default 0,
  last_strike_at timestamptz,
  blocked_until timestamptz
);
alter table ai_rate_state enable row level security;                      -- politika yok: yalnızca SECURITY DEFINER fonksiyonlar
revoke all on ai_rate_state from anon, authenticated;

-- 0 = geçebilir; >0 = beklemesi gereken saniye (bu çağrı SAYILMAZ)
create or replace function _ai_session_gate(p_key text, p_base_limit int) returns int
language plpgsql security definer set search_path = public as $$
declare s ai_rate_state%rowtype; v_now timestamptz := clock_timestamp(); v_limit int; v_wait int;
begin
  insert into ai_rate_state (rl_key, window_start) values (p_key, v_now) on conflict (rl_key) do nothing;
  select * into s from ai_rate_state where rl_key = p_key for update;

  if s.blocked_until is not null and s.blocked_until > v_now then return ceil(extract(epoch from s.blocked_until - v_now))::int; end if;
  if s.strikes > 0 and s.last_strike_at < v_now - interval '1 hour' then s.strikes := 0; end if;

  if v_now >= s.window_start + make_interval(secs => s.window_seconds) then          -- oturum bitti
    v_limit := p_base_limit + (s.window_seconds - 180) / 60;
    if s.cnt > 0 and s.cnt < v_limit then s.window_seconds := least(300, s.window_seconds + 60);   -- kurala uydu → +1 dk
    elsif s.cnt = 0 then s.window_seconds := 180; end if;
    s.window_start := v_now; s.cnt := 0;
  end if;

  v_limit := p_base_limit + (s.window_seconds - 180) / 60;
  if s.cnt >= v_limit then                                                             -- sınır aşıldı → bekleme
    s.strikes := s.strikes + 1; v_wait := least(900, 300 * s.strikes);
    update ai_rate_state set strikes = s.strikes, last_strike_at = v_now, blocked_until = v_now + make_interval(secs => v_wait), window_seconds = 180, cnt = 0, window_start = v_now where rl_key = p_key;
    return v_wait;
  end if;
  update ai_rate_state set window_start = s.window_start, window_seconds = s.window_seconds, cnt = s.cnt + 1, strikes = s.strikes, blocked_until = null where rl_key = p_key;
  return 0;
end $$;
revoke all on function _ai_session_gate(text, int) from public, anon, authenticated;

-- Müşteri AI: (uuid) yerine (uuid, text) imzası; eski dakikalık sınır oturum modeline devredildi.
drop function if exists ai_customer_begin(uuid);
create or replace function ai_customer_begin(p_qr_token uuid, p_client text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare t tables%rowtype; r restaurants%rowtype; v_call uuid; v_items jsonb; v_salon text; v_branch text; v_wait int; v_dev text := left(regexp_replace(coalesce(p_client, '-'), '[^A-Za-z0-9_-]', '', 'g'), 64);
begin
  select * into t from tables where qr_token = p_qr_token;
  if not found then raise exception 'INVALID_TABLE'; end if;
  v_wait := greatest(_ai_session_gate('T:' || p_qr_token::text, 15), _ai_session_gate('D:' || p_qr_token::text || ':' || v_dev, 5));
  if v_wait > 0 then return jsonb_build_object('ok', false, 'error', 'RATE_LIMITED', 'retry_after', v_wait); end if;
  select * into r from restaurants where id = t.restaurant_id;
  select name into v_salon from salons where id = t.salon_id;
  select name into v_branch from branches where id = t.branch_id;
  v_call := _ai_consume(t.restaurant_id, 'CUSTOMER', p_qr_token::text || ':' || v_dev, t.branch_id, t.id);
  select coalesce(jsonb_agg(x order by (x->>'popular')::boolean desc, x->>'name'), '[]'::jsonb) into v_items from (
    select jsonb_build_object('id', mi.id, 'name', mi.name, 'description', left(coalesce(mi.description, ''), 160), 'price', coalesce(mi.discounted_price, mi.price),
             'category', mc.name, 'tags', mi.tags, 'ingredients', mi.ingredients, 'allergens', mi.allergens, 'dietary', mi.dietary_tags,
             'temperature', mi.temperature, 'sweetness', mi.sweetness, 'spice', mi.spice_level, 'popular', mi.is_popular) as x
    from menu_items mi join menu_categories mc on mc.id = mi.category_id
    where mi.restaurant_id = t.restaurant_id and mi.is_available and mc.is_active and (mi.branch_id is null or mi.branch_id = t.branch_id) and (mc.branch_id is null or mc.branch_id = t.branch_id)
    order by mi.is_popular desc, mi.name limit 150) q;
  return jsonb_build_object('ok', true, 'call_id', v_call, 'restaurant', r.name, 'table', jsonb_build_object('label', t.label, 'salon', v_salon, 'area', t.area, 'capacity', t.capacity), 'branch', v_branch,
                            'currency', r.default_currency, 'locale', r.default_locale, 'items', v_items);
end $$;
revoke all on function ai_customer_begin(uuid, text) from public;
grant execute on function ai_customer_begin(uuid, text) to anon, authenticated;

-- _ai_close/_ai_consume anahtarı artık "token:cihaz" olduğundan finish de aynı anahtarı kabul etmeli: finish token'ı doğrular, cihazı call kaydından alır.
create or replace function ai_customer_finish(p_qr_token uuid, p_call uuid, p_conversation uuid, p_user_message text, p_reply text, p_item_ids uuid[], p_ok boolean default true)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c ai_calls%rowtype; v_conv uuid; v_ids uuid[]; v_msg uuid; v_key text;
begin
  select rl_key into v_key from ai_calls where id = p_call and kind = 'CUSTOMER';
  if v_key is null or split_part(v_key, ':', 1) <> p_qr_token::text then raise exception 'INVALID_AI_CALL'; end if;
  c := _ai_close(p_call, 'CUSTOMER', v_key, p_ok, null);
  if not p_ok then return jsonb_build_object('ok', false); end if;
  select coalesce(array_agg(mi.id), '{}') into v_ids from (
    select mi.id from menu_items mi join menu_categories mc on mc.id = mi.category_id
    where mi.id = any (coalesce(p_item_ids, '{}')) and mi.restaurant_id = c.restaurant_id and mi.is_available and mc.is_active and (mi.branch_id is null or mi.branch_id = c.branch_id) limit 3) mi;
  v_conv := _ai_record(c, p_conversation, null, p_user_message, p_reply);
  select id into v_msg from ai_messages where conversation_id = v_conv and role = 'assistant' order by created_at desc limit 1;
  insert into ai_recommendations (ai_message_id, menu_item_id, reason) select v_msg, unnest(v_ids), null;
  return jsonb_build_object('ok', true, 'conversation_id', v_conv, 'item_ids', to_jsonb(v_ids));
end $$;

-- _ai_consume: müşteri için dakikalık sınır kaldırıldı (oturum modeli devraldı); saatlik cihaz tavanı + günlük restoran tavanı + aylık kota sürer.
create or replace function _ai_consume(p_restaurant uuid, p_kind text, p_key text, p_branch uuid, p_table uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare s restaurant_settings%rowtype; v_quota int; v_used int; v_id uuid; v_month date := date_trunc('month', now())::date;
begin
  select * into s from restaurant_settings where restaurant_id = p_restaurant;
  if not found or not coalesce(s.ai_assistant_enabled, false) then raise exception 'AI_DISABLED'; end if;
  if not has_feature(p_restaurant, case when p_kind = 'MANAGER' then 'ai_manager' else 'ai_menu' end) then raise exception 'FEATURE_NOT_IN_PLAN'; end if;
  if p_kind = 'MANAGER' then
    if (select count(*) from ai_calls where rl_key = p_key and created_at > now() - interval '1 minute') >= 20
       or (select count(*) from ai_calls where rl_key = p_key and created_at > now() - interval '1 hour') >= 160 then raise exception 'RATE_LIMITED'; end if;
  else
    if (select count(*) from ai_calls where rl_key = p_key and created_at > now() - interval '1 hour') >= 40 then raise exception 'RATE_LIMITED'; end if;
    if (select count(*) from ai_calls where restaurant_id = p_restaurant and kind = 'CUSTOMER' and created_at > now() - interval '1 day') >= s.ai_daily_public_limit then raise exception 'AI_DAILY_LIMIT'; end if;
  end if;
  v_quota := feature_limit(p_restaurant, 'ai_monthly_quota');
  insert into subscription_usage (restaurant_id, period_start, ai_requests_used) values (p_restaurant, v_month, 0) on conflict (restaurant_id, period_start) do nothing;
  select ai_requests_used into v_used from subscription_usage where restaurant_id = p_restaurant and period_start = v_month for update;
  if v_quota is not null and v_used >= v_quota then raise exception 'AI_QUOTA_EXCEEDED'; end if;
  update subscription_usage set ai_requests_used = v_used + 1 where restaurant_id = p_restaurant and period_start = v_month;
  insert into ai_calls (restaurant_id, branch_id, table_id, kind, rl_key) values (p_restaurant, p_branch, p_table, p_kind, p_key) returning id into v_id;
  return v_id;
end $$;

-- (2) Meslektaş profil sızıntısı: her personel (garson/mutfak dahil) tüm ekibin ad/telefon/e-postasını okuyabiliyordu.
--     Artık herkes yalnızca KENDİ profilini; OWNER/MANAGER/ADMIN ise kendi restoranındaki ekibin profillerini (yönetim paneli listesi) okur.
drop policy if exists "colleagues_read_profiles" on profiles;
create policy "colleagues_read_profiles" on profiles for select using (
  id in (select st.user_id from staff st where auth_has_role(st.restaurant_id, array['OWNER','MANAGER','ADMIN']::staff_role[]))
);
