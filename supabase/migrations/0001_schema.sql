-- ============================================================================
-- Servio SaaS - Ana Şema (Migration 0001)
-- Çok kiracılı (multi-tenant) restoran yönetim sistemi
-- ============================================================================

create extension if not exists "uuid-ossp";
create extension if not exists "pgcrypto";

-- ----------------------------------------------------------------------------
-- ENUM TİPLERİ
-- ----------------------------------------------------------------------------
create type staff_role as enum ('OWNER', 'MANAGER', 'WAITER', 'CASHIER', 'KITCHEN', 'ADMIN');
create type table_status as enum ('AVAILABLE', 'OCCUPIED', 'WAITING_FOR_WAITER', 'WAITING_FOR_PAYMENT', 'CLEANING');
create type order_status as enum ('PENDING', 'CONFIRMED', 'PREPARING', 'READY', 'SERVED', 'CANCELLED');
create type order_source as enum ('CUSTOMER_QR', 'WAITER', 'CASHIER');
create type kitchen_item_status as enum ('NEW', 'PREPARING', 'READY', 'COMPLETED');
create type payment_method_type as enum ('CASH', 'CARD', 'MIXED', 'ONLINE');
create type payment_status as enum ('PENDING', 'PAID', 'REFUNDED', 'PARTIALLY_REFUNDED', 'CANCELLED');
create type customer_request_type as enum ('CALL_WAITER', 'REQUEST_BILL', 'CUSTOMER_SERVICE');
create type customer_request_status as enum ('PENDING', 'ACKNOWLEDGED', 'RESOLVED');
create type inventory_movement_type as enum ('PURCHASE', 'SALE', 'WASTE', 'ADJUSTMENT', 'RETURN');
create type subscription_plan as enum ('STARTER', 'PRO', 'BUSINESS');
create type subscription_status as enum ('TRIALING', 'ACTIVE', 'PAST_DUE', 'CANCELLED');
create type temperature_tag as enum ('HOT', 'COLD', 'ROOM_TEMP');
create type sweetness_tag as enum ('NONE', 'LOW', 'MEDIUM', 'HIGH');
create type spice_level as enum ('NONE', 'MILD', 'MEDIUM', 'HOT');

