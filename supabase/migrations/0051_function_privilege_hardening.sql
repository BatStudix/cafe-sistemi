-- FAZ 7 — Fonksiyon yetki sertleştirmesi (defense-in-depth).
-- Postgres varsayılanı olarak her fonksiyon PUBLIC'e EXECUTE verir; personel RPC'lerinin
-- çoğu zaten içeride yetki kontrolü yapıyor, ama anonim çağrının fonksiyon gövdesine hiç
-- ulaşmaması gerekir. Burada: (1) anon/PUBLIC yalnızca genel RPC'lerde kalır, (2) iç yardımcılar
-- istemciye kapanır, (3) search_path'i sabitlenmemiş RLS yardımcıları sabitlenir.
do $$
declare
  f record;
  v_public text[] := array[
    'cancel_public_reservation','create_customer_order','create_online_order','create_public_reservation',
    'get_online_order_status','get_order_by_token','get_public_reservation','get_public_restaurant',
    'get_table_by_qr_token','is_staff_code_available','table_matches',
    'auth_staff_restaurant_ids','auth_staff_branch_ids','auth_is_staff_of','auth_has_role','auth_staff_role',
    'auth_has_permission','auth_can','auth_can_branch','has_admin_pin','set_updated_at'];
begin
  for f in
    select p.oid::regprocedure as sig, p.proname
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prokind = 'f'
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')   -- eklenti (pgcrypto) fonksiyonlarına dokunma
  loop
    execute format('revoke execute on function %s from public, anon', f.sig);
    if f.proname = any (v_public) then
      execute format('grant execute on function %s to anon, authenticated', f.sig);
    elsif f.proname like '\_%' or f.proname in ('recompute_order_totals','recompute_order_payment_status') then
      execute format('revoke execute on function %s from authenticated', f.sig);   -- yalnızca tetikleyici/definer içi kullanım
    end if;   -- diğerleri: authenticated'ın mevcut hakkı (önceki migration'ların revoke'ları) aynen korunur
  end loop;
end $$;

-- RLS yardımcıları SECURITY DEFINER: search_path sabitle
alter function auth_staff_restaurant_ids() set search_path = public;
alter function auth_staff_branch_ids() set search_path = public;
alter function auth_staff_role(uuid) set search_path = public;
alter function auth_is_staff_of(uuid) set search_path = public;
alter function auth_has_role(uuid, staff_role[]) set search_path = public;
