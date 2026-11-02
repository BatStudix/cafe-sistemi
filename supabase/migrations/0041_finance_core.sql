-- FAZ 3a — Giderler, ürün maliyeti (COGS) anlık görüntüsü ve indirim motoru.
-- Tasarım ilkeleri:
--  * Para birimi/kural hesabı SUNUCUDA; istemci orders.discount_total'ı yazamaz.
--  * discounts.amount = müşterinin ÖDEYECEĞİ (KDV dahil) tutar; orders.discount_total = bu tutarların toplamı.
--    Raporlar KDV'yi orantılı düşürür (net_satış = alt_toplam - indirim * alt_toplam / toplam).
--  * COGS sadece siparişteki HER kalemin reçete maliyeti biliniyorsa "tam" sayılır; uydurma yok.
--  * SUPPLIERS gideri, COGS ile çift sayılmaması için işletme giderine dahil EDİLMEZ (ayrı gösterilir).
-- 0040'tan sonra çalıştırılmalıdır.

alter table restaurants add column if not exists timezone text not null default 'Europe/Istanbul';

insert into permissions (code, description) values
  ('can_manage_expenses', 'Giderleri yönetebilir'),
  ('can_manage_discounts', 'İndirim kurallarını yönetebilir')
on conflict (code) do nothing;

-- ============================================================================
-- 1) Giderler
-- ============================================================================
create type expense_category as enum ('RENT', 'ELECTRICITY', 'WATER', 'SALARIES', 'SUPPLIERS', 'MARKETING', 'MAINTENANCE', 'OTHER');

