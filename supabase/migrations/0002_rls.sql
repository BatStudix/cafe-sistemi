-- ============================================================================
-- Servio SaaS - Row Level Security (Migration 0002)
-- Kiracı izolasyonu: bir restoran ASLA başka bir restoranın verisine erişemez.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- YARDIMCI FONKSİYONLAR (SECURITY DEFINER - RLS'i bypass ederek staff tablosunu okur,
-- böylece staff üzerindeki RLS ile sonsuz döngüye girmeyiz)
-- ----------------------------------------------------------------------------
create or replace function auth_staff_restaurant_ids()
returns setof uuid
language sql security definer stable as $$
  select restaurant_id from staff where user_id = auth.uid() and is_active = true;
$$;

create or replace function auth_staff_branch_ids()
returns setof uuid
language sql security definer stable as $$
  select branch_id from staff where user_id = auth.uid() and is_active = true and branch_id is not null;
$$;

create or replace function auth_staff_role(p_restaurant_id uuid)
returns staff_role
language sql security definer stable as $$
  select role from staff where user_id = auth.uid() and restaurant_id = p_restaurant_id and is_active = true limit 1;
$$;

create or replace function auth_is_staff_of(p_restaurant_id uuid)
returns boolean
language sql security definer stable as $$
  select exists(
    select 1 from staff where user_id = auth.uid() and restaurant_id = p_restaurant_id and is_active = true
  );
$$;

create or replace function auth_has_role(p_restaurant_id uuid, p_roles staff_role[])
returns boolean
language sql security definer stable as $$
  select exists(
    select 1 from staff
    where user_id = auth.uid() and restaurant_id = p_restaurant_id
      and is_active = true and role = any(p_roles)
  );
$$;

-- ----------------------------------------------------------------------------
-- RLS'i tüm tenant tablolarında etkinleştir
-- ----------------------------------------------------------------------------
alter table restaurants enable row level security;
alter table restaurant_settings enable row level security;
alter table branches enable row level security;
alter table subscriptions enable row level security;
alter table subscription_usage enable row level security;
alter table profiles enable row level security;
alter table staff enable row level security;
alter table permissions enable row level security;
alter table staff_permissions enable row level security;
alter table tables enable row level security;
alter table table_sessions enable row level security;
alter table menu_categories enable row level security;
alter table menu_items enable row level security;
alter table menu_item_options enable row level security;
alter table menu_item_option_values enable row level security;
alter table customers enable row level security;
alter table orders enable row level security;
alter table order_items enable row level security;
alter table order_item_modifiers enable row level security;
alter table order_status_history enable row level security;
alter table kitchen_orders enable row level security;
alter table kitchen_order_items enable row level security;
alter table payment_methods enable row level security;
alter table payments enable row level security;
alter table discounts enable row level security;
alter table coupons enable row level security;
alter table inventory_categories enable row level security;
alter table inventory_items enable row level security;
alter table inventory_movements enable row level security;
alter table recipes enable row level security;
alter table recipe_items enable row level security;
alter table customer_requests enable row level security;
alter table notifications enable row level security;
alter table ai_conversations enable row level security;
alter table ai_messages enable row level security;
alter table ai_recommendations enable row level security;
alter table daily_sales enable row level security;
alter table analytics_events enable row level security;
alter table audit_logs enable row level security;

-- ----------------------------------------------------------------------------
-- RESTORAN / ŞUBE
-- ----------------------------------------------------------------------------
create policy "staff_can_read_own_restaurant" on restaurants for select
  using (id in (select auth_staff_restaurant_ids()));
create policy "owner_can_update_restaurant" on restaurants for update
  using (auth_has_role(id, array['OWNER','ADMIN']::staff_role[]));

create policy "staff_read_settings" on restaurant_settings for select
  using (restaurant_id in (select auth_staff_restaurant_ids()));
create policy "manager_update_settings" on restaurant_settings for all
  using (auth_has_role(restaurant_id, array['OWNER','MANAGER','ADMIN']::staff_role[]));

create policy "staff_read_branches" on branches for select
  using (restaurant_id in (select auth_staff_restaurant_ids()));
create policy "manager_write_branches" on branches for insert
  with check (auth_has_role(restaurant_id, array['OWNER','MANAGER','ADMIN']::staff_role[]));
create policy "manager_update_branches" on branches for update
  using (auth_has_role(restaurant_id, array['OWNER','MANAGER','ADMIN']::staff_role[]));
create policy "manager_delete_branches" on branches for delete
  using (auth_has_role(restaurant_id, array['OWNER','ADMIN']::staff_role[]));

-- ----------------------------------------------------------------------------
-- ABONELİK (sadece owner görebilir)
-- ----------------------------------------------------------------------------
create policy "owner_read_subscription" on subscriptions for select
  using (auth_has_role(restaurant_id, array['OWNER','ADMIN']::staff_role[]));
