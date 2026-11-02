-- FAZ 4c — Online sipariş (paket/gel-al/teslimat), teslimat yönetimi ve herkese açık rezervasyon.
-- İlkeler:
--  * Müşteri iletişim bilgisi (ad/telefon/adres) orders'tan AYRI tabloda (order_contacts) ve sadece yetkili roller okur:
--    mutfak hiç görmez, kurye SADECE kendine atanmış teslimatları görür.
--  * Online sipariş, mevcut sipariş mimarisini (_place_order) kullanır; fiyat/modifikatör/KDV/indirim sunucuda hesaplanır.
--  * Ödeme kapıda/gel-al anında kasada alınır (online ödeme geçidi bu fazda YOK). Teslimat ücreti bu fazda YOK.
--  * Üçüncü taraf entegrasyonları için mimari hazır: deliveries.provider/external_ref + delivery_events (eklenebilir), entegrasyon KODU yok.
-- 0045'ten sonra çalıştırılmalıdır.

alter table restaurant_settings
  add column if not exists online_ordering_enabled boolean not null default false,
  add column if not exists online_order_types text[] not null default array['TAKEAWAY', 'PICKUP', 'DELIVERY'],
  add column if not exists online_min_order numeric(10,2) not null default 0 check (online_min_order >= 0),
  add column if not exists online_auto_confirm boolean not null default false,
  add column if not exists online_pickup_lead_minutes int not null default 20 check (online_pickup_lead_minutes between 0 and 240);
alter table restaurant_settings add constraint online_types_valid check (online_order_types <@ array['TAKEAWAY', 'PICKUP', 'DELIVERY']);