create table expenses (
  id uuid primary key default uuid_generate_v4(),
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  branch_id uuid references branches(id) on delete set null,
  category expense_category not null,
  amount numeric(12,2) not null check (amount > 0),
  expense_date date not null default current_date,
  payment_method text not null default 'CASH' check (payment_method in ('CASH', 'CARD', 'BANK_TRANSFER', 'OTHER')),
  description text,
  receipt_path text, -- expense-receipts bucket: <restaurant_id>/<dosya>
  created_by uuid references staff(id) on delete set null,
  is_deleted boolean not null default false,
  deleted_at timestamptz,
  deleted_by uuid references staff(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index idx_expenses_restaurant_date on expenses(restaurant_id, expense_date) where not is_deleted;
create index idx_expenses_branch on expenses(branch_id);
create trigger trg_set_updated_at before update on expenses for each row execute function set_updated_at();

create or replace function guard_expense()
returns trigger language plpgsql security definer set search_path = public as $$
declare v staff%rowtype;
begin
  if new.branch_id is not null and not exists (select 1 from branches where id = new.branch_id and restaurant_id = new.restaurant_id) then
    raise exception 'TENANT_MISMATCH: branch';
  end if;
  if new.receipt_path is not null and split_part(new.receipt_path, '/', 1) <> new.restaurant_id::text then
    raise exception 'INVALID_RECEIPT_PATH';
  end if;
  if auth.uid() is not null then
    select * into v from staff where user_id = auth.uid() and restaurant_id = new.restaurant_id and is_active;
    if not found then raise exception 'PERMISSION_DENIED'; end if;
    -- Şubeye bağlı personel sadece kendi şubesine gider girebilir/düzenleyebilir.
    if v.branch_id is not null and new.branch_id is distinct from v.branch_id then raise exception 'PERMISSION_DENIED: branch'; end if;
    if tg_op = 'INSERT' then new.created_by := v.id; end if;
    if tg_op = 'UPDATE' and new.is_deleted and not old.is_deleted then new.deleted_at := now(); new.deleted_by := v.id; end if;
  end if;
  return new;
end;
$$;
create trigger trg_guard_expense before insert or update on expenses for each row execute function guard_expense();

alter table expenses enable row level security;
create policy "expenses_read" on expenses for select
  using (auth_can(restaurant_id, 'can_manage_expenses') or auth_can(restaurant_id, 'can_view_profit'));
create policy "expenses_insert" on expenses for insert with check (auth_can(restaurant_id, 'can_manage_expenses'));
create policy "expenses_update" on expenses for update using (auth_can(restaurant_id, 'can_manage_expenses')) with check (auth_can(restaurant_id, 'can_manage_expenses'));
-- DELETE politikası yok: silme = is_deleted (geri alınabilir, denetlenebilir).
create trigger trg_audit_row after insert or update or delete on expenses for each row execute function audit_row_change();

-- Fiş/makbuz dosyaları: özel bucket, klasör = restaurant_id, sadece gider yöneticileri.
insert into storage.buckets (id, name, public) values ('expense-receipts', 'expense-receipts', false) on conflict (id) do nothing;
create policy "expense_receipts_read" on storage.objects for select
  using (bucket_id = 'expense-receipts' and auth_can(((storage.foldername(name))[1])::uuid, 'can_manage_expenses'));
create policy "expense_receipts_insert" on storage.objects for insert
  with check (bucket_id = 'expense-receipts' and auth_can(((storage.foldername(name))[1])::uuid, 'can_manage_expenses'));
create policy "expense_receipts_delete" on storage.objects for delete
  using (bucket_id = 'expense-receipts' and auth_can(((storage.foldername(name))[1])::uuid, 'can_manage_expenses'));

-- ============================================================================
-- 2) COGS anlık görüntüsü (sipariş mutfakta tamamlanınca, TEK sefer)
-- ============================================================================
alter table order_items
  add column if not exists cogs_unit numeric(12,4),
  add column if not exists cogs_status text check (cogs_status in ('COMPLETE', 'INCOMPLETE'));

-- Kalem başına maliyet: ürün reçetesi + seçilen modifikatörlerin reçeteleri.
--  * reçete yok / bir malzemenin maliyeti bilinmiyor  => INCOMPLETE (cogs_unit NULL)
--  * ücretli (price_delta<>0) modifikatörün reçetesi yok => INCOMPLETE; ücretsiz ve reçetesiz ("soğansız") => 0 katkı
create or replace function snapshot_order_cogs(p_order uuid)
returns void language plpgsql security definer set search_path = public as $$
declare r record; v_prod numeric; v_prod_ok boolean; v_mod numeric; v_mod_ok boolean;
begin
  for r in select oi.id, oi.menu_item_id from order_items oi where oi.order_id = p_order and oi.cogs_status is null loop
    select coalesce(sum(ri.quantity * c.cost_per_unit), 0), (count(*) > 0 and bool_and(coalesce(c.cost_per_unit, 0) > 0))
      into v_prod, v_prod_ok
      from recipes rc join recipe_items ri on ri.recipe_id = rc.id left join inventory_item_costs c on c.inventory_item_id = ri.inventory_item_id
      where rc.menu_item_id = r.menu_item_id;
    v_prod_ok := coalesce(v_prod_ok, false);

    v_mod := 0; v_mod_ok := true;
    declare m record; v_c numeric; v_n int; v_known int;
    begin
      for m in select mo.option_value_id, mo.price_delta from order_item_modifiers mo where mo.order_item_id = r.id loop
        select count(*), count(*) filter (where coalesce(c.cost_per_unit, 0) > 0), coalesce(sum(vr.quantity * c.cost_per_unit), 0)
          into v_n, v_known, v_c
          from option_value_recipe_items vr left join inventory_item_costs c on c.inventory_item_id = vr.inventory_item_id
          where vr.option_value_id = m.option_value_id;
        if v_n = 0 then
          if m.price_delta <> 0 then v_mod_ok := false; end if;
        elsif v_known < v_n then v_mod_ok := false;
        else v_mod := v_mod + v_c; end if;
      end loop;
    end;

    if v_prod_ok and v_mod_ok then
      update order_items set cogs_unit = round(v_prod + v_mod, 4), cogs_status = 'COMPLETE' where id = r.id;
    else
      update order_items set cogs_unit = null, cogs_status = 'INCOMPLETE' where id = r.id;
    end if;
  end loop;
end;
$$;
revoke all on function snapshot_order_cogs(uuid) from public, anon, authenticated;

create or replace function snapshot_cogs_on_order_complete()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from order_items oi where oi.order_id = new.order_id and not exists (select 1 from kitchen_order_items k where k.order_item_id = oi.id)) then return null; end if;
  if exists (select 1 from kitchen_orders k where k.order_id = new.order_id and k.status not in ('COMPLETED', 'CANCELLED')) then return null; end if;
  begin
    perform snapshot_order_cogs(new.order_id);
  exception when others then
    insert into audit_logs (restaurant_id, action, entity, entity_id, metadata)
      select o.restaurant_id, 'cogs.snapshot_failed', 'orders', o.id, jsonb_build_object('error', sqlerrm) from orders o where o.id = new.order_id;
  end;
  return null;
