-- FAZ 2 — Gelişmiş envanter, tedarikçiler, satın alma siparişleri, reçeteler.
-- Tasarım ilkeleri:
--  * Stok SADECE _apply_inventory_movement() ile değişir (satır kilidi + hareket kaydı aynı
--    transaction'da). İstemci current_stock'u doğrudan yazamaz (tetikleyici engeller).
--  * Hareketler değiştirilemez/silinemez (denetlenebilir).
--  * Maliyet finansal veridir: ayrı tabloda, sadece can_view_profit / can_manage_inventory görür.
--  * Sipariş satışı reçeteden ve SADECE bir kez (sipariş mutfakta tamamlanınca) düşer.
--  * Maliyeti bilinmeyen (NULL/0) girdi "eksik veri" sayılır — asla uydurulmaz.
-- 0035-0039'dan SONRA çalıştırılmalıdır.

-- ============================================================================
-- 1) Tedarikçiler
-- ============================================================================
create table suppliers (
  id uuid primary key default uuid_generate_v4(),
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  name text not null,
  phone text, email text, address text, notes text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (restaurant_id, name)
);
create index idx_suppliers_restaurant on suppliers(restaurant_id);
create trigger trg_set_updated_at before update on suppliers for each row execute function set_updated_at();

-- ============================================================================
-- 2) Envanter kalemleri: SKU, max stok, tedarikçi, arşivleme; maliyet ayrı tabloya
-- ============================================================================
alter table inventory_items
  add column if not exists sku text,
  add column if not exists max_stock numeric(12,3),
  add column if not exists supplier_id uuid references suppliers(id) on delete set null,
  add column if not exists is_active boolean not null default true;
alter table inventory_items add constraint inventory_stock_bounds check (min_stock >= 0 and (max_stock is null or max_stock >= min_stock));
-- SKU şube başına benzersiz (aynı SKU farklı şubelerde "aynı ürün" demektir → transfer/reçete eşlemesi).
create unique index uq_inventory_sku on inventory_items(restaurant_id, coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid), sku) where sku is not null;
create index idx_inventory_items_supplier on inventory_items(supplier_id);

create table inventory_item_costs (
  inventory_item_id uuid primary key references inventory_items(id) on delete cascade,
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  cost_per_unit numeric(12,4) check (cost_per_unit is null or cost_per_unit >= 0),
  updated_at timestamptz not null default now()
);
-- Mevcut veriyi taşı (0 = "bilinmiyor" sayılır çünkü eski varsayılan 0'dı).
insert into inventory_item_costs (inventory_item_id, restaurant_id, cost_per_unit)
  select id, restaurant_id, nullif(cost_per_unit, 0) from inventory_items;
alter table inventory_items drop column cost_per_unit;
create index idx_inventory_item_costs_restaurant on inventory_item_costs(restaurant_id);

-- ============================================================================
-- 3) Hareketler: işaretli delta, sonraki stok, tenant/şube, referans; değiştirilemez
-- ============================================================================
alter table inventory_movements
  add column if not exists restaurant_id uuid references restaurants(id) on delete cascade,
  add column if not exists branch_id uuid references branches(id) on delete set null,
  add column if not exists delta numeric(12,3),
  add column if not exists stock_after numeric(12,3),
  add column if not exists unit_cost numeric(12,4),
  add column if not exists reason text,
  add column if not exists reference_type text,
  add column if not exists reference_id uuid,
  add column if not exists group_id uuid;
update inventory_movements m set
  restaurant_id = i.restaurant_id, branch_id = i.branch_id,
  delta = case when m.type in ('PURCHASE', 'RETURN') then m.quantity else -abs(m.quantity) end,
  reference_type = case when m.reference_order_id is not null then 'ORDER_SALE' else 'MANUAL' end
  from inventory_items i where i.id = m.inventory_item_id;
alter table inventory_movements alter column restaurant_id set not null, alter column delta set not null;
create index idx_inventory_movements_restaurant on inventory_movements(restaurant_id, created_at desc);
create index idx_inventory_movements_item_time on inventory_movements(inventory_item_id, created_at desc);
-- Aynı sipariş aynı malzemeyi iki kez DÜŞEMEZ (çift düşüm arka güvencesi).
create unique index uq_inventory_order_sale on inventory_movements(reference_order_id, inventory_item_id)
  where reference_type = 'ORDER_SALE';

create or replace function inventory_movements_immutable()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' and pg_trigger_depth() > 1 then return old; end if; -- restoran cascade silme
  raise exception 'INVENTORY_MOVEMENT_IMMUTABLE';
end;
$$;
create trigger trg_inventory_movements_immutable before update or delete on inventory_movements
  for each row execute function inventory_movements_immutable();

-- Doğrudan stok yazımını engelle (sadece _apply_inventory_movement bayrak koyar).
create or replace function guard_inventory_stock_write()
returns trigger language plpgsql as $$
begin
  if new.current_stock is distinct from old.current_stock and coalesce(current_setting('servio.inv_write', true), '') <> '1' then
    raise exception 'STOCK_WRITE_FORBIDDEN: stok sadece hareket kaydıyla değişir';
  end if;
  return new;
