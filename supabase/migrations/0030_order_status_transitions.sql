-- FAZ 1 / Bölüm 1 (devam) — bu dosya 0029'dan SONRA, ayrı bir çalıştırmada
-- uygulanmalıdır (Postgres yeni enum değerlerini eklendiği transaction
-- içinde kullanmaya izin vermez).

-- Hangi durumdan hangi duruma geçilebileceğini tanımlayan config tablosu.
-- VOIDED = ödeme alınmadan ÖNCE iptal (yanlış giriş, müşteri vazgeçti).
-- REFUNDED = ödeme zaten alınmıştı, para iade ediliyor.
create table order_status_transitions (
  from_status order_status not null,
  to_status order_status not null,
  primary key (from_status, to_status)
);

insert into order_status_transitions (from_status, to_status) values
  ('PENDING', 'CONFIRMED'),
  ('PENDING', 'PREPARING'), -- mevcut akış CONFIRMED adımını hiç kullanmıyor, doğrudan PREPARING'e geçebiliyor
  ('PENDING', 'CANCELLED'),
  ('PENDING', 'VOIDED'),
  ('CONFIRMED', 'PREPARING'),
  ('CONFIRMED', 'CANCELLED'),
  ('CONFIRMED', 'VOIDED'),
  ('PREPARING', 'READY'),
  ('PREPARING', 'CANCELLED'),
  ('PREPARING', 'VOIDED'),
  ('READY', 'SERVED'),
  ('READY', 'CANCELLED'),
  ('READY', 'VOIDED'),
  ('SERVED', 'PARTIALLY_PAID'),
  ('SERVED', 'PAID'),
  ('SERVED', 'VOIDED'),
  ('PARTIALLY_PAID', 'PARTIALLY_PAID'), -- ikinci bir kısmi ödeme daha gelebilir
  ('PARTIALLY_PAID', 'PAID'),
  ('PARTIALLY_PAID', 'REFUNDED'),
  ('PAID', 'REFUNDED'),
  -- Mevcut kasiyer akışı (fetchActiveOrdersForTable) bir siparişi SERVED
  -- olmadan da (PENDING/CONFIRMED/PREPARING/READY) tahsil edebiliyor —
  -- bu canlı davranış korunuyor, ödeme durumuna erken geçişe de izin verilir.
  ('PENDING', 'PARTIALLY_PAID'), ('PENDING', 'PAID'),
  ('CONFIRMED', 'PARTIALLY_PAID'), ('CONFIRMED', 'PAID'),
  ('PREPARING', 'PARTIALLY_PAID'), ('PREPARING', 'PAID'),
  ('READY', 'PARTIALLY_PAID'), ('READY', 'PAID');

alter table order_status_transitions enable row level security;
create policy "staff_read_order_status_transitions" on order_status_transitions for select
  using (true); -- sabit referans veri, restoran-özel değil, herkese okunur

-- Geçersiz bir geçişi (ör. PAID -> PREPARING) engeller. PARTIALLY_PAID/PAID
-- kendisine geçiş (yeni bir kısmi ödeme daha gelmesi) hariç, aynı duruma
-- "geçiş" bir no-op'tur ve zaten UPDATE tetiklemez varsayımıyla kontrol
-- edilmez; sadece gerçekten değişen durumlar kontrol edilir.
create or replace function validate_order_status_transition()
returns trigger language plpgsql as $$
begin
  if new.status = old.status then
    return new;
  end if;
  if not exists (
    select 1 from order_status_transitions
    where from_status = old.status and to_status = new.status
  ) then
    raise exception 'INVALID_STATUS_TRANSITION: % -> %', old.status, new.status;
  end if;
  return new;
end;
$$;

create trigger trg_validate_order_status_transition
  before update of status on orders
  for each row execute function validate_order_status_transition();

-- Geçmiş kaydına eski durum + sebep + serbest metadata eklendi.
alter table order_status_history add column if not exists old_status order_status;
alter table order_status_history add column if not exists reason text;
alter table order_status_history add column if not exists metadata jsonb not null default '{}'::jsonb;