end;
$$;
create trigger trg_snapshot_cogs_on_complete after update of status on kitchen_orders
  for each row when (new.status = 'COMPLETED' and old.status is distinct from new.status)
  execute function snapshot_cogs_on_order_complete();

-- ============================================================================
-- 3) İndirim motoru
-- ============================================================================
create type discount_kind as enum ('PERCENT', 'FIXED', 'BOGO');
create type discount_scope as enum ('ORDER', 'PRODUCT', 'CATEGORY');

create table discount_rules (
  id uuid primary key default uuid_generate_v4(),
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  branch_id uuid references branches(id) on delete cascade, -- NULL = tüm şubeler
  name text not null,
  kind discount_kind not null,
  scope discount_scope not null default 'ORDER',
  value numeric(10,2) not null default 0 check (value >= 0),        -- PERCENT: 0-100, FIXED: birim başı tutar
  target_menu_item_id uuid references menu_items(id) on delete cascade,
  target_category_id uuid references menu_categories(id) on delete cascade,
  buy_qty int check (buy_qty >= 1), get_qty int check (get_qty >= 1), -- BOGO: al X, Y bedava
  min_order_amount numeric(10,2) not null default 0,                  -- alt toplam (KDV öncesi) alt sınırı
  coupon_code text,
  customer_id uuid references customers(id) on delete cascade,       -- müşteriye özel teklif
  auto_apply boolean not null default false,                          -- true: sipariş oluşurken otomatik (happy hour vb.)
  starts_at timestamptz, ends_at timestamptz,
  days_of_week smallint[],                                            -- 0=Pazar … 6=Cumartesi; NULL = her gün
  start_time time, end_time time,                                     -- restoran saat diliminde; start>end = gece yarısını aşar
  max_uses int check (max_uses is null or max_uses > 0),
  uses_count int not null default 0,
  is_active boolean not null default true,
  created_by uuid references staff(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (kind <> 'PERCENT' or value <= 100),
  check (scope <> 'PRODUCT' or target_menu_item_id is not null),
  check (scope <> 'CATEGORY' or target_category_id is not null),
  check (scope <> 'ORDER' or (target_menu_item_id is null and target_category_id is null)),
  check (kind <> 'BOGO' or (scope <> 'ORDER' and buy_qty is not null and get_qty is not null)),
  check (not (auto_apply and coupon_code is not null)),
  check (start_time is null or end_time is not null)
);
create unique index uq_discount_coupon on discount_rules(restaurant_id, lower(coupon_code)) where coupon_code is not null;
create index idx_discount_rules_restaurant on discount_rules(restaurant_id) where is_active;
create trigger trg_set_updated_at before update on discount_rules for each row execute function set_updated_at();

create or replace function check_discount_rule_tenant()
returns trigger language plpgsql as $$
begin
  if new.branch_id is not null and not exists (select 1 from branches where id = new.branch_id and restaurant_id = new.restaurant_id) then raise exception 'TENANT_MISMATCH: branch'; end if;
  if new.target_menu_item_id is not null and not exists (select 1 from menu_items where id = new.target_menu_item_id and restaurant_id = new.restaurant_id) then raise exception 'TENANT_MISMATCH: menu item'; end if;
  if new.target_category_id is not null and not exists (select 1 from menu_categories where id = new.target_category_id and restaurant_id = new.restaurant_id) then raise exception 'TENANT_MISMATCH: category'; end if;
  if new.customer_id is not null and not exists (select 1 from customers where id = new.customer_id and restaurant_id = new.restaurant_id) then raise exception 'TENANT_MISMATCH: customer'; end if;
  return new;
end;
$$;
create trigger trg_check_discount_rule_tenant before insert or update on discount_rules for each row execute function check_discount_rule_tenant();

alter table discount_rules enable row level security;
create policy "discount_rules_read" on discount_rules for select using (restaurant_id in (select auth_staff_restaurant_ids()));
create policy "discount_rules_write" on discount_rules for all
  using (auth_can(restaurant_id, 'can_manage_discounts')) with check (auth_can(restaurant_id, 'can_manage_discounts'));
create trigger trg_audit_row after insert or update or delete on discount_rules for each row execute function audit_row_change('uses_count');

-- Uygulanan indirimler (denetim kaydı): kim, ne zaman, hangi kural/sebeple.
alter table discounts
  add column if not exists branch_id uuid references branches(id) on delete set null,
  add column if not exists order_item_id uuid references order_items(id) on delete cascade,
  add column if not exists rule_id uuid references discount_rules(id) on delete set null,
  add column if not exists source text not null default 'MANUAL' check (source in ('AUTO', 'COUPON', 'OFFER', 'MANUAL')),
  add column if not exists reason text;
create index if not exists idx_discounts_order_item on discounts(order_item_id);
create index if not exists idx_discounts_rule on discounts(rule_id);
-- Aynı kupon/teklif aynı siparişe iki kez uygulanamaz.
create unique index uq_discount_rule_once on discounts(order_id, rule_id) where rule_id is not null and source in ('COUPON', 'OFFER');
-- İstemci doğrudan indirim yazamaz: sadece aşağıdaki RPC'ler (eski "cashier_write_discounts" kaldırılır).
drop policy if exists "cashier_write_discounts" on discounts;

-- orders.discount_total sadece indirim fonksiyonlarıyla değişir.
create or replace function guard_discount_total_write()
returns trigger language plpgsql as $$
begin
  if new.discount_total is distinct from old.discount_total and coalesce(current_setting('servio.disc_write', true), '') <> '1' then
    raise exception 'DISCOUNT_WRITE_FORBIDDEN: indirim sadece indirim fonksiyonlarıyla uygulanır';
  end if;
  return new;
end;
$$;
create trigger trg_guard_discount_total_write before update of discount_total on orders for each row execute function guard_discount_total_write();

-- Kural şu an geçerli mi? (etkin, tarih aralığı, gün, saat penceresi — restoran saat dilimiyle)
create or replace function _rule_active_now(r discount_rules, p_branch uuid, p_at timestamptz, p_tz text)
returns boolean language plpgsql stable as $$
declare v_local timestamp := p_at at time zone p_tz; v_dow int := extract(dow from p_at at time zone p_tz)::int; v_time time := (p_at at time zone p_tz)::time;
begin
  if not r.is_active then return false; end if;
  if r.branch_id is not null and r.branch_id is distinct from p_branch then return false; end if;
  if r.starts_at is not null and p_at < r.starts_at then return false; end if;
  if r.ends_at is not null and p_at > r.ends_at then return false; end if;
  if r.max_uses is not null and r.uses_count >= r.max_uses then return false; end if;
  if r.days_of_week is not null and not (v_dow = any(r.days_of_week)) then return false; end if;
  if r.start_time is not null then
    if r.start_time <= r.end_time then
      if not (v_time >= r.start_time and v_time < r.end_time) then return false; end if;
    else -- gece yarısını aşan pencere (ör. 22:00–02:00)
      if not (v_time >= r.start_time or v_time < r.end_time) then return false; end if;
    end if;
  end if;
  return true;
end;
$$;

create or replace function _recompute_order_discount(p_order uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_sum numeric; v_total numeric;
begin
  select total into v_total from orders where id = p_order;
  select coalesce(sum(amount), 0) into v_sum from discounts where order_id = p_order;
  perform set_config('servio.disc_write', '1', true);
  update orders set discount_total = least(v_sum, v_total) where id = p_order;
  perform set_config('servio.disc_write', '', true);
  perform recompute_order_payment_status(p_order); -- borç değişti: ödenmiş sayılabilir
end;
$$;
revoke all on function _recompute_order_discount(uuid) from public, anon, authenticated;

-- Bir kuralı siparişe uygular (kalemler için KDV öncesi hesap, kayıt KDV dahil). Dönen: eklenen (KDV dahil) tutar.
create or replace function _apply_rule_to_order(p_order uuid, p_rule uuid, p_source text, p_staff uuid)
returns numeric language plpgsql security definer set search_path = public as $$
declare
  o orders%rowtype; r discount_rules%rowtype; v_k numeric; l record; v_d numeric; v_old numeric; v_old_id uuid;
  v_total_added numeric := 0; v_base numeric; v_existing_pretax numeric; v_free int;
begin
  select * into o from orders where id = p_order;
  select * into r from discount_rules where id = p_rule;
  if o.subtotal <= 0 or o.total <= 0 then return 0; end if;
  v_k := o.total / o.subtotal; -- 1 + KDV oranı
  if o.subtotal < r.min_order_amount then return 0; end if;

  if r.scope = 'ORDER' then
    select coalesce(sum(amount), 0) / v_k into v_existing_pretax from discounts where order_id = p_order;
    v_base := o.subtotal - v_existing_pretax;
    v_d := case r.kind when 'PERCENT' then v_base * r.value / 100 else least(r.value, v_base) end;
    v_d := least(greatest(v_d, 0), v_base);
    if v_d > 0 then
      insert into discounts (restaurant_id, branch_id, order_id, rule_id, name, amount, percentage, applied_by, source)
        values (o.restaurant_id, o.branch_id, p_order, p_rule, r.name, round(v_d * v_k, 2), case when r.kind = 'PERCENT' then r.value end, p_staff, p_source);
      v_total_added := round(v_d * v_k, 2);
    end if;
  else
    for l in
      select oi.id, oi.quantity, oi.unit_price + coalesce((select sum(price_delta) from order_item_modifiers m where m.order_item_id = oi.id), 0) as unit_gross, oi.unit_price
      from order_items oi join menu_items mi on mi.id = oi.menu_item_id
      where oi.order_id = p_order and ((r.scope = 'PRODUCT' and oi.menu_item_id = r.target_menu_item_id) or (r.scope = 'CATEGORY' and mi.category_id = r.target_category_id))
    loop
      v_d := case r.kind
        when 'PERCENT' then l.unit_gross * l.quantity * r.value / 100
        when 'FIXED' then least(r.value * l.quantity, l.unit_gross * l.quantity)
        else (l.quantity / (r.buy_qty + r.get_qty)) * r.get_qty * l.unit_gross  -- tam bölüm: her (al+bedava) grubunda get_qty bedava
      end;
      v_d := round(greatest(v_d, 0), 4);
      if v_d <= 0 then continue; end if;
      -- Aynı kaleme tek kalem-indirimi: daha büyük olan kalır.
      select id, amount / v_k into v_old_id, v_old from discounts where order_item_id = l.id limit 1;
      if v_old_id is not null then
        if v_old >= v_d then continue; end if;
        delete from discounts where id = v_old_id;
      end if;
      insert into discounts (restaurant_id, branch_id, order_id, order_item_id, rule_id, name, amount, percentage, applied_by, source)
        values (o.restaurant_id, o.branch_id, p_order, l.id, p_rule, r.name, round(v_d * v_k, 2), case when r.kind = 'PERCENT' then r.value end, p_staff, p_source);
      v_total_added := v_total_added + round(v_d * v_k, 2);
    end loop;
  end if;
  if v_total_added > 0 and r.max_uses is not null then update discount_rules set uses_count = uses_count + 1 where id = p_rule; end if;
  return v_total_added;
end;
$$;
revoke all on function _apply_rule_to_order(uuid, uuid, text, uuid) from public, anon, authenticated;

-- Sipariş oluşurken otomatik kurallar (happy hour, ürün/kategori, sipariş indirimi): kalem başına EN İYİ kural.
create or replace function _apply_auto_discounts(p_order uuid)
returns void language plpgsql security definer set search_path = public as $$
declare o orders%rowtype; v_tz text; r discount_rules%rowtype; l record; v_best uuid; v_best_d numeric; v_d numeric; v_k numeric;
begin
  select * into o from orders where id = p_order;
  select timezone into v_tz from restaurants where id = o.restaurant_id;
  if o.subtotal <= 0 then return; end if;
  v_k := o.total / o.subtotal;
  -- 1) kalem kapsamlı kurallar
  for l in select oi.id, oi.menu_item_id, oi.quantity, oi.unit_price + coalesce((select sum(price_delta) from order_item_modifiers m where m.order_item_id = oi.id), 0) as ug, mi.category_id
           from order_items oi join menu_items mi on mi.id = oi.menu_item_id where oi.order_id = p_order loop
    v_best := null; v_best_d := 0;
    for r in select * from discount_rules where restaurant_id = o.restaurant_id and auto_apply and scope in ('PRODUCT', 'CATEGORY')
             and ((scope = 'PRODUCT' and target_menu_item_id = l.menu_item_id) or (scope = 'CATEGORY' and target_category_id = l.category_id))
             and (customer_id is null or customer_id = o.customer_id) and min_order_amount <= o.subtotal loop
      if not _rule_active_now(r, o.branch_id, now(), v_tz) then continue; end if;
      v_d := case r.kind when 'PERCENT' then l.ug * l.quantity * r.value / 100 when 'FIXED' then least(r.value * l.quantity, l.ug * l.quantity)
                         else (l.quantity / (r.buy_qty + r.get_qty)) * r.get_qty * l.ug end;
      if v_d > v_best_d then v_best_d := v_d; v_best := r.id; end if;
    end loop;
    if v_best is not null then
      select * into r from discount_rules where id = v_best;
      insert into discounts (restaurant_id, branch_id, order_id, order_item_id, rule_id, name, amount, percentage, source)
        values (o.restaurant_id, o.branch_id, p_order, l.id, r.id, r.name, round(v_best_d * v_k, 2), case when r.kind = 'PERCENT' then r.value end, 'AUTO');
      if r.max_uses is not null then update discount_rules set uses_count = uses_count + 1 where id = r.id; end if;
    end if;
  end loop;
  -- 2) sipariş kapsamlı: tek en iyi kural (kalem indirimlerinden sonraki tabana uygulanır)
  v_best := null; v_best_d := 0;
  for r in select * from discount_rules where restaurant_id = o.restaurant_id and auto_apply and scope = 'ORDER' and (customer_id is null or customer_id = o.customer_id) and min_order_amount <= o.subtotal loop
    if not _rule_active_now(r, o.branch_id, now(), v_tz) then continue; end if;
    v_d := (o.subtotal - coalesce((select sum(amount) from discounts where order_id = p_order), 0) / v_k);
    v_d := case r.kind when 'PERCENT' then v_d * r.value / 100 else least(r.value, v_d) end;
    if v_d > v_best_d then v_best_d := v_d; v_best := r.id; end if;
  end loop;
  if v_best is not null then perform _apply_rule_to_order(p_order, v_best, 'AUTO', null); end if;
  perform _recompute_order_discount(p_order);
