-- FAZ 7 — Depolama sertleştirme.
-- Bulgu: menu-images herkese açık kovada HER personel (garson/mutfak dahil) yükleyip silebiliyordu; dosya türü ve boyutu
-- sınırsızdı (ör. HTML/SVG betik yükleme). expense-receipts de sınırsızdı.
-- Not: file_size_limit / allowed_mime_types Supabase'in storage.buckets sütunlarıdır (yerel test harness'ında yoktur → korumalı).
do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'storage' and table_name = 'buckets' and column_name = 'allowed_mime_types') then
    update storage.buckets set file_size_limit = 5 * 1024 * 1024, allowed_mime_types = array['image/jpeg','image/png','image/webp','image/avif'] where id = 'menu-images';
    update storage.buckets set file_size_limit = 8 * 1024 * 1024, allowed_mime_types = array['image/jpeg','image/png','image/webp','application/pdf'] where id = 'expense-receipts';
  end if;
end $$;

drop policy if exists "staff_upload_menu_images" on storage.objects;
drop policy if exists "staff_delete_menu_images" on storage.objects;
create policy "staff_upload_menu_images" on storage.objects for insert
  with check (bucket_id = 'menu-images' and auth_has_role(((storage.foldername(name))[1])::uuid, array['OWNER','MANAGER','ADMIN']::staff_role[]));
create policy "staff_delete_menu_images" on storage.objects for delete
  using (bucket_id = 'menu-images' and auth_has_role(((storage.foldername(name))[1])::uuid, array['OWNER','MANAGER','ADMIN']::staff_role[]));