-- ============================================================================
-- 1) Teslimat durumları ve tablo
-- ============================================================================
create type delivery_status as enum ('RECEIVED', 'CONFIRMED', 'PREPARING', 'READY', 'PICKED_UP', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED');

create table delivery_transitions (from_status delivery_status not null, to_status delivery_status not null, primary key (from_status, to_status));
insert into delivery_transitions values
  ('RECEIVED', 'CONFIRMED'), ('RECEIVED', 'PREPARING'), ('RECEIVED', 'READY'), ('RECEIVED', 'CANCELLED'),
  ('CONFIRMED', 'PREPARING'), ('CONFIRMED', 'READY'), ('CONFIRMED', 'CANCELLED'),
  ('PREPARING', 'READY'), ('PREPARING', 'CANCELLED'),
  ('READY', 'PICKED_UP'), ('READY', 'OUT_FOR_DELIVERY'), ('READY', 'CANCELLED'),
  ('OUT_FOR_DELIVERY', 'DELIVERED'), ('OUT_FOR_DELIVERY', 'CANCELLED');
alter table delivery_transitions enable row level security;
create policy "read_delivery_transitions" on delivery_transitions for select using (true);

create table deliveries (
  id uuid primary key default uuid_generate_v4(),
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  branch_id uuid not null references branches(id) on delete cascade,
  order_id uuid not null unique references orders(id) on delete cascade,
  order_type order_type not null check (order_type in ('TAKEAWAY', 'PICKUP', 'DELIVERY')),
  status delivery_status not null default 'RECEIVED',
  driver_id uuid references staff(id) on delete set null,
  provider text not null default 'INTERNAL',   -- gelecekteki entegrasyonlar (ör. 'YEMEKSEPETI') için
  external_ref text,
  assigned_at timestamptz, picked_up_at timestamptz, out_for_delivery_at timestamptz, delivered_at timestamptz, cancelled_at timestamptz,
  cancel_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index idx_deliveries_branch_status on deliveries(branch_id, status);
create index idx_deliveries_driver on deliveries(driver_id) where driver_id is not null;
create trigger trg_set_updated_at before update on deliveries for each row execute function set_updated_at();

create table delivery_events (
  id uuid primary key default uuid_generate_v4(),
  delivery_id uuid not null references deliveries(id) on delete cascade,
  event text not null,
  old_status delivery_status, new_status delivery_status,
  actor uuid references staff(id) on delete set null,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index idx_delivery_events_delivery on delivery_events(delivery_id, created_at);

-- ============================================================================
-- 2) Müşteri iletişim bilgisi: orders'tan ayrıldı (veri taşınır, sonra kolonlar kaldırılır)
-- ============================================================================
create table order_contacts (
  order_id uuid primary key references orders(id) on delete cascade,
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  branch_id uuid not null references branches(id) on delete cascade,
  customer_name text, customer_phone text, pickup_at timestamptz, delivery_address text, delivery_notes text
);
create index idx_order_contacts_restaurant on order_contacts(restaurant_id);
insert into order_contacts (order_id, restaurant_id, branch_id, customer_name, customer_phone, pickup_at, delivery_address, delivery_notes)
  select id, restaurant_id, branch_id, customer_name, customer_phone, pickup_at, delivery_address, delivery_notes from orders
  where customer_name is not null or customer_phone is not null or pickup_at is not null or delivery_address is not null or delivery_notes is not null;
alter table orders drop column customer_name, drop column customer_phone, drop column pickup_at, drop column delivery_address, drop column delivery_notes;

alter table order_contacts enable row level security;
alter table deliveries enable row level security;
alter table delivery_events enable row level security;
create policy "contacts_read_staff" on order_contacts for select
  using (auth_has_role(restaurant_id, array['OWNER','ADMIN','MANAGER','CASHIER','WAITER']::staff_role[]));
create policy "contacts_read_driver" on order_contacts for select
  using (exists (select 1 from deliveries d join staff s on s.id = d.driver_id where d.order_id = order_contacts.order_id and s.user_id = auth.uid() and s.is_active));
create policy "deliveries_read_staff" on deliveries for select
  using (auth_has_role(restaurant_id, array['OWNER','ADMIN','MANAGER','CASHIER','WAITER']::staff_role[]));
create policy "deliveries_read_driver" on deliveries for select
  using (exists (select 1 from staff s where s.id = deliveries.driver_id and s.user_id = auth.uid() and s.is_active));
create policy "delivery_events_read" on delivery_events for select
  using (delivery_id in (select id from deliveries where auth_has_role(restaurant_id, array['OWNER','ADMIN','MANAGER','CASHIER']::staff_role[])));
-- Yazma politikası yok: sadece RPC'ler/tetikleyiciler.

-- Müşteri anonimleştirme artık order_contacts'ı temizler (0044'teki tanımın yerine).
create or replace function anonymize_customer(p_customer uuid)
returns void language plpgsql security definer set search_path = public as $$
declare c customers%rowtype;
begin
  select * into c from customers where id = p_customer;
  if not found then raise exception 'CUSTOMER_NOT_FOUND'; end if;
  perform _crm_staff(c.restaurant_id, true);
  update customers set full_name = null, phone = null, email = null, notes = null, marketing_consent = false, anonymized_at = now() where id = p_customer;
  update order_contacts set customer_name = null, customer_phone = null, delivery_address = null, delivery_notes = null where order_id in (select id from orders where customer_id = p_customer);
  insert into audit_logs (restaurant_id, user_id, action, entity, entity_id, metadata) values (c.restaurant_id, auth.uid(), 'customers.anonymize', 'customers', p_customer, '{}'::jsonb);
end;
$$;

-- ============================================================================
-- 3) _place_order v3: iletişim tablosu + bekletme (onay bekleyen online sipariş) modu
-- ============================================================================
drop function if exists _place_order(uuid, uuid, uuid, uuid, order_source, uuid, jsonb, text, order_type, jsonb, boolean, uuid);
create or replace function _place_order(
  p_restaurant_id uuid, p_branch_id uuid, p_table_id uuid, p_session_id uuid,
  p_source order_source, p_created_by uuid, p_items jsonb, p_notes text,
  p_order_type order_type, p_customer jsonb, p_fire_all boolean, p_client_request_id uuid, p_hold boolean default false
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_existing orders%rowtype;
  v_order_id uuid; v_number bigint; v_token uuid := gen_random_uuid();
  v_tax_rate numeric; v_subtotal numeric := 0; v_tax numeric; v_total numeric;
  v_item jsonb; v_mi menu_items%rowtype; v_qty int; v_line numeric; v_oi uuid; v_course int;
  v_sel uuid[]; v_grp record; v_cnt int; v_bad int;
  v_price numeric; v_min_course int; v_customer jsonb := coalesce(p_customer, '{}'::jsonb);
begin
  -- Idempotency
  if p_client_request_id is not null then
    select * into v_existing from orders where restaurant_id = p_restaurant_id and client_request_id = p_client_request_id;
    if found then
      return jsonb_build_object('id', v_existing.id, 'order_number', v_existing.order_number,
        'access_token', v_existing.access_token, 'total', v_existing.total, 'duplicate', true);
    end if;
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'EMPTY_ORDER'; end if;
  if jsonb_array_length(p_items) > 50 then raise exception 'TOO_MANY_ITEMS'; end if;

  -- Sipariş tipine göre zorunlu alanlar
  if p_order_type = 'DINE_IN' and p_table_id is null then raise exception 'TABLE_REQUIRED'; end if;
  if p_order_type in ('TAKEAWAY', 'PICKUP', 'DELIVERY') and (coalesce(v_customer->>'name','') = '' or coalesce(v_customer->>'phone','') = '') then
    raise exception 'CUSTOMER_CONTACT_REQUIRED';
  end if;
  if p_order_type = 'PICKUP' and coalesce(v_customer->>'pickup_at','') = '' then raise exception 'PICKUP_TIME_REQUIRED'; end if;
  if p_order_type = 'DELIVERY' and coalesce(v_customer->>'address','') = '' then raise exception 'DELIVERY_ADDRESS_REQUIRED'; end if;

  select coalesce(tax_rate, 0) / 100 into v_tax_rate from restaurant_settings where restaurant_id = p_restaurant_id;
  v_tax_rate := coalesce(v_tax_rate, 0);

  insert into orders (restaurant_id, branch_id, table_id, table_session_id, source, created_by, status,
      subtotal, tax_total, total, notes, access_token, order_type, client_request_id)
  values (p_restaurant_id, p_branch_id, p_table_id, p_session_id, p_source, p_created_by, 'PENDING',
      0, 0, 0, nullif(p_notes, ''), v_token, p_order_type, p_client_request_id)
  returning id, order_number into v_order_id, v_number;
  -- Müşteri iletişim bilgisi (kişisel veri) siparişten AYRI, erişimi kısıtlı tabloda tutulur.
  if p_order_type <> 'DINE_IN' or v_customer <> '{}'::jsonb then
    insert into order_contacts (order_id, restaurant_id, branch_id, customer_name, customer_phone, pickup_at, delivery_address, delivery_notes)
    values (v_order_id, p_restaurant_id, p_branch_id, nullif(left(v_customer->>'name', 120), ''), nullif(left(v_customer->>'phone', 40), ''),
            nullif(v_customer->>'pickup_at', '')::timestamptz, nullif(left(v_customer->>'address', 300), ''), nullif(left(v_customer->>'delivery_notes', 300), ''));
  end if;
  insert into order_status_history (order_id, status, changed_by) values (v_order_id, 'PENDING', p_created_by);

  for v_item in select * from jsonb_array_elements(p_items) loop
    select mi.* into v_mi from menu_items mi
      join menu_categories mc on mc.id = mi.category_id
      where mi.id = (v_item->>'menu_item_id')::uuid and mi.restaurant_id = p_restaurant_id
        and mi.is_available = true and mc.is_active = true
        and (mi.branch_id is null or mi.branch_id = p_branch_id);
    if not found then raise exception 'INVALID_ITEM'; end if;

    -- Menüde gösterilen indirimli fiyat (0016) müşteriye gerçekten uygulanır.
    v_price := case when v_mi.discounted_price is not null and v_mi.discounted_price >= 0 and v_mi.discounted_price < v_mi.price
                    then v_mi.discounted_price else v_mi.price end;
    v_qty := coalesce((v_item->>'quantity')::int, 1);
    if v_qty < 1 or v_qty > 99 then raise exception 'INVALID_QUANTITY'; end if;

    select coalesce(array_agg(distinct x::uuid), '{}') into v_sel
      from jsonb_array_elements_text(coalesce(v_item->'option_value_ids', '[]'::jsonb)) x;

    -- Seçilen her değer bu ürünün bir grubuna ait ve müsait olmalı
    select count(*) into v_bad from unnest(v_sel) sid
      where not exists (select 1 from menu_item_option_values v join menu_item_options o on o.id = v.option_id
                        where v.id = sid and o.menu_item_id = v_mi.id and v.is_available);
    if v_bad > 0 then raise exception 'INVALID_MODIFIER'; end if;

    -- Grup kuralları: zorunlu / min / max
    for v_grp in select * from menu_item_options where menu_item_id = v_mi.id loop
      select count(*) into v_cnt from menu_item_option_values v where v.option_id = v_grp.id and v.id = any(v_sel);
      if v_cnt > v_grp.max_selections then raise exception 'MODIFIER_MAX_EXCEEDED: %', v_grp.name; end if;
      if v_cnt < greatest(v_grp.min_selections, case when v_grp.is_required then 1 else 0 end) then
        raise exception 'MODIFIER_REQUIRED: %', v_grp.name;
      end if;
    end loop;

    -- Kurs: sadece personel geçersiz kılabilir; müşteri ürün varsayılanını kullanır
    v_course := case when p_source <> 'CUSTOMER_QR' and (v_item->>'course') is not null
                     then least(5, greatest(1, (v_item->>'course')::int)) else v_mi.default_course end;

    insert into order_items (order_id, menu_item_id, quantity, unit_price, notes, course, station_id)
    values (v_order_id, v_mi.id, v_qty, v_price, nullif(left(v_item->>'notes', 300), ''), v_course, v_mi.station_id)
    returning id into v_oi;

    insert into order_item_modifiers (order_item_id, option_value_id, label, price_delta)
    select v_oi, v.id, v.label, v.price_delta from menu_item_option_values v where v.id = any(v_sel);

    v_line := greatest(0, v_price + coalesce((select sum(price_delta) from menu_item_option_values where id = any(v_sel)), 0));
    v_subtotal := v_subtotal + v_line * v_qty;
  end loop;

  v_tax := round(v_subtotal * v_tax_rate, 2);
  v_total := round(v_subtotal + v_tax, 2);
  update orders set subtotal = v_subtotal, tax_total = v_tax, total = v_total where id = v_order_id;
  perform _apply_auto_discounts(v_order_id); -- happy hour / ürün / kategori / sipariş indirimleri (FAZ 3)

  -- Mutfağa gönder (bekletme modunda — onay bekleyen online sipariş — gönderilmez)
  if not p_hold then
    if p_fire_all then
      perform _fire_courses(v_order_id, (select array_agg(distinct course) from order_items where order_id = v_order_id));
    else
      select min(course) into v_min_course from order_items where order_id = v_order_id;
      perform _fire_courses(v_order_id, array[v_min_course]);
    end if;
    perform set_config('servio.reason', 'auto: mutfağa gönderildi', true);
    update orders set status = 'SENT_TO_KITCHEN' where id = v_order_id;
    perform set_config('servio.reason', '', true);

  end if;

  if p_order_type = 'DINE_IN' and p_table_id is not null then
    update tables set status = 'OCCUPIED' where id = p_table_id and status in ('AVAILABLE', 'CLEANING');
  end if;

  return jsonb_build_object('id', v_order_id, 'order_number', v_number, 'access_token', v_token, 'total', v_total);
end;
$$;
revoke all on function _place_order(uuid, uuid, uuid, uuid, order_source, uuid, jsonb, text, order_type, jsonb, boolean, uuid, boolean) from public, anon, authenticated;

-- ============================================================================
-- 4) Teslimat iş akışı
-- ============================================================================
-- Teslimat kaydı: paket/gel-al/teslimat siparişi oluşunca otomatik.
create or replace function create_delivery_for_order()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into deliveries (restaurant_id, branch_id, order_id, order_type) values (new.restaurant_id, new.branch_id, new.id, new.order_type) on conflict do nothing;
  return null;