end;
$$;
revoke all on function _apply_auto_discounts(uuid) from public, anon, authenticated;

-- ---- Yetki: siparişe indirim uygulayabilen personel (şube kısıtı dahil)
create or replace function _disc_staff(p_order uuid, p_require_permission boolean)
returns uuid language plpgsql stable security definer set search_path = public as $$
declare o orders%rowtype; v staff%rowtype;
begin
  select * into o from orders where id = p_order;
  if not found then raise exception 'ORDER_NOT_FOUND_OR_FORBIDDEN'; end if;
  select * into v from staff where user_id = auth.uid() and restaurant_id = o.restaurant_id and is_active;
  if not found or v.role not in ('OWNER', 'ADMIN', 'MANAGER', 'CASHIER', 'WAITER') or (v.branch_id is not null and v.branch_id <> o.branch_id) then
    raise exception 'ORDER_NOT_FOUND_OR_FORBIDDEN';
  end if;
  if p_require_permission and not auth_can(o.restaurant_id, 'can_apply_discount') then raise exception 'PERMISSION_DENIED: can_apply_discount'; end if;
  if o.status in ('DRAFT', 'CANCELLED', 'VOIDED', 'REFUNDED', 'CLOSED', 'PAID') then raise exception 'ORDER_NOT_DISCOUNTABLE: %', o.status; end if;
  return v.id;