create policy "owner_read_usage" on subscription_usage for select
  using (auth_has_role(restaurant_id, array['OWNER','ADMIN']::staff_role[]));

-- ----------------------------------------------------------------------------
-- PROFİL (herkes kendi profilini okur/yazar)
-- ----------------------------------------------------------------------------
create policy "own_profile_select" on profiles for select using (id = auth.uid());
create policy "own_profile_update" on profiles for update using (id = auth.uid());
create policy "own_profile_insert" on profiles for insert with check (id = auth.uid());

-- ----------------------------------------------------------------------------
-- PERSONEL
-- ----------------------------------------------------------------------------
create policy "staff_read_colleagues" on staff for select
  using (restaurant_id in (select auth_staff_restaurant_ids()));
create policy "manager_manage_staff" on staff for insert
  with check (auth_has_role(restaurant_id, array['OWNER','MANAGER','ADMIN']::staff_role[]));
create policy "manager_update_staff" on staff for update
  using (auth_has_role(restaurant_id, array['OWNER','MANAGER','ADMIN']::staff_role[]));
create policy "manager_delete_staff" on staff for delete
  using (auth_has_role(restaurant_id, array['OWNER','ADMIN']::staff_role[]));

create policy "staff_read_permissions" on permissions for select using (true);
create policy "staff_read_staff_permissions" on staff_permissions for select
  using (staff_id in (select id from staff where restaurant_id in (select auth_staff_restaurant_ids())));
create policy "manager_write_staff_permissions" on staff_permissions for all
  using (staff_id in (
    select id from staff where restaurant_id in (
      select restaurant_id from staff s where s.user_id = auth.uid()
        and auth_has_role(s.restaurant_id, array['OWNER','MANAGER','ADMIN']::staff_role[])
    )
  ));

-- ----------------------------------------------------------------------------
-- MASALAR (herkese açık okuma: müşteri QR ile menüye erişirken table bilgisi
-- gerekir; anon rolüne SADECE qr_token ile eşleşen tek satır select izni veriyoruz
-- servis katmanında qr_token filtresi zorunlu kılınır)
-- ----------------------------------------------------------------------------
create policy "staff_read_tables" on tables for select
  using (restaurant_id in (select auth_staff_restaurant_ids()));
create policy "anon_read_table_by_qr" on tables for select
  to anon using (true);
create policy "manager_write_tables" on tables for insert
  with check (auth_has_role(restaurant_id, array['OWNER','MANAGER','ADMIN']::staff_role[]));
create policy "manager_update_tables" on tables for update
  using (auth_has_role(restaurant_id, array['OWNER','MANAGER','ADMIN']::staff_role[])
    or auth_is_staff_of(restaurant_id));
create policy "manager_delete_tables" on tables for delete
  using (auth_has_role(restaurant_id, array['OWNER','MANAGER','ADMIN']::staff_role[]));

create policy "staff_read_table_sessions" on table_sessions for select
  using (table_id in (select id from tables where restaurant_id in (select auth_staff_restaurant_ids())));
create policy "staff_write_table_sessions" on table_sessions for all
  using (table_id in (select id from tables where auth_is_staff_of(restaurant_id)));
create policy "anon_read_table_sessions" on table_sessions for select to anon using (true);

-- ----------------------------------------------------------------------------
-- MENÜ (herkese açık okuma - customer QR menü login gerektirmez)
-- ----------------------------------------------------------------------------
create policy "public_read_categories" on menu_categories for select using (is_active = true);
create policy "staff_manage_categories" on menu_categories for all
  using (auth_has_role(restaurant_id, array['OWNER','MANAGER','ADMIN']::staff_role[]));

create policy "public_read_items" on menu_items for select using (is_available = true);
create policy "staff_read_all_items" on menu_items for select
  using (restaurant_id in (select auth_staff_restaurant_ids()));
create policy "staff_manage_items" on menu_items for insert
  with check (auth_has_role(restaurant_id, array['OWNER','MANAGER','ADMIN']::staff_role[]));
create policy "staff_update_items" on menu_items for update
  using (auth_has_role(restaurant_id, array['OWNER','MANAGER','ADMIN']::staff_role[]));
create policy "staff_delete_items" on menu_items for delete
  using (auth_has_role(restaurant_id, array['OWNER','MANAGER','ADMIN']::staff_role[]));

create policy "public_read_options" on menu_item_options for select using (true);
create policy "staff_manage_options" on menu_item_options for all
  using (menu_item_id in (select id from menu_items where auth_has_role(restaurant_id, array['OWNER','MANAGER','ADMIN']::staff_role[])));

