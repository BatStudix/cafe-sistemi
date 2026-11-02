-- ============================================================================
-- Servio - Masa Etiketi Benzersizliği Salon Bazında (Migration 0009)
-- Eskiden masa etiketleri (label) tüm şube genelinde benzersizdi, bu da her
-- salonun kendi "Masa 1, Masa 2..." numaralandırmasıyla başlamasını
-- engelliyordu. Artık benzersizlik (branch_id, salon_id, label) üçlüsüne göre
-- kontrol edilir — yani her salon kendi içinde 1'den başlayabilir.
-- ============================================================================

alter table tables drop constraint if exists tables_branch_id_label_key;

create unique index if not exists tables_branch_salon_label_key
  on tables (branch_id, coalesce(salon_id, '00000000-0000-0000-0000-000000000000'::uuid), label);
