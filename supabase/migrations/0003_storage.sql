-- ============================================================================
-- Servio - Storage (Migration 0003)
-- Menü görselleri için public bucket + tenant bazlı yükleme politikası
-- ============================================================================

insert into storage.buckets (id, name, public)
values ('menu-images', 'menu-images', true)
on conflict (id) do nothing;

create policy "public_read_menu_images" on storage.objects for select
  using (bucket_id = 'menu-images');

create policy "staff_upload_menu_images" on storage.objects for insert
  with check (
    bucket_id = 'menu-images'
    and (storage.foldername(name))[1] in (select restaurant_id::text from staff where user_id = auth.uid() and is_active = true)
  );

create policy "staff_delete_menu_images" on storage.objects for delete
  using (
    bucket_id = 'menu-images'
    and (storage.foldername(name))[1] in (select restaurant_id::text from staff where user_id = auth.uid() and is_active = true)
  );
