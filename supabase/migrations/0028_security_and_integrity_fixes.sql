-- Kapsamlı bir kod/güvenlik denetiminden çıkan düzeltmeler.

-- ============================================================================
-- 1) KRİTİK — Anonim müşteri "garson çağır / hesap iste" isteği ASLA
--    çalışmıyordu. 0010 migration'ı anon rolünün "tables" tablosuna doğrudan
--    SELECT erişimini kaldırmıştı (get_table_by_qr_token() fonksiyonuyla
--    değiştirilmişti), ama customer_requests INSERT politikasının WITH CHECK
--    ifadesi hâlâ "tables" tablosunu DOĞRUDAN sorguluyordu — RLS altında bu
--    sorgu anon için her zaman 0 satır döner, yani WITH CHECK her zaman false
--    olur ve gerçek (anonim) müşterilerin isteği HİÇBİR ZAMAN kaydedilemezdi.
--    Diğer SECURITY DEFINER fonksiyonlarıyla aynı desende bir yardımcı
--    fonksiyon kullanarak düzeltiyoruz.
create or replace function table_matches(p_table_id uuid, p_restaurant_id uuid, p_branch_id uuid)
returns boolean
language sql security definer set search_path = public
as $$
  select exists (
    select 1 from tables t
    where t.id = p_table_id and t.restaurant_id = p_restaurant_id and t.branch_id = p_branch_id
  );
$$;
grant execute on function table_matches(uuid, uuid, uuid) to anon, authenticated;

drop policy if exists "anon_insert_customer_requests" on customer_requests;
create policy "anon_insert_customer_requests" on customer_requests for insert to anon, authenticated
  with check (table_matches(table_id, restaurant_id, branch_id));

-- ============================================================================
-- 2) YÜKSEK — Plan limiti tetikleyicileri (salon/masa/personel/şube) SECURITY
--    DEFINER değildi; bu yüzden çağıran MANAGER rolünde olduğunda (OWNER/ADMIN
--    değil), tetikleyicinin "subscriptions" tablosunu okuma denemesi RLS
--    tarafından engelleniyor, v_max NULL kalıyor ve "sınırsız" gibi
--    davranıyordu — yani bir MANAGER, planın izin verdiğinden fazla
--    salon/masa/şube ekleyebiliyordu.
create or replace function enforce_salon_limit()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_max int;
  v_count int;
begin
  select max_salons into v_max from subscriptions where restaurant_id = new.restaurant_id;
  select count(*) into v_count from salons where restaurant_id = new.restaurant_id;
  if v_max is not null and v_count >= v_max then
    raise exception 'SALON_LIMIT_REACHED';
  end if;
  return new;
end;
$$;

create or replace function enforce_table_limit()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_max int;
  v_count int;
begin
  select max_tables into v_max from subscriptions where restaurant_id = new.restaurant_id;
  select count(*) into v_count from tables where restaurant_id = new.restaurant_id;
  if v_max is not null and v_count >= v_max then
    raise exception 'TABLE_LIMIT_REACHED';
  end if;
  return new;
end;
$$;

create or replace function enforce_staff_limit()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_max int;
  v_count int;
begin
  select max_staff into v_max from subscriptions where restaurant_id = new.restaurant_id;
  select count(*) into v_count from staff where restaurant_id = new.restaurant_id and is_active = true;
  if v_max is not null and v_count >= v_max then
    raise exception 'STAFF_LIMIT_REACHED';
  end if;
  return new;
end;
$$;

create or replace function enforce_branch_limit()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_max int;
  v_count int;
begin
  select max_branches into v_max from subscriptions where restaurant_id = new.restaurant_id;
  select count(*) into v_count from branches where restaurant_id = new.restaurant_id;
  if v_max is not null and v_count >= v_max then
    raise exception 'BRANCH_LIMIT_REACHED';
  end if;
  return new;
end;
$$;

