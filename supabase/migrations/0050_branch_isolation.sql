-- FAZ 7 — Şube izolasyonu (denetimde bulundu): mevcut politikalar restoran düzeyindeydi; bir şubeye bağlı personel (garson/kasiyer/mutfak)
-- AYNI restoranın DİĞER şubelerinin sipariş/masa/ödeme/rezervasyon verisini okuyup yazabiliyordu.
-- Çözüm: RESTRICTIVE politikalar (mevcut izin verici politikalarla AND'lenir) → hiçbir mevcut politikayı yeniden yazmadan şubeyi kısıtlar.
--  * Şubesiz personel (sahip/yönetici, staff.branch_id IS NULL) tüm şubeleri görür.
--  * Şubeye bağlı personel yalnızca kendi şubesini görür; branch_id NULL satırlar ("ortak"/restoran geneli) yalnızca envanter/menü gibi
--    ortak tablolarda herkese açıktır, diğerlerinde yalnızca şubesiz personele.
-- SECURITY DEFINER fonksiyonlar (sipariş oluşturma, raporlar…) kendi şube kontrollerini zaten yapar ve RLS'i atlar; etkilenmezler.
create or replace function auth_can_branch(p_restaurant uuid, p_branch uuid, p_shared boolean default false)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from staff s
    where s.user_id = auth.uid() and s.restaurant_id = p_restaurant and s.is_active
      and (s.role = 'OWNER' or s.branch_id is null or s.branch_id = p_branch or (p_shared and p_branch is null))   -- işletme sahibi (onboarding'de ilk şubeye bağlanır) tüm restoranı görür
  );
$$;
grant execute on function auth_can_branch(uuid, uuid, boolean) to authenticated;

do $$
declare r record;
begin
  for r in select * from (values
    -- tablo, kısıt ifadesi (satırın kendi kolonlarıyla), paylaşımlı mı
    ('orders',              'auth_can_branch(restaurant_id, branch_id)'),
    ('tables',              'auth_can_branch(restaurant_id, branch_id)'),
    ('customer_requests',   'auth_can_branch(restaurant_id, branch_id)'),
    ('payments',            'auth_can_branch(restaurant_id, branch_id)'),
    ('reservations',        'auth_can_branch(restaurant_id, branch_id)'),
    ('deliveries',          'auth_can_branch(restaurant_id, branch_id)'),
    ('order_contacts',      'auth_can_branch(restaurant_id, branch_id)'),
    ('bill_splits',         'auth_can_branch(restaurant_id, branch_id)'),
    ('kitchen_stations',    'auth_can_branch(restaurant_id, branch_id)'),
    ('salons',              'auth_can_branch(restaurant_id, branch_id)'),
    ('print_jobs',          'auth_can_branch(restaurant_id, branch_id)'),
    ('printers',            'auth_can_branch(restaurant_id, branch_id)'),
    ('discounts',           'auth_can_branch(restaurant_id, branch_id, true)'),
    ('expenses',            'auth_can_branch(restaurant_id, branch_id)'),
    ('inventory_items',     'auth_can_branch(restaurant_id, branch_id, true)'),
    ('inventory_movements', 'auth_can_branch(restaurant_id, branch_id, true)'),
    ('purchase_orders',     'auth_can_branch(restaurant_id, branch_id, true)'),
    ('menu_items',          'auth_can_branch(restaurant_id, branch_id, true)'),
    ('menu_categories',     'auth_can_branch(restaurant_id, branch_id, true)'),
    -- alt tablolar: ana kaydın şubesi üzerinden
    ('order_items',          'exists (select 1 from orders o where o.id = order_items.order_id and auth_can_branch(o.restaurant_id, o.branch_id))'),
    ('order_item_modifiers', 'exists (select 1 from order_items i join orders o on o.id = i.order_id where i.id = order_item_modifiers.order_item_id and auth_can_branch(o.restaurant_id, o.branch_id))'),
    ('order_status_history', 'exists (select 1 from orders o where o.id = order_status_history.order_id and auth_can_branch(o.restaurant_id, o.branch_id))'),
    ('kitchen_orders',       'exists (select 1 from branches b where b.id = kitchen_orders.branch_id and auth_can_branch(b.restaurant_id, b.id))'),
    ('kitchen_order_items',  'exists (select 1 from kitchen_orders k join branches b on b.id = k.branch_id where k.id = kitchen_order_items.kitchen_order_id and auth_can_branch(b.restaurant_id, b.id))'),
    ('table_sessions',       'exists (select 1 from tables t where t.id = table_sessions.table_id and auth_can_branch(t.restaurant_id, t.branch_id))'),
    ('order_payment_allocations', 'exists (select 1 from bill_splits s where s.id = order_payment_allocations.bill_split_id and auth_can_branch(s.restaurant_id, s.branch_id))')
  ) as x(tbl, expr) loop
    execute format('drop policy if exists "branch_isolation" on %I', r.tbl);
    -- ANON'a dokunmaz (herkese açık menü/QR akışları RPC ve mevcut anon politikalarıyla); sadece giriş yapmış personele uygulanır.
    execute format('create policy "branch_isolation" on %I as restrictive for all to authenticated using (%s) with check (%s)', r.tbl, r.expr, r.expr);
  end loop;
end $$;
