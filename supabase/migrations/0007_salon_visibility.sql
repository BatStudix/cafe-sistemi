-- ============================================================================
-- Servio - Salon Görünürlüğü (Migration 0007)
-- Bir salon ya TÜM garsonlara açık olur (varsayılan), ya da SADECE belirli
-- garsonlara atanır. garson.html masaları yüklerken sadece kendisine görünen
-- salonları gösterir (uygulama katmanında filtrelenir).
-- ============================================================================

alter table salons add column if not exists visible_to_all boolean not null default true;

create table salon_staff (
  salon_id uuid not null references salons(id) on delete cascade,
  staff_id uuid not null references staff(id) on delete cascade,
  primary key (salon_id, staff_id)
);

alter table salon_staff enable row level security;

create policy "staff_read_salon_staff" on salon_staff for select
  using (salon_id in (select id from salons where restaurant_id in (select auth_staff_restaurant_ids())));
create policy "manager_write_salon_staff" on salon_staff for all
  using (salon_id in (select id from salons where auth_has_role(restaurant_id, array['OWNER','MANAGER','ADMIN']::staff_role[])));