-- ============================================================================
-- 3) ORTA — staff_code formatı sadece invite-staff Edge Function'da
--    doğrulanıyordu; mudur.html'in "mevcut personele ID ata" akışı ise
--    doğrudan staff.update() çağırıyor ve DB seviyesinde hiçbir format
--    zorunluluğu yoktu. Artık veritabanı da 5 haneli sayı dışındaki
--    değerleri reddediyor.
alter table staff drop constraint if exists staff_code_format;
alter table staff add constraint staff_code_format check (staff_code is null or staff_code ~ '^\d{5}$');

-- ============================================================================
-- 4) YÜKSEK — Sipariş fiyatları (unit_price, modifikatör price_delta) ve
--    sipariş toplamları (subtotal/tax_total/total) İSTEMCİDEN gelen değerlere
--    göre kaydediliyordu (personel ekranındaki garson/kasiyer akışı) — kasiyer
--    tarayıcı konsolundan menü fiyatının çok altında bir unit_price
--    gönderebilir ve fark cebe kalabilirdi. Müşteri QR akışı (create_customer_
--    order) zaten sunucu tarafında doğru hesaplıyordu, o yüzden oradaki KDV
--    oranı da dahil aynı standarda getiriliyor.
create or replace function enforce_order_item_price()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_price numeric;
begin
  select price into v_price from menu_items where id = new.menu_item_id;
  if v_price is null then
    raise exception 'INVALID_MENU_ITEM';
  end if;
  new.unit_price := v_price;
  return new;
end;
$$;
drop trigger if exists trg_enforce_order_item_price on order_items;
create trigger trg_enforce_order_item_price before insert on order_items
  for each row execute function enforce_order_item_price();

create or replace function enforce_modifier_price()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_delta numeric;
begin
  if new.option_value_id is not null then
    select price_delta into v_delta from menu_item_option_values where id = new.option_value_id;
    if v_delta is not null then
      new.price_delta := v_delta;
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists trg_enforce_modifier_price on order_item_modifiers;
create trigger trg_enforce_modifier_price before insert on order_item_modifiers
  for each row execute function enforce_modifier_price();