end;
$$;

create or replace function _assert_discount_within_balance(p_order uuid)
returns void language plpgsql security definer set search_path = public as $$
declare o orders%rowtype; v_sum numeric;
begin
  select * into o from orders where id = p_order;
  select coalesce(sum(amount), 0) into v_sum from discounts where order_id = p_order;
  if v_sum > o.total - o.paid_total + 0.005 then raise exception 'DISCOUNT_EXCEEDS_BALANCE'; end if;
end;
$$;
revoke all on function _assert_discount_within_balance(uuid), _disc_staff(uuid, boolean) from public, anon, authenticated;

-- Kasiyer ekranındaki "indirim tutarı" alanı: tek MANUEL indirim satırı (0 = kaldır). can_apply_discount gerekir.
create or replace function set_manual_discount(p_order uuid, p_amount numeric, p_reason text default null)
returns numeric language plpgsql security definer set search_path = public as $$
declare v_staff uuid; o orders%rowtype;
begin
  if p_amount is null or p_amount < 0 then raise exception 'INVALID_DISCOUNT_AMOUNT'; end if;
  perform 1 from orders where id = p_order for update;
  v_staff := _disc_staff(p_order, true);
  select * into o from orders where id = p_order;
  delete from discounts where order_id = p_order and source = 'MANUAL';
  if p_amount > 0 then
    insert into discounts (restaurant_id, branch_id, order_id, name, amount, applied_by, source, reason)
      values (o.restaurant_id, o.branch_id, p_order, 'Manual', round(p_amount, 2), v_staff, 'MANUAL', nullif(left(p_reason, 200), ''));
    perform _assert_discount_within_balance(p_order);
  end if;
  perform _recompute_order_discount(p_order);
  return (select discount_total from orders where id = p_order);