end;
$$;
create trigger trg_guard_inventory_stock_write before update on inventory_items
  for each row execute function guard_inventory_stock_write();

-- Geçmişi olan kalem silinemez (arşivlenir: is_active=false). Restoran cascade'i serbest.
create or replace function guard_inventory_item_delete()
returns trigger language plpgsql as $$
begin
  if pg_trigger_depth() = 1 and exists (select 1 from inventory_movements where inventory_item_id = old.id) then
    raise exception 'ITEM_HAS_HISTORY: silmek yerine arşivleyin';
  end if;
  return old;
end;
$$;
create trigger trg_guard_inventory_item_delete before delete on inventory_items
  for each row execute function guard_inventory_item_delete();

-- Başlangıç stoğu ile oluşturulan kalem de bir hareket kaydı bırakır.
create or replace function record_initial_inventory_stock()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.current_stock <> 0 then
    insert into inventory_movements (inventory_item_id, restaurant_id, branch_id, type, quantity, delta, stock_after, reason, reference_type)
    values (new.id, new.restaurant_id, new.branch_id, 'ADJUSTMENT', abs(new.current_stock), new.current_stock, new.current_stock, 'initial stock', 'MANUAL');
  end if;
  return null;
end;
$$;
create trigger trg_record_initial_inventory_stock after insert on inventory_items
  for each row execute function record_initial_inventory_stock();

-- Tenant tutarlılığı: tedarikçi/malzeme başka restorana ait olamaz.
create or replace function check_inventory_tenant()
returns trigger language plpgsql as $$
begin
  if new.supplier_id is not null and not exists (select 1 from suppliers where id = new.supplier_id and restaurant_id = new.restaurant_id) then
    raise exception 'TENANT_MISMATCH: supplier';
  end if;
  if new.category_id is not null and not exists (select 1 from inventory_categories where id = new.category_id and restaurant_id = new.restaurant_id) then
    raise exception 'TENANT_MISMATCH: category';
  end if;
  return new;
end;
$$;
create trigger trg_check_inventory_tenant before insert or update on inventory_items
  for each row execute function check_inventory_tenant();

-- ============================================================================
-- 4) Yetki yardımcıları + çekirdek stok fonksiyonu
-- ============================================================================
create or replace function _inv_staff(p_restaurant uuid, p_branch uuid)
returns uuid language plpgsql stable security definer set search_path = public as $$
declare v staff%rowtype;
begin
  select * into v from staff where user_id = auth.uid() and restaurant_id = p_restaurant and is_active = true;
  if not found or not auth_can(p_restaurant, 'can_manage_inventory') then raise exception 'PERMISSION_DENIED: can_manage_inventory'; end if;
  if v.branch_id is not null and p_branch is not null and v.branch_id <> p_branch then raise exception 'PERMISSION_DENIED: branch'; end if;
  return v.id;
end;
$$;