-- Bir siparişin subtotal/tax_total/total'ını GERÇEK order_items + modifikatör
-- satırlarından ve restoranın Ayarlar'dan belirlediği KDV oranından yeniden
-- hesaplar — istemcinin insert sırasında gönderdiği (yanlış/manipüle
-- edilmiş olabilecek) değerlere güvenilmez.
create or replace function recompute_order_totals(p_order_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_subtotal numeric;
  v_tax_rate numeric;
  v_restaurant_id uuid;
  v_tax numeric;
  v_total numeric;
begin
  select restaurant_id into v_restaurant_id from orders where id = p_order_id;
  if v_restaurant_id is null then return; end if;

  select coalesce(sum(oi.unit_price * oi.quantity + coalesce(m.mod_sum, 0)), 0)
    into v_subtotal
  from order_items oi
  left join (
    select order_item_id, sum(price_delta) as mod_sum from order_item_modifiers group by order_item_id
  ) m on m.order_item_id = oi.id
  where oi.order_id = p_order_id;

  select coalesce(tax_rate, 0) / 100 into v_tax_rate from restaurant_settings where restaurant_id = v_restaurant_id;
  v_tax := round(v_subtotal * coalesce(v_tax_rate, 0), 2);
  v_total := round(v_subtotal + v_tax, 2);

  update orders set subtotal = v_subtotal, tax_total = v_tax, total = v_total where id = p_order_id;
end;
$$;

create or replace function trg_recompute_from_order_item()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform recompute_order_totals(coalesce(new.order_id, old.order_id));
  return null;
end;
$$;
drop trigger if exists trg_order_items_recompute on order_items;
create trigger trg_order_items_recompute after insert or update or delete on order_items
  for each row execute function trg_recompute_from_order_item();

create or replace function trg_recompute_from_modifier()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_order_id uuid;
begin
  select order_id into v_order_id from order_items where id = coalesce(new.order_item_id, old.order_item_id);
  if v_order_id is not null then
    perform recompute_order_totals(v_order_id);
  end if;
  return null;
end;
$$;
drop trigger if exists trg_modifiers_recompute on order_item_modifiers;
create trigger trg_modifiers_recompute after insert or update or delete on order_item_modifiers
  for each row execute function trg_recompute_from_modifier();

-- Müşteri QR siparişindeki sabit %10 KDV'yi de restoranın gerçek oranına çevir.
create or replace function create_customer_order(p_table_id uuid, p_items jsonb, p_notes text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_table tables%rowtype;
  v_order_id uuid;
  v_access_token uuid := gen_random_uuid();
  v_kitchen_order_id uuid;
  v_subtotal numeric := 0;
  v_tax_rate numeric;
  v_tax numeric;
  v_total numeric;
  v_item jsonb;
  v_menu_item menu_items%rowtype;
  v_order_item_id uuid;
  v_qty int;
  v_line_total numeric;
  v_ov_id uuid;
  v_ov record;
  v_order_number bigint;
begin
  if jsonb_array_length(p_items) = 0 then
    raise exception 'EMPTY_ORDER';
  end if;

  select * into v_table from tables where id = p_table_id;
  if not found then
    raise exception 'INVALID_TABLE';
  end if;

  insert into orders (restaurant_id, branch_id, table_id, source, status, subtotal, tax_total, total, notes, access_token)
  values (v_table.restaurant_id, v_table.branch_id, v_table.id, 'CUSTOMER_QR', 'PENDING', 0, 0, 0, nullif(p_notes, ''), v_access_token)
  returning id, order_number into v_order_id, v_order_number;

  insert into kitchen_orders (order_id, branch_id, status)
  values (v_order_id, v_table.branch_id, 'NEW')
  returning id into v_kitchen_order_id;

  for v_item in select * from jsonb_array_elements(p_items) loop
    select * into v_menu_item from menu_items
      where id = (v_item->>'menu_item_id')::uuid
        and restaurant_id = v_table.restaurant_id
        and is_available = true;
    if not found then
      raise exception 'INVALID_ITEM';
    end if;

    v_qty := greatest(1, coalesce((v_item->>'quantity')::int, 1));
    v_line_total := v_menu_item.price;

    insert into order_items (order_id, menu_item_id, quantity, unit_price, notes)
    values (v_order_id, v_menu_item.id, v_qty, v_menu_item.price, nullif(v_item->>'notes', ''))
    returning id into v_order_item_id;

    insert into kitchen_order_items (kitchen_order_id, order_item_id, status)
    values (v_kitchen_order_id, v_order_item_id, 'NEW');

    for v_ov_id in select (jsonb_array_elements_text(coalesce(v_item->'option_value_ids', '[]'::jsonb)))::uuid loop
      select miov.id, miov.label, miov.price_delta into v_ov
        from menu_item_option_values miov
        join menu_item_options mio on mio.id = miov.option_id
        where miov.id = v_ov_id and mio.menu_item_id = v_menu_item.id;
      if found then
        insert into order_item_modifiers (order_item_id, option_value_id, label, price_delta)
        values (v_order_item_id, v_ov.id, v_ov.label, v_ov.price_delta);
        v_line_total := v_line_total + v_ov.price_delta;
      end if;
    end loop;

    v_subtotal := v_subtotal + v_line_total * v_qty;
  end loop;

  select coalesce(tax_rate, 0) / 100 into v_tax_rate from restaurant_settings where restaurant_id = v_table.restaurant_id;
  v_tax := round(v_subtotal * coalesce(v_tax_rate, 0), 2);
  v_total := round(v_subtotal + v_tax, 2);

  update orders set subtotal = v_subtotal, tax_total = v_tax, total = v_total where id = v_order_id;
  insert into order_status_history (order_id, status) values (v_order_id, 'PENDING');
  update tables set status = 'OCCUPIED' where id = v_table.id;

  return jsonb_build_object('id', v_order_id, 'order_number', v_order_number, 'access_token', v_access_token, 'total', v_total);
end;
$$;