end;
$$;
create trigger trg_create_delivery after insert on orders for each row when (new.order_type in ('TAKEAWAY', 'PICKUP', 'DELIVERY')) execute function create_delivery_for_order();

-- Geçiş kuralları + zaman damgaları + tür/kurye koşulları
create or replace function validate_delivery_transition()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status is not distinct from old.status then return new; end if;
  if not exists (select 1 from delivery_transitions where from_status = old.status and to_status = new.status) then raise exception 'INVALID_DELIVERY_TRANSITION: % -> %', old.status, new.status; end if;
  if new.status = 'PICKED_UP' and new.order_type = 'DELIVERY' then raise exception 'INVALID_DELIVERY_TRANSITION: delivery orders go out with a driver'; end if;
  if new.status in ('OUT_FOR_DELIVERY', 'DELIVERED') and new.order_type <> 'DELIVERY' then raise exception 'INVALID_DELIVERY_TRANSITION: not a delivery order'; end if;
  if new.status = 'OUT_FOR_DELIVERY' then
    if new.driver_id is null then raise exception 'DRIVER_REQUIRED'; end if;
    new.out_for_delivery_at := now();
  end if;
  if new.status = 'PICKED_UP' then new.picked_up_at := now(); end if;
  if new.status = 'DELIVERED' then new.delivered_at := now(); end if;
  if new.status = 'CANCELLED' then new.cancelled_at := now(); end if;
  return new;