end;
$$;
grant execute on function set_manual_discount(uuid, numeric, text) to authenticated;

create or replace function apply_coupon(p_order uuid, p_code text)
returns numeric language plpgsql security definer set search_path = public as $$
declare v_staff uuid; o orders%rowtype; r discount_rules%rowtype; v_tz text; v_added numeric;
begin
  perform 1 from orders where id = p_order for update;
  v_staff := _disc_staff(p_order, false);
  select * into o from orders where id = p_order;
  select * into r from discount_rules where restaurant_id = o.restaurant_id and lower(coupon_code) = lower(trim(p_code)) for update;
  if not found then raise exception 'COUPON_INVALID'; end if;
  select timezone into v_tz from restaurants where id = o.restaurant_id;
  if not _rule_active_now(r, o.branch_id, now(), v_tz) or (r.customer_id is not null and r.customer_id is distinct from o.customer_id) then raise exception 'COUPON_INVALID'; end if;
  if exists (select 1 from discounts where order_id = p_order and source = 'COUPON') then raise exception 'COUPON_ALREADY_APPLIED'; end if;
  v_added := _apply_rule_to_order(p_order, r.id, 'COUPON', v_staff);
  if v_added <= 0 then raise exception 'COUPON_NOT_APPLICABLE'; end if;
  perform _assert_discount_within_balance(p_order);
  perform _recompute_order_discount(p_order);
  return v_added;
