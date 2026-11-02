-- FAZ P1–P4 — Müşteri yeniden etkileşim (Web Push) altyapısı.
-- İLKELER: (1) Cihaz kaydı YALNIZCA müşteri açıkça onay verdikten sonra oluşur (o zamana kadar yalnızca kimliksiz toplu masa okutma sayacı).
--          (2) İstemci bu tablolara HİÇ erişemez (RLS kapalı, politika yok); yalnızca aşağıdaki SECURITY DEFINER RPC'ler / service_role.
--          (3) Cihaz kimliği = rastgele device_id + gizli anahtar (sunucuda yalnızca SHA-256 özeti). İsim/telefon toplanmaz.
--          (4) Push endpoint'i yalnızca bilinen push servis sağlayıcılarına ait https adresi olabilir (SSRF koruması).
--          (5) Aynı bildirim aynı "gelmeme dönemi" için tek kez: unique(cihaz, adım, visit_epoch). Yeni ziyaret = yeni epoch, bekleyenler iptal.

-- ---------------------------------------------------------------- ayarlar / plan / izin
alter table restaurant_settings
  add column if not exists push_marketing_enabled boolean not null default false,
  add column if not exists push_quiet_start time not null default '22:00',
  add column if not exists push_quiet_end time not null default '09:00',
  add column if not exists push_max_per_week int not null default 2 check (push_max_per_week between 1 and 7),
  add column if not exists push_min_gap_hours int not null default 48 check (push_min_gap_hours between 1 and 720);

insert into plan_features (plan, feature_key, enabled, limit_value) values
  ('STARTER', 'customer_push', false, null), ('PRO', 'customer_push', true, null), ('BUSINESS', 'customer_push', true, null)
on conflict (plan, feature_key) do nothing;
insert into permissions (code, description) values ('can_manage_marketing', 'Müşteri bildirimleri / yeniden etkileşim ayarlarını yönetebilir') on conflict (code) do nothing;

-- ---------------------------------------------------------------- tablolar
create table customer_devices (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  device_id uuid not null,
  secret_hash text not null,
  push_endpoint text, p256dh text, auth text,
  push_status text not null default 'ACTIVE' check (push_status in ('ACTIVE', 'EXPIRED')),
  locale text not null default 'tr' check (locale in ('tr', 'en', 'ar')),
  last_table_id uuid references tables(id) on delete set null,
  first_visit_at timestamptz not null default now(),
  last_visit_at timestamptz not null default now(),
  last_activity_at timestamptz not null default now(),
  visit_count int not null default 1,
  consented_at timestamptz not null default now(),
  consent_version text not null,
  last_push_at timestamptz,
  push_count int not null default 0,
  customer_id uuid references customers(id) on delete set null,          -- ileride CRM bağlantısı (isteğe bağlı, rıza ile)
  unique (restaurant_id, device_id)
);
create unique index uq_customer_devices_endpoint on customer_devices(restaurant_id, push_endpoint) where push_endpoint is not null;
create index idx_customer_devices_due on customer_devices(restaurant_id, last_visit_at) where push_status = 'ACTIVE';

create table customer_visits (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  device_uuid uuid not null references customer_devices(id) on delete cascade,
  table_id uuid references tables(id) on delete set null,
  visited_at timestamptz not null default now()
);
create index idx_customer_visits_rest_time on customer_visits(restaurant_id, visited_at);
create index idx_customer_visits_device on customer_visits(device_uuid, visited_at);

create table table_scan_stats (                                            -- kimliksiz toplu okutma sayacı (rıza gerekmez, kişisel veri yok)
  table_id uuid not null references tables(id) on delete cascade,
  day date not null,
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  scans int not null default 0,
  primary key (table_id, day)
);
create index idx_table_scan_stats_rest on table_scan_stats(restaurant_id, day);

create table push_daily_counters (
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  day date not null,
  opt_ins int not null default 0,
  opt_outs int not null default 0,
  primary key (restaurant_id, day)
);

create table reengagement_steps (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  step_no smallint not null check (step_no between 1 and 5),
  after_days int not null check (after_days between 1 and 90),
  messages jsonb not null,                                                 -- {"tr":{"title":..,"body":..},"en":{..},"ar":{..}}; yer tutucular: {restaurant} {coupon}
  coupon_code text,
  is_active boolean not null default true,
  unique (restaurant_id, step_no)
);

