-- Supabase'te pgcrypto uzantısı "extensions" şemasına kurulur, "public"'e
-- değil. 0013'teki fonksiyonlar `set search_path = public` kullandığı için
-- digest() bulunamıyordu ("function digest(text, unknown) does not exist").
-- Düzeltme: digest()'i extensions.digest olarak şema-nitelikli çağırmak.

create or replace function set_admin_pin(p_restaurant_id uuid, p_pin text)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not auth_has_role(p_restaurant_id, array['OWNER','MANAGER','ADMIN']::staff_role[]) then
    raise exception 'FORBIDDEN';
  end if;
  if p_pin !~ '^[0-9]{4}$' then
    raise exception 'INVALID_PIN';
  end if;
  update restaurant_settings set admin_pin_hash = encode(extensions.digest(p_pin, 'sha256'), 'hex')
    where restaurant_id = p_restaurant_id;
end;
$$;

create or replace function verify_admin_pin(p_restaurant_id uuid, p_pin text)
returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_hash text;
begin
  if not auth_has_role(p_restaurant_id, array['OWNER','MANAGER','ADMIN']::staff_role[]) then
    raise exception 'FORBIDDEN';
  end if;
  select admin_pin_hash into v_hash from restaurant_settings where restaurant_id = p_restaurant_id;
  if v_hash is null then
    return true;
  end if;
  return v_hash = encode(extensions.digest(p_pin, 'sha256'), 'hex');
end;
$$;
