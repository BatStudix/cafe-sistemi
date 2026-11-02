-- ============================================================================
-- Servio - Plan Limitlerinin Veritabanı Seviyesinde Zorlanması (Migration 0011)
--
-- Güvenlik denetiminde bulundu: sadece salon sayısı (enforce_salon_limit,
-- Migration 0005) veritabanı seviyesinde sınırlandırılıyordu. max_tables,
-- max_staff ve max_branches ise SADECE change-plan Edge Function'ının
-- downgrade-engelleme kontrolünde kullanılıyordu — yani bir yönetici doğrudan
-- masa/personel/şube eklemeye devam ederek plan limitini sınırsız aşabiliyordu.
-- Bu migration, enforce_salon_limit() ile aynı deseni masalar/personel/şubeler
-- için de uygular.
-- ============================================================================

create or replace function enforce_table_limit()
returns trigger language plpgsql as $$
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
create trigger trg_enforce_table_limit before insert on tables for each row execute function enforce_table_limit();

create or replace function enforce_staff_limit()
returns trigger language plpgsql as $$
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
create trigger trg_enforce_staff_limit before insert on staff for each row execute function enforce_staff_limit();

create or replace function enforce_branch_limit()
returns trigger language plpgsql as $$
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
create trigger trg_enforce_branch_limit before insert on branches for each row execute function enforce_branch_limit();