end;
$$;
grant execute on function apply_coupon(uuid, text) to authenticated;

-- Yöneticinin tanımladığı, otomatik olmayan / kuponsuz teklifler (müşteriye özel dahil): önceden onaylı → ekstra izin gerekmez.
create or replace function list_applicable_discounts(p_order uuid)
returns table (rule_id uuid, name text, kind discount_kind, scope discount_scope, value numeric)
language plpgsql stable security definer set search_path = public as $$
declare o orders%rowtype; v_tz text; r discount_rules%rowtype;
begin
  perform _disc_staff(p_order, false);
  select * into o from orders where id = p_order;
  select timezone into v_tz from restaurants where id = o.restaurant_id;
  for r in select * from discount_rules where restaurant_id = o.restaurant_id and not auto_apply and coupon_code is null
           and (customer_id is null or customer_id = o.customer_id) and min_order_amount <= o.subtotal loop
    if _rule_active_now(r, o.branch_id, now(), v_tz) and not exists (select 1 from discounts d where d.order_id = p_order and d.rule_id = r.id) then
      rule_id := r.id; name := r.name; kind := r.kind; scope := r.scope; value := r.value; return next;
    end if;
  end loop;
end;
$$;
grant execute on function list_applicable_discounts(uuid) to authenticated;

