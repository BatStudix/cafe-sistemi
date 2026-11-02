-- 0022 sadece table_sessions.opened_by'ı düzeltmişti; aynı eksiklik (cascade/set
-- null tanımsız staff(id) referansı) başka tablolarda da vardı — personel
-- silinmeye çalışıldığında (hesap/restoran sıfırlama dahil) foreign key
-- hatası veriyorlardı. Geçmiş kayıt verisi kaybolmasın diye hepsinde sadece
-- "kim yaptı" referansını boşaltıyoruz (on delete set null), satırın kendisi silinmiyor.
alter table orders drop constraint orders_created_by_fkey;
alter table orders add constraint orders_created_by_fkey
  foreign key (created_by) references staff(id) on delete set null;

alter table order_status_history drop constraint order_status_history_changed_by_fkey;
alter table order_status_history add constraint order_status_history_changed_by_fkey
  foreign key (changed_by) references staff(id) on delete set null;

alter table payments drop constraint payments_processed_by_fkey;
alter table payments add constraint payments_processed_by_fkey
  foreign key (processed_by) references staff(id) on delete set null;

alter table discounts drop constraint discounts_applied_by_fkey;
alter table discounts add constraint discounts_applied_by_fkey
  foreign key (applied_by) references staff(id) on delete set null;

alter table inventory_movements drop constraint inventory_movements_created_by_fkey;
alter table inventory_movements add constraint inventory_movements_created_by_fkey
  foreign key (created_by) references staff(id) on delete set null;

alter table customer_requests drop constraint customer_requests_acknowledged_by_fkey;
alter table customer_requests add constraint customer_requests_acknowledged_by_fkey
  foreign key (acknowledged_by) references staff(id) on delete set null;