end;
$$;
create trigger trg_validate_delivery_transition before update of status on deliveries for each row execute function validate_delivery_transition();

create or replace function log_delivery_event()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_staff uuid;
begin
  select id into v_staff from staff where user_id = auth.uid() and restaurant_id = new.restaurant_id limit 1;
  if tg_op = 'INSERT' then insert into delivery_events (delivery_id, event, new_status, actor) values (new.id, 'CREATED', new.status, v_staff);
  elsif new.status is distinct from old.status then insert into delivery_events (delivery_id, event, old_status, new_status, actor) values (new.id, 'STATUS', old.status, new.status, v_staff);
  elsif new.driver_id is distinct from old.driver_id then insert into delivery_events (delivery_id, event, actor, payload) values (new.id, 'DRIVER_ASSIGNED', v_staff, jsonb_build_object('driver_id', new.driver_id)); end if;
  return null;
end;
$$;
create trigger trg_log_delivery_event after insert or update on deliveries for each row execute function log_delivery_event();

-- Mutfak/sipariş ilerledikçe teslimat durumu OTOMATİK ilerler (geçerli geçişse).
create or replace function sync_delivery_from_order()
returns trigger language plpgsql security definer set search_path = public as $$
declare d deliveries%rowtype; v_to delivery_status;
begin
  select * into d from deliveries where order_id = new.id;
  if not found then return null; end if;
  v_to := case new.status when 'SENT_TO_KITCHEN' then 'CONFIRMED' when 'PREPARING' then 'PREPARING' when 'READY' then 'READY' when 'CANCELLED' then 'CANCELLED' when 'VOIDED' then 'CANCELLED' end;
  if v_to is not null and exists (select 1 from delivery_transitions where from_status = d.status and to_status = v_to) then
    update deliveries set status = v_to, cancel_reason = case when v_to = 'CANCELLED' then coalesce(cancel_reason, 'order ' || lower(new.status::text)) else cancel_reason end where id = d.id;
  end if;
  return null;
