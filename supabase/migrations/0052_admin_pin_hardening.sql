-- FAZ 7 — Yönetici paneli PIN'i sertleştirme.
-- Bulgu: (1) admin_pin_hash, restaurant_settings üzerinden HER personel tarafından okunabiliyordu (4 haneli
-- salt'sız SHA-256 = saniyeler içinde kırılır); (2) verify_admin_pin'de deneme sınırı yoktu (10.000 deneme).
-- Çözüm: hash istemcinin erişemediği ayrı bir tabloya taşınır, bcrypt (tuzlu) kullanılır, 5 yanlış denemede
-- 5 dakika kilitlenir. Not: PIN hâlâ bir ARAYÜZ kilididir; asıl yetki kontrolü RLS/RPC'lerde sunucudadır.

create table if not exists restaurant_admin_secrets (
  restaurant_id   uuid primary key references restaurants(id) on delete cascade,
  pin_hash        text,
  failed_attempts int not null default 0,
  locked_until    timestamptz
);
alter table restaurant_admin_secrets enable row level security;          -- politika YOK: yalnızca SECURITY DEFINER fonksiyonlar erişir
revoke all on restaurant_admin_secrets from anon, authenticated;

-- Mevcut hash'leri taşı ve eski sütunu boşalt
insert into restaurant_admin_secrets (restaurant_id, pin_hash)
  select restaurant_id, admin_pin_hash from restaurant_settings where admin_pin_hash is not null
  on conflict (restaurant_id) do update set pin_hash = excluded.pin_hash;
update restaurant_settings set admin_pin_hash = null where admin_pin_hash is not null;

-- Eski sütuna yazılan değer (ör. onboarding edge function) otomatik güvenli tabloya yönlenir; sütun her zaman null kalır.
create or replace function servio_redirect_admin_pin() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.admin_pin_hash is not null then
    insert into restaurant_admin_secrets (restaurant_id, pin_hash, failed_attempts, locked_until)
      values (new.restaurant_id, new.admin_pin_hash, 0, null)
      on conflict (restaurant_id) do update set pin_hash = excluded.pin_hash, failed_attempts = 0, locked_until = null;
    new.admin_pin_hash := null;
  end if;
  return new;
end $$;
revoke all on function servio_redirect_admin_pin() from public, anon, authenticated;
drop trigger if exists trg_redirect_admin_pin on restaurant_settings;
create trigger trg_redirect_admin_pin before insert or update of admin_pin_hash on restaurant_settings
  for each row execute function servio_redirect_admin_pin();

create or replace function has_admin_pin(p_restaurant_id uuid) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not auth_has_role(p_restaurant_id, array['OWNER','MANAGER','ADMIN']::staff_role[]) then raise exception 'FORBIDDEN'; end if;
  return exists (select 1 from restaurant_admin_secrets where restaurant_id = p_restaurant_id and pin_hash is not null);
end $$;

create or replace function set_admin_pin(p_restaurant_id uuid, p_pin text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not auth_has_role(p_restaurant_id, array['OWNER','MANAGER','ADMIN']::staff_role[]) then raise exception 'FORBIDDEN'; end if;
  if p_pin !~ '^[0-9]{4}$' then raise exception 'INVALID_PIN'; end if;
  insert into restaurant_admin_secrets (restaurant_id, pin_hash, failed_attempts, locked_until)
    values (p_restaurant_id, extensions.crypt(p_pin, extensions.gen_salt('bf')), 0, null)
    on conflict (restaurant_id) do update set pin_hash = excluded.pin_hash, failed_attempts = 0, locked_until = null;
end $$;

create or replace function verify_admin_pin(p_restaurant_id uuid, p_pin text) returns boolean
language plpgsql security definer set search_path = public as $$
declare v restaurant_admin_secrets%rowtype; v_ok boolean;
begin
  if not auth_has_role(p_restaurant_id, array['OWNER','MANAGER','ADMIN']::staff_role[]) then raise exception 'FORBIDDEN'; end if;
  select * into v from restaurant_admin_secrets where restaurant_id = p_restaurant_id for update;
  if not found or v.pin_hash is null then return true; end if;       -- PIN tanımlı değilse kilit yok
  if v.locked_until is not null and v.locked_until > now() then raise exception 'PIN_LOCKED'; end if;
  v_ok := case when v.pin_hash like '$2%' then extensions.crypt(p_pin, v.pin_hash) = v.pin_hash
               else v.pin_hash = encode(extensions.digest(p_pin, 'sha256'), 'hex') end;          -- eski (sha256) kayıtlar
  if v_ok then
    update restaurant_admin_secrets
      set failed_attempts = 0, locked_until = null,
          pin_hash = case when v.pin_hash like '$2%' then v.pin_hash else extensions.crypt(p_pin, extensions.gen_salt('bf')) end   -- girişte bcrypt'e yükselt
      where restaurant_id = p_restaurant_id;
    return true;
  end if;
  update restaurant_admin_secrets
    set failed_attempts = case when failed_attempts + 1 >= 5 then 0 else failed_attempts + 1 end,
        locked_until = case when failed_attempts + 1 >= 5 then now() + interval '5 minutes' else locked_until end
    where restaurant_id = p_restaurant_id;
  return false;                                                        -- exception DEĞİL: sayaç geri alınmasın
end $$;
