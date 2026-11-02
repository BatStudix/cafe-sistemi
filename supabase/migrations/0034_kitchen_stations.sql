-- FAZ 1 / Bölüm 4 — Mutfak istasyonları ve servis sırası (course).
-- Geriye dönük UYUMLU: station_id/course NULL/1 olan mevcut ürünler/kalemler
-- tek, birleşik kuyrukta görünmeye devam eder — hiçbir mevcut restoran
-- kurulumu bu migration ile bozulmaz.

create table kitchen_stations (
  id uuid primary key default uuid_generate_v4(),
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  branch_id uuid not null references branches(id) on delete cascade,
  name text not null,
  sort_order int not null default 0,
  created_at timestamptz not null default now()
);
create index idx_kitchen_stations_branch on kitchen_stations(branch_id);

alter table menu_items add column if not exists station_id uuid references kitchen_stations(id) on delete set null;
alter table staff add column if not exists station_id uuid references kitchen_stations(id) on delete set null;
alter table order_items add column if not exists course int not null default 1;

alter table kitchen_stations enable row level security;
create policy "staff_read_kitchen_stations" on kitchen_stations for select
  using (branch_id in (select id from branches where restaurant_id in (select auth_staff_restaurant_ids())));
create policy "manager_write_kitchen_stations" on kitchen_stations for all
  using (auth_has_role(restaurant_id, array['OWNER','MANAGER','ADMIN']::staff_role[]));