end;
$$;
create trigger trg_sync_delivery_from_order after update of status on orders for each row when (old.status is distinct from new.status) execute function sync_delivery_from_order();

create or replace function _delivery_actor(p_delivery uuid, p_allow_driver boolean)
returns staff language plpgsql stable security definer set search_path = public as $$
declare d deliveries%rowtype; v staff%rowtype;
begin
  select * into d from deliveries where id = p_delivery;
  if not found then raise exception 'DELIVERY_NOT_FOUND'; end if;
  select * into v from staff where user_id = auth.uid() and restaurant_id = d.restaurant_id and is_active;
  if not found or (v.branch_id is not null and v.branch_id <> d.branch_id) then raise exception 'DELIVERY_NOT_FOUND'; end if;
  if v.role in ('OWNER', 'ADMIN', 'MANAGER', 'CASHIER', 'WAITER') then return v; end if;
  if p_allow_driver and v.role = 'DRIVER' and d.driver_id = v.id then return v; end if;
  raise exception 'PERMISSION_DENIED';
end;
$$;
revoke all on function _delivery_actor(uuid, boolean) from public, anon, authenticated;

create or replace function list_drivers(p_branch uuid)
returns table (staff_id uuid, name text)
language plpgsql stable security definer set search_path = public as $$
declare b branches%rowtype;
begin
  select * into b from branches where id = p_branch;
  if not found then raise exception 'INVALID_BRANCH'; end if;
  perform _table_staff(b.restaurant_id, p_branch, array['OWNER','ADMIN','MANAGER','CASHIER']::staff_role[]);
  return query select s.id, coalesce(pr.full_name, pr.email, '—') from staff s left join profiles pr on pr.id = s.user_id
    where s.restaurant_id = b.restaurant_id and s.role = 'DRIVER' and s.is_active and (s.branch_id is null or s.branch_id = p_branch) order by 2;
end;
$$;
grant execute on function list_drivers(uuid) to authenticated;

create or replace function assign_driver(p_delivery uuid, p_driver uuid)
returns void language plpgsql security definer set search_path = public as $$
declare d deliveries%rowtype; v staff%rowtype; drv staff%rowtype;
begin
  select * into d from deliveries where id = p_delivery for update;
  v := _delivery_actor(p_delivery, false);
  if v.role not in ('OWNER', 'ADMIN', 'MANAGER', 'CASHIER') then raise exception 'PERMISSION_DENIED'; end if;
  if d.order_type <> 'DELIVERY' then raise exception 'NOT_A_DELIVERY_ORDER'; end if;
  if d.status in ('DELIVERED', 'CANCELLED', 'PICKED_UP') then raise exception 'DELIVERY_CLOSED'; end if;
  if p_driver is not null then
    select * into drv from staff where id = p_driver and restaurant_id = d.restaurant_id and role = 'DRIVER' and is_active and (branch_id is null or branch_id = d.branch_id);
    if not found then raise exception 'INVALID_DRIVER'; end if;
  elsif d.status = 'OUT_FOR_DELIVERY' then raise exception 'DRIVER_REQUIRED'; end if;
  update deliveries set driver_id = p_driver, assigned_at = case when p_driver is null then null else now() end where id = p_delivery;
end;
$$;
grant execute on function assign_driver(uuid, uuid) to authenticated;