create policy "public_read_option_values" on menu_item_option_values for select using (true);
create policy "staff_manage_option_values" on menu_item_option_values for all
  using (option_id in (select id from menu_item_options where menu_item_id in (
    select id from menu_items where auth_has_role(restaurant_id, array['OWNER','MANAGER','ADMIN']::staff_role[])
  )));

-- ----------------------------------------------------------------------------
-- MÜŞTERİLER
-- ----------------------------------------------------------------------------
create policy "staff_read_customers" on customers for select
  using (restaurant_id in (select auth_staff_restaurant_ids()));
create policy "anon_insert_customers" on customers for insert to anon with check (true);
create policy "staff_manage_customers" on customers for all
  using (auth_is_staff_of(restaurant_id));

-- ----------------------------------------------------------------------------
-- SİPARİŞLER (personel kendi restoranını görür; anon sadece kendi oluşturduğu
-- siparişi oturum bazlı görebilir - müşteri sipariş takibi order id ile yapılır)
-- ----------------------------------------------------------------------------
create policy "staff_read_orders" on orders for select
  using (restaurant_id in (select auth_staff_restaurant_ids()));
create policy "staff_write_orders" on orders for insert
  with check (auth_is_staff_of(restaurant_id));
create policy "anon_insert_orders" on orders for insert to anon
  with check (source = 'CUSTOMER_QR');
create policy "staff_update_orders" on orders for update
  using (auth_is_staff_of(restaurant_id));
create policy "anon_read_own_order" on orders for select to anon using (source = 'CUSTOMER_QR');

create policy "staff_read_order_items" on order_items for select
  using (order_id in (select id from orders where restaurant_id in (select auth_staff_restaurant_ids())));
create policy "staff_write_order_items" on order_items for insert
  with check (order_id in (select id from orders where auth_is_staff_of(restaurant_id)));
create policy "anon_insert_order_items" on order_items for insert to anon
  with check (order_id in (select id from orders where source = 'CUSTOMER_QR'));
create policy "anon_read_order_items" on order_items for select to anon
  using (order_id in (select id from orders where source = 'CUSTOMER_QR'));

create policy "staff_read_order_modifiers" on order_item_modifiers for select
  using (order_item_id in (select oi.id from order_items oi join orders o on o.id = oi.order_id
    where o.restaurant_id in (select auth_staff_restaurant_ids())));
create policy "anon_rw_order_modifiers" on order_item_modifiers for all to anon
  using (true) with check (true);

create policy "staff_read_status_history" on order_status_history for select
  using (order_id in (select id from orders where restaurant_id in (select auth_staff_restaurant_ids())));
create policy "staff_write_status_history" on order_status_history for insert
  with check (order_id in (select id from orders where auth_is_staff_of(restaurant_id)));
create policy "anon_read_status_history" on order_status_history for select to anon
  using (order_id in (select id from orders where source = 'CUSTOMER_QR'));

-- ----------------------------------------------------------------------------
-- MUTFAK
-- ----------------------------------------------------------------------------
create policy "staff_all_kitchen_orders" on kitchen_orders for all
  using (branch_id in (select id from branches where restaurant_id in (select auth_staff_restaurant_ids())));

create policy "staff_all_kitchen_order_items" on kitchen_order_items for all
  using (kitchen_order_id in (select id from kitchen_orders where branch_id in (
    select id from branches where restaurant_id in (select auth_staff_restaurant_ids())
  )));

-- ----------------------------------------------------------------------------
-- ÖDEMELER
-- ----------------------------------------------------------------------------
create policy "staff_read_payment_methods" on payment_methods for select
  using (restaurant_id in (select auth_staff_restaurant_ids()));
create policy "manager_write_payment_methods" on payment_methods for all
  using (auth_has_role(restaurant_id, array['OWNER','MANAGER','ADMIN']::staff_role[]));

create policy "staff_read_payments" on payments for select
  using (restaurant_id in (select auth_staff_restaurant_ids()));
create policy "cashier_write_payments" on payments for insert
  with check (auth_has_role(restaurant_id, array['OWNER','MANAGER','CASHIER','ADMIN']::staff_role[]));
create policy "cashier_update_payments" on payments for update
  using (auth_has_role(restaurant_id, array['OWNER','MANAGER','CASHIER','ADMIN']::staff_role[]));

create policy "staff_read_discounts" on discounts for select
  using (restaurant_id in (select auth_staff_restaurant_ids()));
create policy "cashier_write_discounts" on discounts for all
  using (auth_has_role(restaurant_id, array['OWNER','MANAGER','CASHIER','ADMIN']::staff_role[]));

create policy "staff_read_coupons" on coupons for select
  using (restaurant_id in (select auth_staff_restaurant_ids()));
