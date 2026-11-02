-- FAZ 1 — Enum eklemesi (0039'dan ayrı çalıştırılmalı, bkz. 0035 notu).
-- İptal/void edilen siparişlerin mutfak fişleri KDS'den kalkabilsin diye.
alter type kitchen_item_status add value if not exists 'CANCELLED';