create or replace function set_delivery_status(p_delivery uuid, p_status delivery_status, p_reason text default null)
returns void language plpgsql security definer set search_path = public as $$
declare d deliveries%rowtype; v staff%rowtype; o orders%rowtype;
begin
  select * into d from deliveries where id = p_delivery for update;
  v := _delivery_actor(p_delivery, true);
  if v.role = 'DRIVER' and p_status not in ('OUT_FOR_DELIVERY', 'DELIVERED') then raise exception 'PERMISSION_DENIED'; end if;
  select * into o from orders where id = d.order_id for update;
  if p_status = 'CANCELLED' then
    if o.status in ('PAID', 'CLOSED', 'REFUNDED') or o.paid_total > 0 then raise exception 'DELIVERY_ORDER_PAID'; end if;
    perform set_config('servio.reason', coalesce(nullif(left(p_reason, 200), ''), 'delivery cancelled'), true);
    update orders set status = 'CANCELLED' where id = d.order_id and status not in ('CANCELLED', 'VOIDED');
    perform set_config('servio.reason', '', true);
    update deliveries set status = 'CANCELLED', cancel_reason = nullif(left(p_reason, 200), '') where id = p_delivery and status <> 'CANCELLED';
    return;
  end if;
  update deliveries set status = p_status where id = p_delivery;
  -- Teslim edildi / teslim alındı → sipariş SERVED (hesap kasada kapanır).
  if p_status in ('DELIVERED', 'PICKED_UP') and o.status = 'READY' then
    perform set_config('servio.reason', 'auto: ' || lower(p_status::text), true);
    update orders set status = 'SERVED' where id = d.order_id;
    perform set_config('servio.reason', '', true);
  end if;
end;
$$;
grant execute on function set_delivery_status(uuid, delivery_status, text) to authenticated;

-- Pano: personel şubedeki tüm teslimatları; kurye SADECE kendine atananları görür. İletişim/ tutar bilgisi burada birleşir.
create or replace function get_delivery_board(p_branch uuid, p_active_only boolean default true)
returns table (delivery_id uuid, order_id uuid, order_number bigint, order_type order_type, status delivery_status, order_status order_status, source order_source, driver_id uuid, driver_name text,
               customer_name text, customer_phone text, delivery_address text, delivery_notes text, pickup_at timestamptz, total numeric, discount_total numeric, paid_total numeric, remaining numeric,
               items text, created_at timestamptz, assigned_at timestamptz, delivered_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
declare b branches%rowtype; v staff%rowtype;
begin
  select * into b from branches where id = p_branch;
  if not found then raise exception 'INVALID_BRANCH'; end if;
  select * into v from staff where user_id = auth.uid() and restaurant_id = b.restaurant_id and is_active;
  if not found or v.role not in ('OWNER','ADMIN','MANAGER','CASHIER','WAITER','DRIVER') or (v.branch_id is not null and v.branch_id <> p_branch) then raise exception 'PERMISSION_DENIED'; end if;
  return query
    select d.id, o.id, o.order_number, d.order_type, d.status, o.status, o.source, d.driver_id, (select coalesce(pr.full_name, pr.email) from staff s left join profiles pr on pr.id = s.user_id where s.id = d.driver_id),
      c.customer_name, c.customer_phone, c.delivery_address, c.delivery_notes, c.pickup_at, o.total, o.discount_total, o.paid_total, greatest(o.total - o.discount_total - o.paid_total, 0),
      (select string_agg(oi.quantity || 'x ' || coalesce(mi.name, oi.item_name), ', ' order by oi.created_at) from order_items oi left join menu_items mi on mi.id = oi.menu_item_id where oi.order_id = o.id),
      d.created_at, d.assigned_at, d.delivered_at
    from deliveries d join orders o on o.id = d.order_id left join order_contacts c on c.order_id = o.id
    where d.branch_id = p_branch and (v.role <> 'DRIVER' or (d.driver_id = v.id and d.order_type = 'DELIVERY'))
      and (not p_active_only or d.status not in ('DELIVERED', 'PICKED_UP', 'CANCELLED') or d.updated_at > now() - interval '1 hour')
    order by case d.status when 'RECEIVED' then 0 when 'CONFIRMED' then 1 when 'PREPARING' then 2 when 'READY' then 3 when 'OUT_FOR_DELIVERY' then 4 else 5 end, d.created_at;
end;
$$;
grant execute on function get_delivery_board(uuid, boolean) to authenticated;

-- Online siparişi onayla → mutfağa gönderilir; reddet → iptal.
create or replace function confirm_online_order(p_order uuid)
returns void language plpgsql security definer set search_path = public as $$
declare o orders%rowtype;
begin
  select * into o from orders where id = p_order for update;
  if not found then raise exception 'ORDER_NOT_FOUND_OR_FORBIDDEN'; end if;
  perform _table_staff(o.restaurant_id, o.branch_id, array['OWNER','ADMIN','MANAGER','CASHIER','WAITER']::staff_role[]);
  if o.status <> 'PENDING' or o.source <> 'ONLINE' then raise exception 'ORDER_NOT_ACTIVE'; end if;
  perform _fire_courses(p_order, (select array_agg(distinct course) from order_items where order_id = p_order));
  perform set_config('servio.reason', 'online order confirmed', true);
  update orders set status = 'SENT_TO_KITCHEN' where id = p_order;
  perform set_config('servio.reason', '', true);
end;
$$;
grant execute on function confirm_online_order(uuid) to authenticated;

create or replace function reject_online_order(p_order uuid, p_reason text default null)
returns void language plpgsql security definer set search_path = public as $$
declare o orders%rowtype;
begin
  select * into o from orders where id = p_order for update;
  if not found then raise exception 'ORDER_NOT_FOUND_OR_FORBIDDEN'; end if;
  perform _table_staff(o.restaurant_id, o.branch_id, array['OWNER','ADMIN','MANAGER','CASHIER','WAITER']::staff_role[]);
  if o.status <> 'PENDING' or o.source <> 'ONLINE' then raise exception 'ORDER_NOT_ACTIVE'; end if;
  perform set_config('servio.reason', coalesce(nullif(left(p_reason, 200), ''), 'rejected'), true);
  update orders set status = 'CANCELLED' where id = p_order;
  perform set_config('servio.reason', '', true);
end;
$$;
grant execute on function reject_online_order(uuid, text) to authenticated;

-- ============================================================================
-- 5) Herkese açık (anon) uçlar: restoran bilgisi, online sipariş, sipariş durumu, rezervasyon
-- ============================================================================
create or replace function get_public_restaurant(p_slug text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare r restaurants%rowtype; s restaurant_settings%rowtype; v_online boolean; v_res boolean;
begin
  select * into r from restaurants where slug = lower(trim(p_slug));
  if not found then return null; end if;
  select * into s from restaurant_settings where restaurant_id = r.id;
  v_online := coalesce(s.online_ordering_enabled, false) and has_feature(r.id, 'online_ordering');
  v_res := coalesce(s.online_reservations_enabled, false) and has_feature(r.id, 'reservations');
  return jsonb_build_object('id', r.id, 'name', r.name, 'logo_url', r.logo_url, 'currency', r.default_currency, 'locale', r.default_locale,
    'online_ordering', v_online, 'order_types', case when v_online then to_jsonb(s.online_order_types) else '[]'::jsonb end,
    'min_order', case when v_online then s.online_min_order end, 'pickup_lead_minutes', s.online_pickup_lead_minutes, 'reservations', v_res,
    'branches', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'address', b.address) order by b.name) from branches b where b.restaurant_id = r.id and b.is_active), '[]'::jsonb));
