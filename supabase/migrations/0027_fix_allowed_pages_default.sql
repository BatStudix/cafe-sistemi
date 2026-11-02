-- 0021, personel varsayılan izinlerini TÜM ekranlar (Garson/Mutfak/Kasa/Yönetici
-- dahil) olarak ayarlamıştı — bu, "az yetkiyle başla" ilkesinin tam tersiydi:
-- yeni oluşturulan bir garson/kasiyer/mutfak hesabı, yönetici hiçbir şey
-- yapmadan varsayılan olarak Yönetici sekmesindeki günlük ciro rakamlarını
-- görebiliyordu. Bundan böyle varsayılan YONETICI içermez — invite-staff
-- Edge Function artık role göre doğru başlangıç seti gönderir (bkz. o
-- fonksiyondaki güncelleme), bu DEFAULT sadece ek bir güvenlik ağıdır.
alter table staff alter column allowed_pages set default array['GARSON', 'MUTFAK', 'KASA'];

-- Geriye dönük düzeltme: bu oturumda daha önce oluşturulmuş, gerçek
-- yönetici/sahip olmayan personelden YONETICI iznini kaldır (kasıtlı
-- verilmiş olma ihtimali yok — özellik henüz kimse tarafından kullanılmadı).
update staff
set allowed_pages = array_remove(allowed_pages, 'YONETICI')
where role not in ('OWNER', 'MANAGER', 'ADMIN')
  and 'YONETICI' = any(allowed_pages);
