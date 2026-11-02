-- FAZ 1 / Bölüm 2 — Modifikatör grupları (ör. "Ekmek: Normal / Tam Buğday +20₺").
-- menu_item_options zaten var (name, is_required, max_selections) — sadece
-- "en az kaç seçim zorunlu" bilgisi eksikti (ör. "1-3 arası seç").
alter table menu_item_options add column if not exists min_selections int not null default 0;
