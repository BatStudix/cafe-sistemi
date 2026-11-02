-- "new row violates row-level security policy" hatası, aslında müşteri
-- ekranını (menu.html) test eden kişinin TARAYICIDA hâlâ bir personel
-- oturumu açık olmasından kaynaklanıyordu — o durumda istek "anon" değil
-- "authenticated" rolüyle gönderiliyor, ve eski politika sadece "anon"
-- rolüne izin veriyordu. Aynı doğrulama (masa gerçekten var mı, restoran/
-- şube eşleşiyor mu) korunarak politika "authenticated" rolünü de kapsayacak
-- şekilde genişletildi — güvenlik açığı oluşturmaz, sadece aynı cihazda hem
-- personel hem müşteri akışının test edilebilmesini sağlar.
drop policy if exists "anon_insert_customer_requests" on customer_requests;

create policy "anon_insert_customer_requests" on customer_requests for insert to anon, authenticated
  with check (
    table_id in (
      select id from tables t
      where t.id = customer_requests.table_id
        and t.restaurant_id = customer_requests.restaurant_id
        and t.branch_id = customer_requests.branch_id
    )
  );
