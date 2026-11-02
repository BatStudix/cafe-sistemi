-- FAZ 4 — Enum eklemeleri (kullanan migration'lardan ayrı çalıştırılmalı; bkz. 0035 notu).
alter type table_status add value if not exists 'RESERVED';
alter type order_source add value if not exists 'ONLINE';