create table notification_outbox (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  device_uuid uuid not null references customer_devices(id) on delete cascade,
  step_id uuid references reengagement_steps(id) on delete set null,
  campaign_id uuid,                                                        -- ileride kampanyalar için ayrıldı
  kind text not null default 'REENGAGEMENT',
  visit_epoch timestamptz not null,
  payload jsonb not null,
  status text not null default 'PENDING' check (status in ('PENDING', 'SENDING', 'SENT', 'FAILED', 'EXPIRED', 'CANCELLED')),
  scheduled_for timestamptz not null,
  attempts int not null default 0,
  claimed_at timestamptz, sent_at timestamptz, error text, cancel_reason text,
  created_at timestamptz not null default now()
);
create unique index uq_outbox_once on notification_outbox(device_uuid, step_id, visit_epoch) where step_id is not null;
create index idx_outbox_due on notification_outbox(scheduled_for) where status in ('PENDING', 'SENDING');
create index idx_outbox_rest on notification_outbox(restaurant_id, created_at);

do $$ declare t text; begin
  foreach t in array array['customer_devices', 'customer_visits', 'table_scan_stats', 'push_daily_counters', 'reengagement_steps', 'notification_outbox'] loop
    execute format('alter table %I enable row level security', t);
    execute format('revoke all on %I from anon, authenticated', t);
  end loop;
end $$;
create trigger trg_audit_row after insert or update or delete on reengagement_steps for each row execute function audit_row_change();

-- ---------------------------------------------------------------- yardımcılar (istemciye kapalı)
create or replace function _push_endpoint_ok(p text) returns boolean language sql immutable as $$
  select p is not null and length(p) between 20 and 1024
    and p ~ '^https://(fcm\.googleapis\.com|[a-z0-9-]+\.push\.services\.mozilla\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9.-]+\.push\.apple\.com|[a-z0-9.-]+\.notify\.windows\.com)/[A-Za-z0-9_\-/=.~%+:?&]+$'
$$;
revoke all on function _push_endpoint_ok(text) from public, anon, authenticated;

create or replace function _device_auth(p_restaurant uuid, p_device uuid, p_secret text) returns customer_devices
language plpgsql security definer set search_path = public as $$
declare d customer_devices%rowtype;
begin
  select * into d from customer_devices where restaurant_id = p_restaurant and device_id = p_device;
  if not found or d.secret_hash <> encode(extensions.digest(coalesce(p_secret, ''), 'sha256'), 'hex') then return null; end if;
  return d;
end $$;
revoke all on function _device_auth(uuid, uuid, text) from public, anon, authenticated;

create or replace function _push_message(p_messages jsonb, p_locale text, p_restaurant text, p_coupon text) returns jsonb
language sql immutable as $$
  select jsonb_build_object(
    'title', replace(replace(coalesce(m->>'title', ''), '{restaurant}', p_restaurant), '{coupon}', coalesce(p_coupon, '')),
    'body',  replace(replace(coalesce(m->>'body', ''),  '{restaurant}', p_restaurant), '{coupon}', coalesce(p_coupon, '')))
  from (select coalesce(p_messages->p_locale, p_messages->'tr', p_messages->'en', p_messages->'ar') m) x
$$;
revoke all on function _push_message(jsonb, text, text, text) from public, anon, authenticated;

-- Sessiz saat (restoran saat diliminde) içindeyse bir sonraki bitişe erteler.
create or replace function _push_send_time(p_now timestamptz, p_tz text, p_qs time, p_qe time) returns timestamptz
language plpgsql immutable as $$
declare v_local timestamp := p_now at time zone p_tz; v_t time := (p_now at time zone p_tz)::time; v_quiet boolean; v_day date := (p_now at time zone p_tz)::date;
begin
  if p_qs = p_qe then return p_now; end if;
  v_quiet := case when p_qs > p_qe then (v_t >= p_qs or v_t < p_qe) else (v_t >= p_qs and v_t < p_qe) end;
  if not v_quiet then return p_now; end if;
  if p_qs > p_qe and v_t >= p_qs then v_day := v_day + 1; end if;             -- gece yarısından önceyse ertesi günün bitişi
  return (v_day + p_qe) at time zone p_tz;
end $$;
revoke all on function _push_send_time(timestamptz, text, time, time) from public, anon, authenticated;