-- ----------------------------------------------------------------------------
-- RESTORAN / ŞUBE / ABONELİK
-- ----------------------------------------------------------------------------
create table restaurants (
  id uuid primary key default uuid_generate_v4(),
  name text not null,
  slug text not null unique,
  logo_url text,
  default_currency text not null default 'TRY',
  default_locale text not null default 'tr',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table restaurant_settings (
  restaurant_id uuid primary key references restaurants(id) on delete cascade,
  theme jsonb not null default '{}'::jsonb,
  tax_rate numeric(5,2) not null default 10.00,
  service_charge_rate numeric(5,2) not null default 0.00,
  ai_assistant_enabled boolean not null default true,
  supported_locales text[] not null default array['tr','en'],
  updated_at timestamptz not null default now()
);

create table branches (
  id uuid primary key default uuid_generate_v4(),
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  name text not null,
  address text,
  phone text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (restaurant_id, name)
);

create table subscriptions (
  id uuid primary key default uuid_generate_v4(),
  restaurant_id uuid not null unique references restaurants(id) on delete cascade,
  plan subscription_plan not null default 'STARTER',
  status subscription_status not null default 'TRIALING',
  max_branches int not null default 1,
  max_tables int not null default 15,
  max_staff int not null default 5,
  ai_monthly_quota int not null default 200,
  advanced_analytics boolean not null default false,
  current_period_start timestamptz not null default now(),
  current_period_end timestamptz not null default (now() + interval '14 days'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table subscription_usage (
  id uuid primary key default uuid_generate_v4(),
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  period_start date not null,
  ai_requests_used int not null default 0,
  created_at timestamptz not null default now(),
  unique (restaurant_id, period_start)
);

-- ----------------------------------------------------------------------------
-- KULLANICILAR / PERSONEL / ROL-İZİN
-- ----------------------------------------------------------------------------
create table profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text,
  avatar_url text,
  phone text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table staff (
  id uuid primary key default uuid_generate_v4(),
  user_id uuid not null references auth.users(id) on delete cascade,
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  branch_id uuid references branches(id) on delete set null,
  role staff_role not null default 'WAITER',
  is_active boolean not null default true,
  last_seen_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, restaurant_id)
);

create table permissions (
  id uuid primary key default uuid_generate_v4(),
  code text not null unique,
  description text
);

create table staff_permissions (
  staff_id uuid not null references staff(id) on delete cascade,
  permission_id uuid not null references permissions(id) on delete cascade,
  primary key (staff_id, permission_id)
);

-- ----------------------------------------------------------------------------
-- MASALAR / OTURUMLAR
-- ----------------------------------------------------------------------------
create table tables (
  id uuid primary key default uuid_generate_v4(),
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  branch_id uuid not null references branches(id) on delete cascade,
  label text not null,
  area text,
  capacity int not null default 2,
  status table_status not null default 'AVAILABLE',
  qr_token uuid not null default uuid_generate_v4(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (branch_id, label),
  unique (qr_token)
);
create index idx_tables_branch on tables(branch_id);

create table table_sessions (
  id uuid primary key default uuid_generate_v4(),
  table_id uuid not null references tables(id) on delete cascade,
  opened_at timestamptz not null default now(),
  closed_at timestamptz,
  opened_by uuid references staff(id),
  guest_count int default 1,
  created_at timestamptz not null default now()
);
create index idx_table_sessions_table on table_sessions(table_id);
create index idx_table_sessions_open on table_sessions(table_id) where closed_at is null;

-- ----------------------------------------------------------------------------
-- MENÜ
-- ----------------------------------------------------------------------------
create table menu_categories (
  id uuid primary key default uuid_generate_v4(),
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  branch_id uuid references branches(id) on delete cascade,
  name text not null,
  sort_order int not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index idx_menu_categories_restaurant on menu_categories(restaurant_id);

create table menu_items (
  id uuid primary key default uuid_generate_v4(),
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  branch_id uuid references branches(id) on delete cascade,
  category_id uuid not null references menu_categories(id) on delete cascade,
  name text not null,
  description text,
  image_url text,
  price numeric(10,2) not null,
  is_available boolean not null default true,
  is_popular boolean not null default false,
  is_featured boolean not null default false,
  prep_time_minutes int default 10,
  ingredients text[] default array[]::text[],
  allergens text[] default array[]::text[],
  dietary_tags text[] default array[]::text[],
  tags text[] default array[]::text[],
  temperature temperature_tag,
  sweetness sweetness_tag,
  spice_level spice_level,
  sort_order int not null default 0,
  popularity_score int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index idx_menu_items_restaurant on menu_items(restaurant_id);
create index idx_menu_items_category on menu_items(category_id);
create index idx_menu_items_available on menu_items(restaurant_id) where is_available = true;

create table menu_item_options (
  id uuid primary key default uuid_generate_v4(),
  menu_item_id uuid not null references menu_items(id) on delete cascade,
  name text not null,
  is_required boolean not null default false,
  max_selections int not null default 1,
  sort_order int not null default 0
);

create table menu_item_option_values (
  id uuid primary key default uuid_generate_v4(),
  option_id uuid not null references menu_item_options(id) on delete cascade,
  label text not null,
  price_delta numeric(10,2) not null default 0,
  sort_order int not null default 0
);

-- ----------------------------------------------------------------------------
-- SİPARİŞLER
-- ----------------------------------------------------------------------------
create table customers (
  id uuid primary key default uuid_generate_v4(),
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  full_name text,
  phone text,
  email text,
  created_at timestamptz not null default now()
);

create table orders (
  id uuid primary key default uuid_generate_v4(),
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  branch_id uuid not null references branches(id) on delete cascade,
  table_id uuid references tables(id) on delete set null,
  table_session_id uuid references table_sessions(id) on delete set null,
  order_number bigserial,
  customer_id uuid references customers(id) on delete set null,
  status order_status not null default 'PENDING',
  source order_source not null default 'WAITER',
  created_by uuid references staff(id),
  subtotal numeric(10,2) not null default 0,
  discount_total numeric(10,2) not null default 0,
  tax_total numeric(10,2) not null default 0,
  total numeric(10,2) not null default 0,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index idx_orders_restaurant on orders(restaurant_id);
create index idx_orders_branch_status on orders(branch_id, status);
create index idx_orders_table on orders(table_id);

create table order_items (
  id uuid primary key default uuid_generate_v4(),
  order_id uuid not null references orders(id) on delete cascade,
  menu_item_id uuid not null references menu_items(id),
  quantity int not null default 1,
  unit_price numeric(10,2) not null,
  notes text,
  created_at timestamptz not null default now()
);
create index idx_order_items_order on order_items(order_id);

create table order_item_modifiers (
  id uuid primary key default uuid_generate_v4(),
  order_item_id uuid not null references order_items(id) on delete cascade,
  option_value_id uuid references menu_item_option_values(id),
  label text not null,
  price_delta numeric(10,2) not null default 0
);

create table order_status_history (
  id uuid primary key default uuid_generate_v4(),
  order_id uuid not null references orders(id) on delete cascade,
  status order_status not null,
  changed_by uuid references staff(id),
  changed_at timestamptz not null default now()
);

-- ----------------------------------------------------------------------------
-- MUTFAK
-- ----------------------------------------------------------------------------
create table kitchen_orders (
  id uuid primary key default uuid_generate_v4(),
  order_id uuid not null references orders(id) on delete cascade,
  branch_id uuid not null references branches(id) on delete cascade,
  status kitchen_item_status not null default 'NEW',
  started_at timestamptz,
  ready_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now()
);
create index idx_kitchen_orders_branch_status on kitchen_orders(branch_id, status);

create table kitchen_order_items (
  id uuid primary key default uuid_generate_v4(),
  kitchen_order_id uuid not null references kitchen_orders(id) on delete cascade,
  order_item_id uuid not null references order_items(id) on delete cascade,
  status kitchen_item_status not null default 'NEW'
);

-- ----------------------------------------------------------------------------
-- ÖDEMELER
-- ----------------------------------------------------------------------------
create table payment_methods (
  id uuid primary key default uuid_generate_v4(),
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  name text not null,
  type payment_method_type not null,
  is_active boolean not null default true
);

create table payments (
  id uuid primary key default uuid_generate_v4(),
  order_id uuid not null references orders(id) on delete cascade,
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  branch_id uuid not null references branches(id) on delete cascade,
  amount numeric(10,2) not null,
  method payment_method_type not null,
  status payment_status not null default 'PENDING',
  cash_received numeric(10,2),
  card_amount numeric(10,2),
  processed_by uuid references staff(id),
  refund_reason text,
  created_at timestamptz not null default now()
);
create index idx_payments_order on payments(order_id);
create index idx_payments_branch on payments(branch_id, created_at);

create table discounts (
  id uuid primary key default uuid_generate_v4(),
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  order_id uuid references orders(id) on delete cascade,
  name text not null,
  amount numeric(10,2) not null,
  percentage numeric(5,2),
  applied_by uuid references staff(id),
  created_at timestamptz not null default now()
);

create table coupons (
  id uuid primary key default uuid_generate_v4(),
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  code text not null,
  percentage numeric(5,2),
  fixed_amount numeric(10,2),
  is_active boolean not null default true,
  valid_from timestamptz,
  valid_until timestamptz,
  usage_limit int,
  used_count int not null default 0,
  unique (restaurant_id, code)
);

-- ----------------------------------------------------------------------------
-- ENVANTER
-- ----------------------------------------------------------------------------
create table inventory_categories (
  id uuid primary key default uuid_generate_v4(),
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  name text not null
);

create table inventory_items (
  id uuid primary key default uuid_generate_v4(),
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  branch_id uuid references branches(id) on delete cascade,
  category_id uuid references inventory_categories(id) on delete set null,
  name text not null,
  unit text not null default 'adet',
  current_stock numeric(12,3) not null default 0,
  min_stock numeric(12,3) not null default 0,
  cost_per_unit numeric(10,2) default 0,
  supplier text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index idx_inventory_items_restaurant on inventory_items(restaurant_id);
create index idx_inventory_low_stock on inventory_items(restaurant_id) where current_stock <= min_stock;

create table inventory_movements (
  id uuid primary key default uuid_generate_v4(),
  inventory_item_id uuid not null references inventory_items(id) on delete cascade,
  type inventory_movement_type not null,
  quantity numeric(12,3) not null,
  reference_order_id uuid references orders(id) on delete set null,
  note text,
  created_by uuid references staff(id),
  created_at timestamptz not null default now()
);
create index idx_inventory_movements_item on inventory_movements(inventory_item_id);

create table recipes (
  id uuid primary key default uuid_generate_v4(),
  menu_item_id uuid not null unique references menu_items(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table recipe_items (
  id uuid primary key default uuid_generate_v4(),
  recipe_id uuid not null references recipes(id) on delete cascade,
  inventory_item_id uuid not null references inventory_items(id) on delete cascade,
  quantity numeric(12,3) not null
);

-- ----------------------------------------------------------------------------
-- MÜŞTERİ İSTEKLERİ / BİLDİRİMLER
-- ----------------------------------------------------------------------------
create table customer_requests (
  id uuid primary key default uuid_generate_v4(),
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  branch_id uuid not null references branches(id) on delete cascade,
  table_id uuid not null references tables(id) on delete cascade,
  type customer_request_type not null,
  status customer_request_status not null default 'PENDING',
  acknowledged_by uuid references staff(id),
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
create index idx_customer_requests_branch_status on customer_requests(branch_id, status);

create table notifications (
  id uuid primary key default uuid_generate_v4(),
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  branch_id uuid references branches(id) on delete cascade,
  staff_id uuid references staff(id) on delete cascade,
  title text not null,
  body text,
  type text not null,
  is_read boolean not null default false,
  metadata jsonb default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index idx_notifications_staff on notifications(staff_id, is_read);

-- ----------------------------------------------------------------------------
-- AI
-- ----------------------------------------------------------------------------
create table ai_conversations (
  id uuid primary key default uuid_generate_v4(),
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  branch_id uuid references branches(id) on delete cascade,
  table_id uuid references tables(id) on delete set null,
  staff_id uuid references staff(id) on delete set null,
  kind text not null default 'MENU_ASSISTANT',
  created_at timestamptz not null default now()
);

create table ai_messages (
  id uuid primary key default uuid_generate_v4(),
  conversation_id uuid not null references ai_conversations(id) on delete cascade,
  role text not null,
  content text not null,
  created_at timestamptz not null default now()
);

create table ai_recommendations (
  id uuid primary key default uuid_generate_v4(),
  ai_message_id uuid not null references ai_messages(id) on delete cascade,
  menu_item_id uuid not null references menu_items(id) on delete cascade,
  reason text
);

-- ----------------------------------------------------------------------------
-- ANALİTİK / DENETİM
-- ----------------------------------------------------------------------------
create table daily_sales (
  id uuid primary key default uuid_generate_v4(),
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  branch_id uuid not null references branches(id) on delete cascade,
  sales_date date not null,
  total_revenue numeric(12,2) not null default 0,
  total_orders int not null default 0,
  avg_order_value numeric(10,2) not null default 0,
  created_at timestamptz not null default now(),
  unique (branch_id, sales_date)
);

create table analytics_events (
  id uuid primary key default uuid_generate_v4(),
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  branch_id uuid references branches(id) on delete cascade,
  event_type text not null,
  metadata jsonb default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index idx_analytics_events_restaurant on analytics_events(restaurant_id, created_at);

create table audit_logs (
  id uuid primary key default uuid_generate_v4(),
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  user_id uuid references auth.users(id),
  action text not null,
  entity text not null,
  entity_id uuid,
  metadata jsonb default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index idx_audit_logs_restaurant on audit_logs(restaurant_id, created_at);

-- ----------------------------------------------------------------------------
-- updated_at otomatik güncelleme
-- ----------------------------------------------------------------------------
create or replace function set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

do $$
declare t text;
begin
  foreach t in array array['restaurants','branches','subscriptions','staff','tables',
    'menu_categories','menu_items','orders','inventory_items','profiles']
  loop
    execute format('create trigger trg_set_updated_at before update on %I for each row execute function set_updated_at();', t);
  end loop;
end $$;
