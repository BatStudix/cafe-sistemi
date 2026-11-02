-- Uygulama koddaki subscribeCustomerRequests/subscribeOrders/subscribeTables
-- vb. Supabase Realtime (postgres_changes) kullanıyor — ama bu SADECE tablo
-- "supabase_realtime" publication'ına eklenmişse çalışır. Eklenmemişse kod
-- sessizce hiçbir güncelleme almaz (sayfa açılışındaki tek seferlik veri
-- "donmuş" gibi görünür — "Bekleyen İstekler" listesinin canlı değil de
-- statik/snapshot hissettirmesinin sebebi budur).
do $$
begin
  if not exists (
    select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'customer_requests'
  ) then
    alter publication supabase_realtime add table customer_requests;
  end if;

  if not exists (
    select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'orders'
  ) then
    alter publication supabase_realtime add table orders;
  end if;

  if not exists (
    select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'tables'
  ) then
    alter publication supabase_realtime add table tables;
  end if;

  if not exists (
    select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'kitchen_orders'
  ) then
    alter publication supabase_realtime add table kitchen_orders;
  end if;
end $$;
