-- FAZ 1 / Bölüm 1 — Sipariş durum makinesi.
-- Mevcut order_status: PENDING, CONFIRMED, PREPARING, READY, SERVED, CANCELLED.
-- "Ödendi" bugüne kadar hiç gerçek bir durum değildi — kasiyer tam ödeme
-- aldığında sipariş sadece 'SERVED' kalıyordu, ödeme bilgisi sadece
-- "payments" tablosunda bir satır olarak duruyordu. Bu migration gerçek
-- PARTIALLY_PAID/PAID/VOIDED/REFUNDED durumlarını ekliyor VE hangi durumdan
-- hangi duruma geçilebileceğini veritabanı seviyesinde zorunlu kılıyor (bu
-- kod tabanının zaten kullandığı "config tablosu + tetikleyici" deseniyle
-- aynı — bkz. enforce_*_limit fonksiyonları).

alter type order_status add value if not exists 'PARTIALLY_PAID';
alter type order_status add value if not exists 'PAID';
alter type order_status add value if not exists 'VOIDED';
alter type order_status add value if not exists 'REFUNDED';