-- Dahili: satır kilidi + stok güncelleme + değiştirilemez hareket kaydı (tek transaction).
create or replace function _apply_inventory_movement(
  p_item uuid, p_type inventory_movement_type, p_delta numeric, p_reason text,
  p_ref_type text, p_ref_id uuid, p_order uuid, p_unit_cost numeric, p_group uuid, p_staff uuid, p_allow_negative boolean
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_item inventory_items%rowtype; v_new numeric; v_id uuid; v_old_cost numeric; v_new_cost numeric;
begin
  if p_delta = 0 then raise exception 'INVALID_QUANTITY'; end if;
  select * into v_item from inventory_items where id = p_item for update;
  if not found then raise exception 'ITEM_NOT_FOUND'; end if;
  v_new := v_item.current_stock + p_delta;
  if v_new < 0 and not p_allow_negative then raise exception 'INSUFFICIENT_STOCK: % (mevcut %)', v_item.name, v_item.current_stock; end if;

  perform set_config('servio.inv_write', '1', true);
  update inventory_items set current_stock = v_new where id = p_item;
  perform set_config('servio.inv_write', '', true);

  -- Ağırlıklı ortalama maliyet: sadece gelen stokta ve geçerli birim maliyet verilmişse.
  if p_delta > 0 and p_type in ('PURCHASE', 'TRANSFER') and p_unit_cost is not null and p_unit_cost > 0 then
    select cost_per_unit into v_old_cost from inventory_item_costs where inventory_item_id = p_item;
    v_new_cost := case when v_old_cost is null or v_old_cost = 0 or v_item.current_stock <= 0 then p_unit_cost
                        else round((v_item.current_stock * v_old_cost + p_delta * p_unit_cost) / (v_item.current_stock + p_delta), 4) end;
    insert into inventory_item_costs (inventory_item_id, restaurant_id, cost_per_unit)
      values (p_item, v_item.restaurant_id, v_new_cost)
      on conflict (inventory_item_id) do update set cost_per_unit = excluded.cost_per_unit, updated_at = now();
  end if;

  insert into inventory_movements (inventory_item_id, restaurant_id, branch_id, type, quantity, delta, stock_after, unit_cost,
      reason, reference_type, reference_id, reference_order_id, group_id, created_by)
  values (p_item, v_item.restaurant_id, v_item.branch_id, p_type, abs(p_delta), p_delta, v_new, p_unit_cost,
      p_reason, coalesce(p_ref_type, 'MANUAL'), p_ref_id, p_order, p_group, p_staff)
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function _apply_inventory_movement(uuid, inventory_movement_type, numeric, text, text, uuid, uuid, numeric, uuid, uuid, boolean) from public, anon, authenticated;

-- Manuel hareket: WASTE (-), PURCHASE (+), RETURN (+). SALE/TRANSFER/ADJUSTMENT ayrı yollardan.
create or replace function record_inventory_movement(p_item uuid, p_type inventory_movement_type, p_quantity numeric, p_reason text default null, p_unit_cost numeric default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_item inventory_items%rowtype; v_staff uuid;
begin
  if p_type not in ('WASTE', 'PURCHASE', 'RETURN') then raise exception 'INVALID_MOVEMENT_TYPE'; end if;
  if p_quantity is null or p_quantity <= 0 then raise exception 'INVALID_QUANTITY'; end if;
  select * into v_item from inventory_items where id = p_item;
  if not found then raise exception 'ITEM_NOT_FOUND'; end if;
  v_staff := _inv_staff(v_item.restaurant_id, v_item.branch_id);
  return _apply_inventory_movement(p_item, p_type, case when p_type = 'WASTE' then -p_quantity else p_quantity end,
    p_reason, 'MANUAL', null, null, p_unit_cost, null, v_staff, false);
end;
$$;
grant execute on function record_inventory_movement(uuid, inventory_movement_type, numeric, text, numeric) to authenticated;

-- Sayım düzeltmesi: yeni (sayılan) stok verilir, fark ADJUSTMENT olarak kaydedilir.
create or replace function adjust_inventory_stock(p_item uuid, p_counted numeric, p_reason text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_item inventory_items%rowtype; v_staff uuid;
begin
  if p_counted is null or p_counted < 0 then raise exception 'INVALID_QUANTITY'; end if;
  select * into v_item from inventory_items where id = p_item;
  if not found then raise exception 'ITEM_NOT_FOUND'; end if;
  v_staff := _inv_staff(v_item.restaurant_id, v_item.branch_id);
  if p_counted = v_item.current_stock then return null; end if;
  return _apply_inventory_movement(p_item, 'ADJUSTMENT', p_counted - v_item.current_stock, coalesce(p_reason, 'stock count'), 'MANUAL', null, null, null, null, v_staff, false);
end;
$$;
grant execute on function adjust_inventory_stock(uuid, numeric, text) to authenticated;

-- Şubeler/kalemler arası transfer: iki hareket, aynı group_id, tek transaction.
create or replace function transfer_inventory_stock(p_from uuid, p_to uuid, p_quantity numeric, p_note text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare a inventory_items%rowtype; b inventory_items%rowtype; v_staff uuid; v_group uuid := gen_random_uuid(); v_cost numeric;
begin
  if p_quantity is null or p_quantity <= 0 then raise exception 'INVALID_QUANTITY'; end if;
  if p_from = p_to then raise exception 'INVALID_TRANSFER'; end if;
  -- Kilit sırası deterministik (deadlock önleme).
  perform 1 from inventory_items where id in (p_from, p_to) order by id for update;
  select * into a from inventory_items where id = p_from;
  select * into b from inventory_items where id = p_to;
  if a.id is null or b.id is null then raise exception 'ITEM_NOT_FOUND'; end if;
  if a.restaurant_id <> b.restaurant_id then raise exception 'TENANT_MISMATCH'; end if;
  if a.unit <> b.unit then raise exception 'UNIT_MISMATCH'; end if;
  v_staff := _inv_staff(a.restaurant_id, a.branch_id);
  select cost_per_unit into v_cost from inventory_item_costs where inventory_item_id = p_from;
  perform _apply_inventory_movement(p_from, 'TRANSFER', -p_quantity, p_note, 'TRANSFER', p_to, null, v_cost, v_group, v_staff, false);
  perform _apply_inventory_movement(p_to, 'TRANSFER', p_quantity, p_note, 'TRANSFER', p_from, null, v_cost, v_group, v_staff, false);
  return v_group;
end;
$$;
grant execute on function transfer_inventory_stock(uuid, uuid, numeric, text) to authenticated;

-- Maliyeti elle güncelle (bilinen değer). NULL = bilinmiyor.
create or replace function set_inventory_cost(p_item uuid, p_cost numeric)
returns void language plpgsql security definer set search_path = public as $$
declare v_item inventory_items%rowtype;
begin
  select * into v_item from inventory_items where id = p_item;
  if not found then raise exception 'ITEM_NOT_FOUND'; end if;
  perform _inv_staff(v_item.restaurant_id, v_item.branch_id);
  if p_cost is not null and p_cost < 0 then raise exception 'INVALID_COST'; end if;
  insert into inventory_item_costs (inventory_item_id, restaurant_id, cost_per_unit) values (p_item, v_item.restaurant_id, p_cost)
    on conflict (inventory_item_id) do update set cost_per_unit = excluded.cost_per_unit, updated_at = now();
end;
$$;
grant execute on function set_inventory_cost(uuid, numeric) to authenticated;

-- ============================================================================
-- 5) Reçeteler (ürün + modifikatör) — tutarlı ve atomik
-- ============================================================================
create table option_value_recipe_items (
  id uuid primary key default uuid_generate_v4(),
  option_value_id uuid not null references menu_item_option_values(id) on delete cascade,
  inventory_item_id uuid not null references inventory_items(id) on delete cascade,
  quantity numeric(12,3) not null check (quantity > 0),
  unique (option_value_id, inventory_item_id)
);
create index idx_ovri_inventory on option_value_recipe_items(inventory_item_id);
alter table recipe_items add constraint recipe_items_qty_positive check (quantity > 0);
create unique index if not exists uq_recipe_item_once on recipe_items(recipe_id, inventory_item_id);

create or replace function check_recipe_tenant()
returns trigger language plpgsql as $$
declare v_rest uuid; v_inv_rest uuid;
begin
  select restaurant_id into v_inv_rest from inventory_items where id = new.inventory_item_id;
  if tg_table_name = 'recipe_items' then
    select mi.restaurant_id into v_rest from recipes r join menu_items mi on mi.id = r.menu_item_id where r.id = new.recipe_id;
  else
    select mi.restaurant_id into v_rest from menu_item_option_values v join menu_item_options o on o.id = v.option_id join menu_items mi on mi.id = o.menu_item_id where v.id = new.option_value_id;
  end if;
  if v_rest is distinct from v_inv_rest then raise exception 'TENANT_MISMATCH: recipe ingredient'; end if;
  return new;
end;
$$;
create trigger trg_check_recipe_tenant before insert or update on recipe_items for each row execute function check_recipe_tenant();
create trigger trg_check_ovri_tenant before insert or update on option_value_recipe_items for each row execute function check_recipe_tenant();

-- p_items: [{"inventory_item_id": uuid, "quantity": number}] — boş dizi reçeteyi siler.
create or replace function set_recipe(p_menu_item uuid, p_items jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare v_rest uuid; v_recipe uuid; r record;
begin
  select restaurant_id into v_rest from menu_items where id = p_menu_item;
  if v_rest is null or not auth_can(v_rest, 'can_edit_menu') then raise exception 'PERMISSION_DENIED: can_edit_menu'; end if;
  if jsonb_typeof(p_items) <> 'array' then raise exception 'INVALID_RECIPE'; end if;
  select id into v_recipe from recipes where menu_item_id = p_menu_item;
  if jsonb_array_length(p_items) = 0 then
    if v_recipe is not null then delete from recipes where id = v_recipe; end if;
    return;
  end if;
  if v_recipe is null then insert into recipes (menu_item_id) values (p_menu_item) returning id into v_recipe; end if;
  delete from recipe_items where recipe_id = v_recipe;
  for r in select (x->>'inventory_item_id')::uuid as item, sum((x->>'quantity')::numeric) as qty from jsonb_array_elements(p_items) x group by 1 loop
    if r.qty is null or r.qty <= 0 then raise exception 'INVALID_QUANTITY'; end if;
    insert into recipe_items (recipe_id, inventory_item_id, quantity) values (v_recipe, r.item, r.qty);
  end loop;
end;
$$;
grant execute on function set_recipe(uuid, jsonb) to authenticated;

create or replace function set_option_value_recipe(p_option_value uuid, p_items jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare v_rest uuid; r record;
begin
  select mi.restaurant_id into v_rest from menu_item_option_values v join menu_item_options o on o.id = v.option_id join menu_items mi on mi.id = o.menu_item_id where v.id = p_option_value;
  if v_rest is null or not auth_can(v_rest, 'can_edit_menu') then raise exception 'PERMISSION_DENIED: can_edit_menu'; end if;
  delete from option_value_recipe_items where option_value_id = p_option_value;
  for r in select (x->>'inventory_item_id')::uuid as item, sum((x->>'quantity')::numeric) as qty from jsonb_array_elements(p_items) x group by 1 loop
    if r.qty is null or r.qty <= 0 then raise exception 'INVALID_QUANTITY'; end if;
    insert into option_value_recipe_items (option_value_id, inventory_item_id, quantity) values (p_option_value, r.item, r.qty);
  end loop;
end;
$$;
grant execute on function set_option_value_recipe(uuid, jsonb) to authenticated;

-- ============================================================================
-- 6) Sipariş satışı → reçeteden otomatik, TEK SEFER düşüm
--    Düşüm anı: siparişin TÜM mutfak fişleri tamamlandığında (order_complete).
--    İptal/void: düşüm hiç yapılmamışsa hiçbir şey olmaz; yapılmışsa GERİ ALINMAZ
--    (yemek hazırlanmıştı → fire). Düzeltme gerekirse yönetici manuel RETURN yapar.
-- ============================================================================
-- Reçetedeki malzeme başka şubenin kalemiyse, siparişin şubesindeki eşini (SKU/ad+birim) kullanır.
create or replace function _resolve_branch_item(p_item uuid, p_branch uuid)
returns uuid language sql stable security definer set search_path = public as $$
  select coalesce((
    select b.id from inventory_items a join inventory_items b
      on b.restaurant_id = a.restaurant_id and b.branch_id = p_branch and b.is_active and b.unit = a.unit
      and ((a.sku is not null and b.sku = a.sku) or (a.sku is null and lower(b.name) = lower(a.name)))
    where a.id = p_item and a.branch_id is distinct from p_branch limit 1
  ), p_item);
$$;

create or replace function deduct_inventory_for_order(p_order uuid)
returns int language plpgsql security definer set search_path = public as $$
declare v_order orders%rowtype; r record; v_n int := 0; v_item uuid;
begin
  select * into v_order from orders where id = p_order for update; -- aynı siparişi eşzamanlı çift düşümü serileştirir
  if not found or v_order.status in ('DRAFT', 'CANCELLED', 'VOIDED', 'REFUNDED') then return 0; end if;
  for r in
    select inventory_item_id, sum(need) as need from (
      select ri.inventory_item_id, ri.quantity * oi.quantity as need
        from order_items oi join recipes rc on rc.menu_item_id = oi.menu_item_id join recipe_items ri on ri.recipe_id = rc.id
        where oi.order_id = p_order
      union all
      select vr.inventory_item_id, vr.quantity * oi.quantity
        from order_items oi join order_item_modifiers m on m.order_item_id = oi.id
        join option_value_recipe_items vr on vr.option_value_id = m.option_value_id
        where oi.order_id = p_order
    ) t group by inventory_item_id
  loop
    v_item := _resolve_branch_item(r.inventory_item_id, v_order.branch_id);
    if exists (select 1 from inventory_movements where reference_order_id = p_order and inventory_item_id = v_item and reference_type = 'ORDER_SALE') then continue; end if;
    perform _apply_inventory_movement(v_item, 'SALE', -r.need, 'order #' || v_order.order_number, 'ORDER_SALE', p_order, p_order, null, null, null, true);
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;
revoke all on function deduct_inventory_for_order(uuid) from public, anon, authenticated;

create or replace function deduct_inventory_on_order_complete()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from order_items oi where oi.order_id = new.order_id
             and not exists (select 1 from kitchen_order_items k where k.order_item_id = oi.id)) then return null; end if; -- henüz ateşlenmemiş kurs var
  if exists (select 1 from kitchen_orders k where k.order_id = new.order_id and k.status not in ('COMPLETED', 'CANCELLED')) then return null; end if;
  begin
    perform deduct_inventory_for_order(new.order_id);
  exception when others then
    -- Envanter hatası mutfağı ASLA bloklamaz; ama sessiz de kalmaz: denetim kaydı bırakır.
    insert into audit_logs (restaurant_id, action, entity, entity_id, metadata)
      select o.restaurant_id, 'inventory.deduct_failed', 'orders', o.id, jsonb_build_object('error', sqlerrm) from orders o where o.id = new.order_id;
  end;
  return null;
end;
$$;
create trigger trg_deduct_inventory_on_complete after update of status on kitchen_orders
  for each row when (new.status = 'COMPLETED' and old.status is distinct from new.status)
  execute function deduct_inventory_on_order_complete();

-- ============================================================================
-- 7) Satın alma siparişleri
-- ============================================================================
create type purchase_order_status as enum ('DRAFT', 'ORDERED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED');

create table purchase_orders (
  id uuid primary key default uuid_generate_v4(),
  po_number bigserial,
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  branch_id uuid references branches(id) on delete set null,
  supplier_id uuid not null references suppliers(id) deferrable initially deferred, -- geçmişi olan tedarikçi silinemez; restoran cascade'i transaction sonunda kontrol edilir
  status purchase_order_status not null default 'DRAFT',
  notes text,
  expected_at date,
  ordered_at timestamptz, received_at timestamptz,
  created_by uuid references staff(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index idx_po_restaurant on purchase_orders(restaurant_id, created_at desc);
create index idx_po_supplier on purchase_orders(supplier_id, created_at desc);
create trigger trg_set_updated_at before update on purchase_orders for each row execute function set_updated_at();

create table purchase_order_items (
  id uuid primary key default uuid_generate_v4(),
  purchase_order_id uuid not null references purchase_orders(id) on delete cascade,
  inventory_item_id uuid not null references inventory_items(id) deferrable initially deferred, -- (bkz. yukarı)
  quantity_ordered numeric(12,3) not null check (quantity_ordered > 0),
  quantity_received numeric(12,3) not null default 0 check (quantity_received >= 0),
  unit_cost numeric(12,4) check (unit_cost is null or unit_cost >= 0),
  unique (purchase_order_id, inventory_item_id),
  check (quantity_received <= quantity_ordered)
);
create index idx_poi_item on purchase_order_items(inventory_item_id);

-- Alındı kayıtları: aynı istek iki kez stok eklemez (çift tıklama / ağ tekrarı).
create table purchase_receipts (
  id uuid primary key, -- istemcinin ürettiği idempotency anahtarı
  purchase_order_id uuid not null references purchase_orders(id) on delete cascade,
  received_by uuid references staff(id) on delete set null,
  created_at timestamptz not null default now()
);

create or replace function check_po_tenant()
returns trigger language plpgsql as $$
declare v_rest uuid;
begin
  if tg_table_name = 'purchase_orders' then
    if not exists (select 1 from suppliers where id = new.supplier_id and restaurant_id = new.restaurant_id) then raise exception 'TENANT_MISMATCH: supplier'; end if;
  else
    select p.restaurant_id into v_rest from purchase_orders p where p.id = new.purchase_order_id;
    if not exists (select 1 from inventory_items where id = new.inventory_item_id and restaurant_id = v_rest) then raise exception 'TENANT_MISMATCH: item'; end if;
  end if;
  return new;
end;
$$;
create trigger trg_check_po_tenant before insert or update on purchase_orders for each row execute function check_po_tenant();
create trigger trg_check_poi_tenant before insert or update on purchase_order_items for each row execute function check_po_tenant();

-- Kalemler sadece DRAFT'ta düzenlenir (alım fonksiyonu bayrakla quantity_received günceller).
create or replace function guard_po_items()
returns trigger language plpgsql as $$
declare v_status purchase_order_status;
begin
  if coalesce(current_setting('servio.po_receive', true), '') = '1' then return coalesce(new, old); end if;
  select status into v_status from purchase_orders where id = coalesce(new.purchase_order_id, old.purchase_order_id);
  if v_status is distinct from 'DRAFT' and pg_trigger_depth() = 1 then raise exception 'PO_NOT_EDITABLE: %', v_status; end if;
  return coalesce(new, old);
end;
$$;
create trigger trg_guard_po_items before insert or update or delete on purchase_order_items for each row execute function guard_po_items();

-- Durum makinesi: DRAFT→ORDERED|CANCELLED, ORDERED→CANCELLED, alım durumları sadece alım fonksiyonundan.
create or replace function validate_po_status()
returns trigger language plpgsql as $$
begin
  if new.status = old.status then return new; end if;
  if coalesce(current_setting('servio.po_receive', true), '') = '1' and new.status in ('PARTIALLY_RECEIVED', 'RECEIVED')
     and old.status in ('ORDERED', 'PARTIALLY_RECEIVED') then
    if new.status = 'RECEIVED' then new.received_at := now(); end if;
    return new;
  end if;
  if (old.status, new.status) in (('DRAFT', 'ORDERED'), ('DRAFT', 'CANCELLED'), ('ORDERED', 'CANCELLED'), ('PARTIALLY_RECEIVED', 'CANCELLED')) then
    if new.status = 'ORDERED' then
      if not exists (select 1 from purchase_order_items where purchase_order_id = new.id) then raise exception 'PO_EMPTY'; end if;
      new.ordered_at := now();
    end if;
    return new;
  end if;
  raise exception 'INVALID_PO_TRANSITION: % -> %', old.status, new.status;
end;
$$;
create trigger trg_validate_po_status before update of status on purchase_orders for each row execute function validate_po_status();

-- Mal kabul: kısmi/tam; her satır PURCHASE hareketi üretir; ağırlıklı ortalama maliyet güncellenir.
-- p_lines: [{"po_item_id": uuid, "quantity": number, "unit_cost": number?}]
create or replace function receive_purchase_order(p_po uuid, p_lines jsonb, p_receipt_key uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_po purchase_orders%rowtype; v_staff uuid; l jsonb; v_line purchase_order_items%rowtype; v_qty numeric; v_cost numeric; v_open int;
begin
  select * into v_po from purchase_orders where id = p_po for update; -- eşzamanlı alımları serileştirir
  if not found then raise exception 'PO_NOT_FOUND'; end if;
  v_staff := _inv_staff(v_po.restaurant_id, v_po.branch_id);
  if exists (select 1 from purchase_receipts where id = p_receipt_key) then
    return jsonb_build_object('duplicate', true, 'status', v_po.status);
  end if;
  if v_po.status not in ('ORDERED', 'PARTIALLY_RECEIVED') then raise exception 'PO_NOT_RECEIVABLE: %', v_po.status; end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then raise exception 'EMPTY_RECEIPT'; end if;
  insert into purchase_receipts (id, purchase_order_id, received_by) values (p_receipt_key, p_po, v_staff);

  perform set_config('servio.po_receive', '1', true);
  for l in select * from jsonb_array_elements(p_lines) loop
    v_qty := (l->>'quantity')::numeric;
    if v_qty is null or v_qty <= 0 then raise exception 'INVALID_QUANTITY'; end if;
    select * into v_line from purchase_order_items where id = (l->>'po_item_id')::uuid and purchase_order_id = p_po for update;
    if not found then raise exception 'PO_ITEM_NOT_FOUND'; end if;
    if v_line.quantity_received + v_qty > v_line.quantity_ordered then raise exception 'OVER_RECEIPT: sipariş edilenden fazla'; end if;
    v_cost := coalesce(nullif(l->>'unit_cost', '')::numeric, v_line.unit_cost);
    update purchase_order_items set quantity_received = quantity_received + v_qty, unit_cost = coalesce(v_cost, unit_cost) where id = v_line.id;
    perform _apply_inventory_movement(v_line.inventory_item_id, 'PURCHASE', v_qty, 'PO #' || v_po.po_number, 'PO_RECEIPT', p_po, null, v_cost, null, v_staff, false);
  end loop;
  select count(*) into v_open from purchase_order_items where purchase_order_id = p_po and quantity_received < quantity_ordered;
  update purchase_orders set status = case when v_open = 0 then 'RECEIVED' else 'PARTIALLY_RECEIVED' end::purchase_order_status where id = p_po;
  perform set_config('servio.po_receive', '', true);
  return jsonb_build_object('duplicate', false, 'status', (select status from purchase_orders where id = p_po));
end;
$$;
grant execute on function receive_purchase_order(uuid, jsonb, uuid) to authenticated;

-- Tedarikçi satın alma geçmişi (sadece alınmış/ sipariş edilmiş toplamlar; bilinmeyen maliyet toplama katılmaz).
create or replace function supplier_purchase_history(p_supplier uuid)
returns table (po_id uuid, po_number bigint, status purchase_order_status, ordered_at timestamptz, received_at timestamptz, ordered_value numeric, received_value numeric, lines_missing_cost int)
language plpgsql stable security definer set search_path = public as $$
declare v_rest uuid;
begin
  select restaurant_id into v_rest from suppliers where id = p_supplier;
  if v_rest is null or not auth_can(v_rest, 'can_manage_inventory') then raise exception 'PERMISSION_DENIED: can_manage_inventory'; end if;
  return query
    select p.id, p.po_number, p.status, p.ordered_at, p.received_at,
      coalesce(sum(i.quantity_ordered * i.unit_cost), 0), coalesce(sum(i.quantity_received * i.unit_cost), 0),
      count(*) filter (where i.unit_cost is null)::int
    from purchase_orders p left join purchase_order_items i on i.purchase_order_id = p.id
    where p.supplier_id = p_supplier group by p.id order by p.created_at desc;
end;
$$;
grant execute on function supplier_purchase_history(uuid) to authenticated;

-- ============================================================================
-- 8) Maliyet & değerleme (finansal → can_view_profit)
-- ============================================================================
-- Ürün maliyeti: reçete varsa hesaplanır. Bilinmeyen maliyetli malzeme varsa cost_complete=false ve
-- kâr/marj NULL döner (uydurma yok).
create or replace function get_menu_item_costs(p_restaurant uuid)
returns table (menu_item_id uuid, name text, price numeric, has_recipe boolean, ingredients int, ingredients_costed int,
               known_cost numeric, cost_complete boolean, gross_profit numeric, margin_pct numeric)
language plpgsql stable security definer set search_path = public as $$
begin
  if not auth_can(p_restaurant, 'can_view_profit') then raise exception 'PERMISSION_DENIED: can_view_profit'; end if;
  return query
  select m.id, m.name,
    case when m.discounted_price is not null and m.discounted_price < m.price then m.discounted_price else m.price end,
    rc.id is not null,
    coalesce(agg.n, 0)::int, coalesce(agg.costed, 0)::int, agg.cost,
    (rc.id is not null and coalesce(agg.n, 0) > 0 and agg.n = agg.costed),
    case when rc.id is not null and agg.n > 0 and agg.n = agg.costed
         then round((case when m.discounted_price is not null and m.discounted_price < m.price then m.discounted_price else m.price end) - agg.cost, 2) end,
    case when rc.id is not null and agg.n > 0 and agg.n = agg.costed and (case when m.discounted_price is not null and m.discounted_price < m.price then m.discounted_price else m.price end) > 0
         then round(((case when m.discounted_price is not null and m.discounted_price < m.price then m.discounted_price else m.price end) - agg.cost)
                    / (case when m.discounted_price is not null and m.discounted_price < m.price then m.discounted_price else m.price end) * 100, 1) end
  from menu_items m
  left join recipes rc on rc.menu_item_id = m.id
  left join lateral (
    select count(*) n, count(c.cost_per_unit) filter (where c.cost_per_unit > 0) costed,
           sum(ri.quantity * c.cost_per_unit) filter (where c.cost_per_unit > 0) cost
    from recipe_items ri left join inventory_item_costs c on c.inventory_item_id = ri.inventory_item_id
    where ri.recipe_id = rc.id
  ) agg on true
  where m.restaurant_id = p_restaurant;
end;
$$;
grant execute on function get_menu_item_costs(uuid) to authenticated;

create or replace function get_inventory_valuation(p_restaurant uuid, p_branch uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare r jsonb;
begin
  if not auth_can(p_restaurant, 'can_view_profit') then raise exception 'PERMISSION_DENIED: can_view_profit'; end if;
  select jsonb_build_object(
    'total_value', coalesce(sum(greatest(i.current_stock, 0) * c.cost_per_unit) filter (where c.cost_per_unit > 0), 0),
    'items_total', count(*),
    'items_with_cost', count(*) filter (where c.cost_per_unit > 0),
    'items_missing_cost', count(*) filter (where c.cost_per_unit is null or c.cost_per_unit = 0),
    'complete', count(*) filter (where c.cost_per_unit is null or c.cost_per_unit = 0) = 0)
  into r
  from inventory_items i left join inventory_item_costs c on c.inventory_item_id = i.id
  where i.restaurant_id = p_restaurant and i.is_active and (p_branch is null or i.branch_id = p_branch);
  return r;
end;
$$;
grant execute on function get_inventory_valuation(uuid, uuid) to authenticated;

-- ============================================================================
-- 9) RLS
-- ============================================================================
alter table suppliers enable row level security;
alter table inventory_item_costs enable row level security;
alter table option_value_recipe_items enable row level security;
alter table purchase_orders enable row level security;
alter table purchase_order_items enable row level security;
alter table purchase_receipts enable row level security;

create policy "inv_manage_suppliers" on suppliers for all
  using (auth_can(restaurant_id, 'can_manage_inventory')) with check (auth_can(restaurant_id, 'can_manage_inventory'));

create policy "costs_read" on inventory_item_costs for select
  using (auth_can(restaurant_id, 'can_view_profit') or auth_can(restaurant_id, 'can_manage_inventory'));
-- Yazma yok: maliyet sadece set_inventory_cost/alım fonksiyonlarıyla değişir.

create policy "staff_read_ovri" on option_value_recipe_items for select
  using (inventory_item_id in (select id from inventory_items where restaurant_id in (select auth_staff_restaurant_ids())));
-- Yazma yok: set_option_value_recipe() ile.

create policy "po_manage" on purchase_orders for all
  using (auth_can(restaurant_id, 'can_manage_inventory')) with check (auth_can(restaurant_id, 'can_manage_inventory'));
create policy "poi_manage" on purchase_order_items for all
  using (purchase_order_id in (select id from purchase_orders where auth_can(restaurant_id, 'can_manage_inventory')))
  with check (purchase_order_id in (select id from purchase_orders where auth_can(restaurant_id, 'can_manage_inventory')));
create policy "receipts_read" on purchase_receipts for select
  using (purchase_order_id in (select id from purchase_orders where auth_can(restaurant_id, 'can_manage_inventory')));

-- Hareketler: doğrudan INSERT kapalı (sadece fonksiyonlar). Okuma: envanter yöneticileri.
drop policy if exists "staff_write_inventory_movements" on inventory_movements;
drop policy if exists "staff_read_inventory_movements" on inventory_movements;
create policy "inv_read_movements" on inventory_movements for select
  using (auth_can(restaurant_id, 'can_manage_inventory'));

-- Reçete yazımı artık set_recipe() ile atomik/yetkili; doğrudan yazma manager rolüyle kalır (geri uyum),
-- ancak tenant tutarlılığı tetikleyiciyle zorunlu.

-- Envanter kalemi yazma: can_manage_inventory (yönetici rolleri zaten muaf).
drop policy if exists "manager_write_inventory_items" on inventory_items;
create policy "inv_write_items" on inventory_items for all
  using (auth_can(restaurant_id, 'can_manage_inventory')) with check (auth_can(restaurant_id, 'can_manage_inventory'));

-- Stok görünümü (maliyet içermez): düşük/tükenmiş bayrakları sunucuda hesaplanır.
create or replace view inventory_overview with (security_invoker = true) as
  select i.*, (i.current_stock <= 0) as is_out,
         (i.current_stock > 0 and i.min_stock > 0 and i.current_stock <= i.min_stock) as is_low
  from inventory_items i where i.is_active;
grant select on inventory_overview to authenticated;

-- ============================================================================
-- 10) Audit: yeni tablolar + stok değişimi audit'e yazılmaz (hareket defteri zaten kayıt)
-- ============================================================================
create or replace function audit_row_change()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) - 'admin_pin_hash' end;
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) - 'admin_pin_hash' end;
  v_row jsonb := coalesce(v_new, v_old);
  v_diff jsonb := '{}'::jsonb;
  k text;
begin
  if tg_op = 'UPDATE' then
    for k in select jsonb_object_keys(v_new) loop
      if k not in ('updated_at', 'last_seen_at') and k <> all(coalesce(tg_argv, array[]::text[])) and v_new->k is distinct from v_old->k then
        v_diff := v_diff || jsonb_build_object(k, jsonb_build_object('old', v_old->k, 'new', v_new->k));
      end if;
    end loop;
    if v_diff = '{}'::jsonb then return null; end if;
  else
    v_diff := v_row;
  end if;
  if not exists (select 1 from restaurants where id = (v_row->>'restaurant_id')::uuid) then return null; end if;
  insert into audit_logs (restaurant_id, branch_id, user_id, action, entity, entity_id, metadata)
  values ((v_row->>'restaurant_id')::uuid, nullif(v_row->>'branch_id', '')::uuid, auth.uid(), tg_table_name || '.' || lower(tg_op), tg_table_name,
          coalesce(nullif(v_row->>'id', ''), v_row->>'restaurant_id')::uuid, v_diff);
  return null;
end;
$$;
drop trigger if exists trg_audit_row on inventory_items;
create trigger trg_audit_row after insert or update or delete on inventory_items
  for each row execute function audit_row_change('current_stock');
do $$
declare t text;
begin
  foreach t in array array['suppliers', 'purchase_orders', 'inventory_item_costs'] loop
    execute format('create trigger trg_audit_row after insert or update or delete on %I for each row execute function audit_row_change()', t);
  end loop;
end $$;