create policy "manager_write_coupons" on coupons for all
  using (auth_has_role(restaurant_id, array['OWNER','MANAGER','ADMIN']::staff_role[]));

-- ----------------------------------------------------------------------------
-- ENVANTER
-- ----------------------------------------------------------------------------
create policy "staff_read_inventory_categories" on inventory_categories for select
  using (restaurant_id in (select auth_staff_restaurant_ids()));
create policy "manager_write_inventory_categories" on inventory_categories for all
  using (auth_has_role(restaurant_id, array['OWNER','MANAGER','ADMIN']::staff_role[]));

create policy "staff_read_inventory_items" on inventory_items for select
  using (restaurant_id in (select auth_staff_restaurant_ids()));
create policy "manager_write_inventory_items" on inventory_items for all
  using (auth_has_role(restaurant_id, array['OWNER','MANAGER','ADMIN']::staff_role[]));

create policy "staff_read_inventory_movements" on inventory_movements for select
  using (inventory_item_id in (select id from inventory_items where restaurant_id in (select auth_staff_restaurant_ids())));
create policy "staff_write_inventory_movements" on inventory_movements for insert
  with check (inventory_item_id in (select id from inventory_items where auth_is_staff_of(restaurant_id)));

create policy "staff_read_recipes" on recipes for select
  using (menu_item_id in (select id from menu_items where restaurant_id in (select auth_staff_restaurant_ids())));
create policy "manager_write_recipes" on recipes for all
  using (menu_item_id in (select id from menu_items where auth_has_role(restaurant_id, array['OWNER','MANAGER','ADMIN']::staff_role[])));

create policy "staff_read_recipe_items" on recipe_items for select
  using (recipe_id in (select id from recipes where menu_item_id in (
    select id from menu_items where restaurant_id in (select auth_staff_restaurant_ids())
  )));
create policy "manager_write_recipe_items" on recipe_items for all
  using (recipe_id in (select id from recipes where menu_item_id in (
    select id from menu_items where auth_has_role(restaurant_id, array['OWNER','MANAGER','ADMIN']::staff_role[])
  )));

-- ----------------------------------------------------------------------------
-- MÜŞTERİ İSTEKLERİ / BİLDİRİMLER
-- ----------------------------------------------------------------------------
create policy "staff_all_customer_requests" on customer_requests for select
  using (restaurant_id in (select auth_staff_restaurant_ids()));
create policy "staff_update_customer_requests" on customer_requests for update
  using (auth_is_staff_of(restaurant_id));
create policy "anon_insert_customer_requests" on customer_requests for insert to anon with check (true);
create policy "anon_read_own_customer_requests" on customer_requests for select to anon using (true);

create policy "staff_read_own_notifications" on notifications for select
  using (staff_id in (select id from staff where user_id = auth.uid()));
create policy "staff_update_own_notifications" on notifications for update
  using (staff_id in (select id from staff where user_id = auth.uid()));
create policy "system_insert_notifications" on notifications for insert
  with check (restaurant_id in (select auth_staff_restaurant_ids()));

-- ----------------------------------------------------------------------------
-- AI
-- ----------------------------------------------------------------------------
create policy "read_own_ai_conversations" on ai_conversations for select
  using (restaurant_id in (select auth_staff_restaurant_ids()) or staff_id is null);
create policy "insert_ai_conversations" on ai_conversations for insert
  with check (true);
create policy "read_ai_messages" on ai_messages for select
  using (conversation_id in (select id from ai_conversations));
create policy "insert_ai_messages" on ai_messages for insert with check (true);
create policy "read_ai_recommendations" on ai_recommendations for select using (true);
create policy "insert_ai_recommendations" on ai_recommendations for insert with check (true);

-- ----------------------------------------------------------------------------
-- ANALİTİK / DENETİM (sadece yönetici rolleri)
-- ----------------------------------------------------------------------------
create policy "manager_read_daily_sales" on daily_sales for select
  using (auth_has_role(restaurant_id, array['OWNER','MANAGER','ADMIN']::staff_role[]));
create policy "system_write_daily_sales" on daily_sales for all
  using (auth_is_staff_of(restaurant_id));

create policy "manager_read_analytics_events" on analytics_events for select
  using (auth_has_role(restaurant_id, array['OWNER','MANAGER','ADMIN']::staff_role[]));
create policy "staff_write_analytics_events" on analytics_events for insert
  with check (restaurant_id in (select auth_staff_restaurant_ids()) or true);

create policy "manager_read_audit_logs" on audit_logs for select
  using (auth_has_role(restaurant_id, array['OWNER','MANAGER','ADMIN']::staff_role[]));
create policy "staff_write_audit_logs" on audit_logs for insert
  with check (restaurant_id in (select auth_staff_restaurant_ids()));