-- ---------------------------------------------------------------- P1: kimliksiz okutma sayacı (anon)
create or replace function record_scan(p_qr_token uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare t tables%rowtype; s restaurant_settings%rowtype; v_day date;
begin
  select * into t from tables where qr_token = p_qr_token;
  if not found then raise exception 'INVALID_TABLE'; end if;
  v_day := (now() at time zone coalesce((select timezone from restaurants where id = t.restaurant_id), 'Europe/Istanbul'))::date;
  insert into table_scan_stats (table_id, day, restaurant_id, scans) values (t.id, v_day, t.restaurant_id, 1)
    on conflict (table_id, day) do update set scans = table_scan_stats.scans + 1;
  select * into s from restaurant_settings where restaurant_id = t.restaurant_id;
  return jsonb_build_object('restaurant_id', t.restaurant_id, 'push_enabled', coalesce(s.push_marketing_enabled, false) and has_feature(t.restaurant_id, 'customer_push'), 'consent_version', 'v1');
end $$;

-- ---------------------------------------------------------------- P2: onay + abonelik (anon)
create or replace function register_device(p_qr_token uuid, p_device_id uuid, p_secret text, p_endpoint text, p_p256dh text, p_auth text, p_locale text, p_consent_version text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare t tables%rowtype; s restaurant_settings%rowtype; d customer_devices%rowtype; v_wait int; v_loc text := case when p_locale in ('tr', 'en', 'ar') then p_locale else 'tr' end; v_day date := current_date; v_new boolean;
begin
  select * into t from tables where qr_token = p_qr_token;
  if not found then raise exception 'INVALID_TABLE'; end if;
  select * into s from restaurant_settings where restaurant_id = t.restaurant_id;
  if not coalesce(s.push_marketing_enabled, false) or not has_feature(t.restaurant_id, 'customer_push') then raise exception 'MARKETING_DISABLED'; end if;
  if p_device_id is null or coalesce(length(p_secret), 0) not between 32 and 128 or p_secret !~ '^[A-Za-z0-9_-]+$' then raise exception 'INVALID_DEVICE'; end if;
  if not _push_endpoint_ok(p_endpoint) then raise exception 'INVALID_ENDPOINT'; end if;
  if coalesce(length(p_p256dh), 0) not between 60 and 140 or coalesce(length(p_auth), 0) not between 16 and 40 or p_p256dh !~ '^[A-Za-z0-9_=-]+$' or p_auth !~ '^[A-Za-z0-9_=-]+$' then raise exception 'INVALID_KEYS'; end if;
  if coalesce(length(p_consent_version), 0) not between 1 and 20 then raise exception 'CONSENT_REQUIRED'; end if;
  v_wait := _ai_session_gate('R:' || p_qr_token::text, 20, 0, 600, 600);         -- masa başına kayıt hız sınırı (istisna değil, dönüş: sayaç korunur)
  if v_wait > 0 then return jsonb_build_object('ok', false, 'error', 'RATE_LIMITED', 'retry_after', v_wait); end if;

  select * into d from customer_devices where restaurant_id = t.restaurant_id and device_id = p_device_id;
  v_new := not found;
  if not v_new and d.secret_hash <> encode(extensions.digest(p_secret, 'sha256'), 'hex') then raise exception 'INVALID_DEVICE'; end if;   -- başkasının cihaz kaydı devralınamaz
  -- aynı endpoint başka cihaz kaydındaysa (localStorage silinmiş): eski kaydı sil (bir endpoint = bir kayıt)
  delete from customer_devices where restaurant_id = t.restaurant_id and push_endpoint = p_endpoint and device_id <> p_device_id;
  insert into customer_devices (restaurant_id, device_id, secret_hash, push_endpoint, p256dh, auth, push_status, locale, last_table_id, consent_version)
    values (t.restaurant_id, p_device_id, encode(extensions.digest(p_secret, 'sha256'), 'hex'), p_endpoint, p_p256dh, p_auth, 'ACTIVE', v_loc, t.id, p_consent_version)
    on conflict (restaurant_id, device_id) do update
      set push_endpoint = excluded.push_endpoint, p256dh = excluded.p256dh, auth = excluded.auth, push_status = 'ACTIVE', locale = excluded.locale,
          last_table_id = excluded.last_table_id, consent_version = excluded.consent_version;
  if v_new then
    insert into push_daily_counters (restaurant_id, day, opt_ins) values (t.restaurant_id, v_day, 1) on conflict (restaurant_id, day) do update set opt_ins = push_daily_counters.opt_ins + 1;
  end if;
  return jsonb_build_object('ok', true, 'status', 'ACTIVE');
end $$;

-- ---------------------------------------------------------------- P1/P4: ziyaret (anon; cihaz kimlik doğrulamalı)
create or replace function record_visit(p_qr_token uuid, p_device_id uuid, p_secret text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare t tables%rowtype; d customer_devices%rowtype; v_new boolean;
begin
  select * into t from tables where qr_token = p_qr_token;
  if not found then raise exception 'INVALID_TABLE'; end if;
  d := _device_auth(t.restaurant_id, p_device_id, p_secret);
  if d.id is null then return jsonb_build_object('ok', false, 'error', 'UNKNOWN_DEVICE'); end if;        -- istemci yerel kaydı siler
  v_new := d.last_activity_at <= now() - interval '3 hours';                                              -- yeni "ziyaret" = ≥3 saat sessizlikten sonraki okutma
  update customer_devices set last_visit_at = now(), last_activity_at = now(), last_table_id = t.id, visit_count = visit_count + case when v_new then 1 else 0 end where id = d.id;
  if v_new then insert into customer_visits (restaurant_id, device_uuid, table_id) values (t.restaurant_id, d.id, t.id); end if;
  update notification_outbox set status = 'CANCELLED', cancel_reason = 'NEW_VISIT' where device_uuid = d.id and status = 'PENDING';   -- eski zamanlanmış hatırlatma iptal
  return jsonb_build_object('ok', true, 'new_visit', v_new, 'needs_resubscribe', d.push_status = 'EXPIRED');
end $$;

-- ---------------------------------------------------------------- opt-out: cihaz kaydı KALICI silinir (anon)
create or replace function opt_out_device(p_qr_token uuid, p_device_id uuid, p_secret text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare t tables%rowtype; d customer_devices%rowtype;
begin
  select * into t from tables where qr_token = p_qr_token;
  if not found then raise exception 'INVALID_TABLE'; end if;
  d := _device_auth(t.restaurant_id, p_device_id, p_secret);
  if d.id is null then return jsonb_build_object('ok', true); end if;                                     -- zaten yok = başarı (idempotent)
  delete from customer_devices where id = d.id;                                                           -- ziyaretler ve outbox cascade ile silinir
  insert into push_daily_counters (restaurant_id, day, opt_outs) values (t.restaurant_id, current_date, 1) on conflict (restaurant_id, day) do update set opt_outs = push_daily_counters.opt_outs + 1;
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------- P3/P4: zamanlayıcı (pg_cron / service_role)
create or replace function enqueue_reengagement(p_now timestamptz default now()) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  with ins as (
    insert into notification_outbox (restaurant_id, device_uuid, step_id, visit_epoch, payload, scheduled_for)
    select d.restaurant_id, d.id, s.id, d.last_visit_at,
           _push_message(s.messages, d.locale, r.name, s.coupon_code) || jsonb_build_object('url', '/pages/menu.html?r=' || r.slug, 'tag', 'servio-reengage', 'kind', 'customer'),
           _push_send_time(p_now, coalesce(r.timezone, 'Europe/Istanbul'), rs.push_quiet_start, rs.push_quiet_end)
    from customer_devices d
    join restaurant_settings rs on rs.restaurant_id = d.restaurant_id and rs.push_marketing_enabled
    join restaurants r on r.id = d.restaurant_id
    cross join lateral (
      select st.* from reengagement_steps st
      where st.restaurant_id = d.restaurant_id and st.is_active and d.last_visit_at + make_interval(days => st.after_days) <= p_now
        and not exists (select 1 from notification_outbox o where o.device_uuid = d.id and o.step_id = st.id and o.visit_epoch = d.last_visit_at)
      order by st.after_days limit 1) s
    where d.push_status = 'ACTIVE' and d.push_endpoint is not null and has_feature(d.restaurant_id, 'customer_push')
      and coalesce(_push_message(s.messages, d.locale, r.name, s.coupon_code)->>'body', '') <> ''
      and (d.last_push_at is null or d.last_push_at <= p_now - make_interval(hours => rs.push_min_gap_hours))
      and (select count(*) from notification_outbox o where o.device_uuid = d.id and o.status = 'SENT' and o.sent_at > p_now - interval '7 days') < rs.push_max_per_week
      and not exists (select 1 from notification_outbox o where o.device_uuid = d.id and o.status in ('PENDING', 'SENDING'))
    on conflict do nothing returning 1)
  select count(*) into n from ins;
  return n;
end $$;
revoke all on function enqueue_reengagement(timestamptz) from public, anon, authenticated;

-- Dispatcher (service_role): süresi geçen SENDING'leri toparla, geçersizleri iptal et, vadesi gelenleri kilitleyip döndür.
create or replace function claim_outbox(p_limit int default 50, p_now timestamptz default now()) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_out jsonb;
begin
  update notification_outbox set status = case when attempts >= 3 then 'FAILED' else 'PENDING' end, error = coalesce(error, 'STALE_CLAIM')
    where status = 'SENDING' and claimed_at < p_now - interval '10 minutes';
  update notification_outbox o set status = 'CANCELLED', cancel_reason = case
      when d.id is null or d.push_status <> 'ACTIVE' or d.push_endpoint is null then 'DEVICE_INACTIVE'
      when d.last_visit_at <> o.visit_epoch then 'NEW_VISIT'
      else 'MARKETING_DISABLED' end
    from notification_outbox o2 left join customer_devices d on d.id = o2.device_uuid
    left join restaurant_settings rs on rs.restaurant_id = o2.restaurant_id
    where o.id = o2.id and o.status = 'PENDING'
      and (d.id is null or d.push_status <> 'ACTIVE' or d.push_endpoint is null or d.last_visit_at <> o.visit_epoch
           or not coalesce(rs.push_marketing_enabled, false) or not has_feature(o.restaurant_id, 'customer_push'));
  with due as (select id from notification_outbox where status = 'PENDING' and scheduled_for <= p_now order by scheduled_for limit greatest(1, least(p_limit, 200)) for update skip locked),
  upd as (update notification_outbox o set status = 'SENDING', attempts = attempts + 1, claimed_at = p_now from due where o.id = due.id returning o.*)
  select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'payload', u.payload, 'endpoint', d.push_endpoint, 'p256dh', d.p256dh, 'auth', d.auth)), '[]'::jsonb) into v_out
    from upd u join customer_devices d on d.id = u.device_uuid;
  return v_out;
end $$;
revoke all on function claim_outbox(int, timestamptz) from public, anon, authenticated;

create or replace function complete_outbox(p_id uuid, p_result text, p_error text default null, p_now timestamptz default now()) returns void
language plpgsql security definer set search_path = public as $$
declare o notification_outbox%rowtype;
begin
  select * into o from notification_outbox where id = p_id and status = 'SENDING' for update;
  if not found then return; end if;
  if p_result = 'SENT' then
    update notification_outbox set status = 'SENT', sent_at = p_now, error = null where id = p_id;
    update customer_devices set last_push_at = p_now, push_count = push_count + 1 where id = o.device_uuid;
  elsif p_result = 'EXPIRED' then                                                                           -- 404/410: abonelik ölü
    update notification_outbox set status = 'EXPIRED', error = left(p_error, 200) where id = p_id;
    update customer_devices set push_status = 'EXPIRED', push_endpoint = null, p256dh = null, auth = null where id = o.device_uuid;
  elsif o.attempts >= 3 then
    update notification_outbox set status = 'FAILED', error = left(p_error, 200) where id = p_id;
  else
    update notification_outbox set status = 'PENDING', error = left(p_error, 200), scheduled_for = p_now + make_interval(mins => 15 * o.attempts) where id = p_id;
  end if;
end $$;
revoke all on function complete_outbox(uuid, text, text, timestamptz) from public, anon, authenticated;

-- Saklama süresi: 180 günden eski ziyaretler, 12 aydır gelmeyen cihazlar, 90 günden eski outbox satırları.
create or replace function purge_customer_push_data(p_now timestamptz default now()) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a int; b int; c int;
begin
  delete from customer_visits where visited_at < p_now - interval '180 days'; get diagnostics a = row_count;
  delete from customer_devices where last_visit_at < p_now - interval '12 months'; get diagnostics b = row_count;
  delete from notification_outbox where created_at < p_now - interval '90 days' and status in ('SENT', 'FAILED', 'EXPIRED', 'CANCELLED'); get diagnostics c = row_count;
  delete from table_scan_stats where day < (p_now - interval '400 days')::date;
  return jsonb_build_object('visits', a, 'devices', b, 'outbox', c);
end $$;
revoke all on function purge_customer_push_data(timestamptz) from public, anon, authenticated;

revoke all on function record_scan(uuid), register_device(uuid, uuid, text, text, text, text, text, text), record_visit(uuid, uuid, text), opt_out_device(uuid, uuid, text) from public;
grant execute on function record_scan(uuid), register_device(uuid, uuid, text, text, text, text, text, text), record_visit(uuid, uuid, text), opt_out_device(uuid, uuid, text) to anon, authenticated;
