-- Kategori görseli (menü yönetiminde kategoriye fotoğraf eklenebilsin) ve
-- ürün indirimi (indirimli fiyat, orijinal fiyattan küçük olmalı — bu kontrol
-- uygulama katmanında yapılır, burada sadece kolon eklenir).
alter table menu_categories add column if not exists image_url text;
alter table menu_items add column if not exists discounted_price numeric(10,2);