create or replace function apply_discount_rule(p_order uuid, p_rule uuid)
returns numeric language plpgsql security definer set search_path = public as $$
declare v_staff uuid; o orders%rowtype; r discount_rules%rowtype; v_tz text; v_added numeric;
begin
  perform 1 from orders where id = p_order for update;
  v_staff := _disc_staff(p_order, false);
  select * into o from orders where id = p_order;
  select * into r from discount_rules where id = p_rule and restaurant_id = o.restaurant_id for update;
  if not found or r.auto_apply or r.coupon_code is not null then raise exception 'DISCOUNT_NOT_APPLICABLE'; end if;
  select timezone into v_tz from restaurants where id = o.restaurant_id;
  if not _rule_active_now(r, o.branch_id, now(), v_tz) or (r.customer_id is not null and r.customer_id is distinct from o.customer_id) then raise exception 'DISCOUNT_NOT_APPLICABLE'; end if;
  v_added := _apply_rule_to_order(p_order, r.id, 'OFFER', v_staff);
  if v_added <= 0 then raise exception 'DISCOUNT_NOT_APPLICABLE'; end if;
  perform _assert_discount_within_balance(p_order);
  perform _recompute_order_discount(p_order);
  return v_added;
end;
$$;
grant execute on function apply_discount_rule(uuid, uuid) to authenticated;

create or replace function remove_discount(p_discount uuid)
returns void language plpgsql security definer set search_path = public as $$
declare d discounts%rowtype;
begin
  select * into d from discounts where id = p_discount;
  if not found then raise exception 'DISCOUNT_NOT_FOUND'; end if;
  perform 1 from orders where id = d.order_id for update;
  perform _disc_staff(d.order_id, true);
  delete from discounts where id = p_discount;
  perform _recompute_order_discount(d.order_id);
end;
$$;
grant execute on function remove_discount(uuid) to authenticated;

-- ============================================================================
-- 4) _place_order: otomatik indirim kancası (0039'un aynısı + _apply_auto_discounts çağrısı)
-- ============================================================================
create or replace function _place_order(
  p_restaurant_id uuid, p_branch_id uuid, p_table_id uuid, p_session_id uuid,
  p_source order_source, p_created_by uuid, p_items jsonb, p_notes text,
  p_order_type order_type, p_customer jsonb, p_fire_all boolean, p_client_request_id uuid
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
      subtotal, tax_total, total, notes, access_token, order_type, customer_name, customer_phone,
      pickup_at, delivery_address, delivery_notes, client_request_id)
  values (p_restaurant_id, p_branch_id, p_table_id, p_session_id, p_source, p_created_by, 'PENDING',
      0, 0, 0, nullif(p_notes, ''), v_token, p_order_type, nullif(v_customer->>'name',''), nullif(v_customer->>'phone',''),
      nullif(v_customer->>'pickup_at','')::timestamptz, nullif(v_customer->>'address',''), nullif(v_customer->>'delivery_notes',''), p_client_request_id)
  returning id, order_number into v_order_id, v_number;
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

  -- Mutfağa gönder: hepsi ya da sadece en erken kurs (diğerleri fire_order_course ile)
  if p_fire_all then
    perform _fire_courses(v_order_id, (select array_agg(distinct course) from order_items where order_id = v_order_id));
  else
    select min(course) into v_min_course from order_items where order_id = v_order_id;
    perform _fire_courses(v_order_id, array[v_min_course]);
  end if;
  perform set_config('servio.reason', 'auto: mutfağa gönderildi', true);
  update orders set status = 'SENT_TO_KITCHEN' where id = v_order_id;
  perform set_config('servio.reason', '', true);

  if p_order_type = 'DINE_IN' and p_table_id is not null then
    update tables set status = 'OCCUPIED' where id = p_table_id and status in ('AVAILABLE', 'CLEANING');
  end if;

  return jsonb_build_object('id', v_order_id, 'order_number', v_number, 'access_token', v_token, 'total', v_total);
end;
$$;
revoke all on function _place_order(uuid,uuid,uuid,uuid,order_source,uuid,jsonb,text,order_type,jsonb,boolean,uuid) from public, anon, authenticated;