end;
$$;
grant execute on function get_public_restaurant(text) to anon, authenticated;

create or replace function create_online_order(p_slug text, p_branch uuid, p_type order_type, p_items jsonb, p_customer jsonb, p_notes text default null, p_client_request_id uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r restaurants%rowtype; s restaurant_settings%rowtype; v_res jsonb; v_digits text; v_pickup timestamptz;
begin
  select * into r from restaurants where slug = lower(trim(p_slug));
  if not found then raise exception 'RESTAURANT_NOT_FOUND'; end if;
  select * into s from restaurant_settings where restaurant_id = r.id;
  if not coalesce(s.online_ordering_enabled, false) or not has_feature(r.id, 'online_ordering') then raise exception 'ONLINE_ORDERING_DISABLED'; end if;
  if p_type not in ('TAKEAWAY', 'PICKUP', 'DELIVERY') or not (p_type::text = any(s.online_order_types)) then raise exception 'ORDER_TYPE_NOT_ALLOWED'; end if;
  if not exists (select 1 from branches where id = p_branch and restaurant_id = r.id and is_active) then raise exception 'INVALID_BRANCH'; end if;
  v_digits := nullif(regexp_replace(coalesce(p_customer->>'phone', ''), '\D', '', 'g'), '');
  if v_digits is not null and length(v_digits) < 7 then raise exception 'INVALID_PHONE'; end if;
  if v_digits is not null and (select count(*) from orders o join order_contacts c on c.order_id = o.id
       where o.restaurant_id = r.id and o.source = 'ONLINE' and o.created_at > now() - interval '10 minutes' and regexp_replace(coalesce(c.customer_phone, ''), '\D', '', 'g') = v_digits) >= 5 then
    raise exception 'RATE_LIMITED';
  end if;
  if p_type = 'PICKUP' then
    v_pickup := nullif(p_customer->>'pickup_at', '')::timestamptz;
    if v_pickup is null or v_pickup < now() + interval '5 minutes' or v_pickup > now() + interval '7 days' then raise exception 'INVALID_PICKUP_TIME'; end if;
  end if;
  v_res := _place_order(r.id, p_branch, null, null, 'ONLINE', null, p_items, p_notes, p_type, p_customer, s.online_auto_confirm, p_client_request_id, not s.online_auto_confirm);
  if (v_res->>'total')::numeric < s.online_min_order and coalesce((v_res->>'duplicate')::boolean, false) is false then raise exception 'MIN_ORDER_NOT_MET: %', s.online_min_order; end if;
  return v_res;
end;
$$;
grant execute on function create_online_order(text, uuid, order_type, jsonb, jsonb, text, uuid) to anon, authenticated;

-- Sipariş takibi (token ile): durum + teslimat aşaması + kalemler. Kurye adı/telefonu ASLA dönmez.
create or replace function get_online_order_status(p_order uuid, p_token uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', o.id, 'order_number', o.order_number, 'status', o.status, 'order_type', o.order_type, 'total', o.total - o.discount_total,
    'delivery_status', d.status, 'pickup_at', c.pickup_at,
    'items', coalesce((select jsonb_agg(jsonb_build_object('quantity', oi.quantity, 'name', coalesce(mi.name, oi.item_name), 'modifiers', (select coalesce(jsonb_agg(m.label), '[]'::jsonb) from order_item_modifiers m where m.order_item_id = oi.id)) order by oi.created_at)
                       from order_items oi left join menu_items mi on mi.id = oi.menu_item_id where oi.order_id = o.id), '[]'::jsonb))
  from orders o left join deliveries d on d.order_id = o.id left join order_contacts c on c.order_id = o.id
  where o.id = p_order and o.access_token = p_token and o.source = 'ONLINE';
$$;
grant execute on function get_online_order_status(uuid, uuid) to anon, authenticated;

create or replace function create_public_reservation(p_slug text, p_branch uuid, p_name text, p_phone text, p_guests int, p_at timestamptz, p_notes text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r restaurants%rowtype; s restaurant_settings%rowtype; v_digits text; v_id uuid; v_tok uuid;
begin
  select * into r from restaurants where slug = lower(trim(p_slug));
  if not found then raise exception 'RESTAURANT_NOT_FOUND'; end if;
  select * into s from restaurant_settings where restaurant_id = r.id;
  if not coalesce(s.online_reservations_enabled, false) or not has_feature(r.id, 'reservations') then raise exception 'RESERVATIONS_DISABLED'; end if;
  if not exists (select 1 from branches where id = p_branch and restaurant_id = r.id and is_active) then raise exception 'INVALID_BRANCH'; end if;
  if p_guests < 1 or p_guests > 20 then raise exception 'INVALID_GUESTS'; end if;
  if p_at < now() + interval '30 minutes' or p_at > now() + interval '60 days' then raise exception 'INVALID_RESERVATION_TIME'; end if;
  v_digits := nullif(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), '');
  if v_digits is null or length(v_digits) < 7 or nullif(trim(coalesce(p_name, '')), '') is null then raise exception 'CUSTOMER_CONTACT_REQUIRED'; end if;
  if (select count(*) from reservations where restaurant_id = r.id and source = 'ONLINE' and status in ('PENDING', 'CONFIRMED') and regexp_replace(coalesce(phone, ''), '\D', '', 'g') = v_digits and reserved_at > now()) >= 3 then raise exception 'RATE_LIMITED'; end if;
  insert into reservations (restaurant_id, branch_id, customer_name, phone, guests, reserved_at, notes, status, source)
    values (r.id, p_branch, left(trim(p_name), 120), left(trim(p_phone), 40), p_guests, p_at, nullif(left(p_notes, 300), ''), 'PENDING', 'ONLINE') returning id, access_token into v_id, v_tok;
  return jsonb_build_object('id', v_id, 'access_token', v_tok, 'status', 'PENDING');
end;
$$;
grant execute on function create_public_reservation(text, uuid, text, text, int, timestamptz, text) to anon, authenticated;

create or replace function get_public_reservation(p_id uuid, p_token uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', id, 'status', status, 'guests', guests, 'reserved_at', reserved_at, 'customer_name', customer_name) from reservations where id = p_id and access_token = p_token;
$$;
grant execute on function get_public_reservation(uuid, uuid) to anon, authenticated;

create or replace function cancel_public_reservation(p_id uuid, p_token uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  update reservations set status = 'CANCELLED' where id = p_id and access_token = p_token and status in ('PENDING', 'CONFIRMED');
  if not found then raise exception 'RESERVATION_NOT_FOUND'; end if;
end;
$$;
grant execute on function cancel_public_reservation(uuid, uuid) to anon, authenticated;

do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'deliveries') then alter publication supabase_realtime add table deliveries; end if;
end $$;
