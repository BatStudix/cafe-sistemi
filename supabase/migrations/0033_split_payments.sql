-- FAZ 1 / Bölüm 3 — Fatura bölme + kısmi ödeme.
-- Bugüne kadar kasiyer bir masanın SADECE tam bakiyesini tek seferde
-- tahsil edebiliyordu. Bu migration:
--   1) orders.paid_total / remaining_balance ekler (gerçek payments
--      satırlarından türetilir, asla istemci tarafından yazılmaz),
--   2) ödeme tamamlandığında/kısmi geldiğinde orders.status'ü OTOMATİK
--      olarak PARTIALLY_PAID/PAID yapan bir tetikleyici ekler (bkz. 0030'daki
--      geçiş-doğrulama tetikleyicisiyle uyumlu çalışır),
--   3) eşit bölme ve ürüne göre bölme için gerekli tabloları ekler.

alter table orders add column if not exists paid_total numeric(10,2) not null default 0;
-- "Ödenmesi gereken tutar" toplam eksi indirim (discount_total zaten var,
-- kasiyerin fatura ekranında girdiği manuel indirim burada tutulur).
alter table orders add column if not exists remaining_balance numeric(10,2)
  generated always as (round(total - coalesce(discount_total, 0) - paid_total, 2)) stored;

alter table payments add column if not exists split_group_id uuid;

-- Bir "fatura bölme" eylemini (eşit N-way ya da ürüne göre) tanımlayan
-- başlık kaydı. Bir masanın açık oturumu birden fazla sipariş (orders)
-- içerebileceğinden table_session_id'ye bağlanır, tek bir order_id'ye değil.
create table bill_splits (
  id uuid primary key default uuid_generate_v4(),
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  branch_id uuid not null references branches(id) on delete cascade,
  table_session_id uuid references table_sessions(id) on delete set null,
  split_type text not null check (split_type in ('EQUAL', 'BY_ITEM')),
  party_count int,
  created_by uuid references staff(id) on delete set null,
  created_at timestamptz not null default now()
);
create index idx_bill_splits_session on bill_splits(table_session_id);

-- BY_ITEM bölmede hangi sipariş kaleminin hangi misafire ait olduğunu
-- tutar. Bütün bir order_item tek bir misafire atanır (miktar bazında
-- bölme desteklenmez — ör. 2 patates kızartması 2 misafir arasında
-- bölünemez, ya bütün kalem birine gider ya da masa eşit bölünür).
create table order_payment_allocations (
  id uuid primary key default uuid_generate_v4(),
  bill_split_id uuid not null references bill_splits(id) on delete cascade,
  order_item_id uuid not null references order_items(id) on delete cascade,
  allocated_to_party int not null,
  unique (bill_split_id, order_item_id)
);

alter table bill_splits enable row level security;
alter table order_payment_allocations enable row level security;

create policy "staff_read_bill_splits" on bill_splits for select
  using (auth_has_role(restaurant_id, array['OWNER','MANAGER','CASHIER','ADMIN']::staff_role[]));
create policy "cashier_write_bill_splits" on bill_splits for all
  using (auth_has_role(restaurant_id, array['OWNER','MANAGER','CASHIER','ADMIN']::staff_role[]));

create policy "staff_read_order_payment_allocations" on order_payment_allocations for select
  using (bill_split_id in (
    select id from bill_splits where auth_has_role(restaurant_id, array['OWNER','MANAGER','CASHIER','ADMIN']::staff_role[])
  ));
create policy "cashier_write_order_payment_allocations" on order_payment_allocations for all
  using (bill_split_id in (
    select id from bill_splits where auth_has_role(restaurant_id, array['OWNER','MANAGER','CASHIER','ADMIN']::staff_role[])
  ));

-- Bir siparişin ödeme durumunu GERÇEK payments satırlarından yeniden hesaplar.
-- Sadece bu fonksiyon (istemci değil) orders.status'ü PARTIALLY_PAID/PAID
-- yapabilir — bakiye sıfıra ulaşmadan bir sipariş asla tam ödenmiş sayılmaz.
create or replace function recompute_order_payment_status(p_order_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_paid numeric;
  v_total numeric;
  v_discount numeric;
  v_owed numeric;
  v_status order_status;
begin
  select coalesce(sum(amount), 0) into v_paid from payments where order_id = p_order_id and status = 'PAID';
  select total, coalesce(discount_total, 0), status into v_total, v_discount, v_status from orders where id = p_order_id;
  if v_status is null then
    return;
  end if;

  update orders set paid_total = v_paid where id = p_order_id;

  -- İptal/void/iade edilmiş bir siparişin durumunu ödeme toplamı asla ezmesin.
  if v_status in ('CANCELLED', 'VOIDED', 'REFUNDED') then
    return;
  end if;

  -- Ödenmesi gereken tutar = toplam eksi indirim (indirimli bir hesap,
  -- indirim sonrası tutar tamamen tahsil edildiğinde de PAID sayılmalı).
  v_owed := greatest(v_total - v_discount, 0);

  if v_owed > 0 and v_paid >= v_owed and v_status <> 'PAID' then
    update orders set status = 'PAID' where id = p_order_id;
    insert into order_status_history (order_id, status, old_status, reason)
      values (p_order_id, 'PAID', v_status, 'auto: ödeme tamamlandı');
  elsif v_paid > 0 and v_paid < v_owed and v_status <> 'PARTIALLY_PAID' and v_status <> 'PAID' then
    update orders set status = 'PARTIALLY_PAID' where id = p_order_id;
    insert into order_status_history (order_id, status, old_status, reason)
      values (p_order_id, 'PARTIALLY_PAID', v_status, 'auto: kısmi ödeme alındı');
  end if;
end;
$$;

create or replace function trg_recompute_from_payment()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform recompute_order_payment_status(coalesce(new.order_id, old.order_id));
  return null;
end;
$$;
drop trigger if exists trg_payments_recompute on payments;
create trigger trg_payments_recompute after insert or update or delete on payments
  for each row execute function trg_recompute_from_payment();
