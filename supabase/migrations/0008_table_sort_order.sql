-- ============================================================================
-- Servio - Masa Sıralaması (Migration 0008)
-- Yönetici panelinde masa kartlarının sürükle-bırak (drag & drop) ile
-- sıralanabilmesi için tables tablosuna bir sort_order sütunu eklenir.
-- ============================================================================

alter table tables add column if not exists sort_order int not null default 0;
create index if not exists idx_tables_sort_order on tables(branch_id, sort_order);
