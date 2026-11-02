// "Yoğunluk & Analiz" sayfası için saf yardımcılar (DOM/ağ yok → node ile test edilir).
import { todayInTz } from "../../utils/dateRange.js";

export const PERIODS = ["today", "yesterday", "last7", "last30", "this_month", "custom"];
export const METRICS = ["sales", "orders", "visits"];
export const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];                       // ISO: 1 = Pazartesi … 7 = Pazar (sunucuyla aynı)
export const HOUR_PRESETS = { morning: [6, 11], noon: [12, 16], evening: [17, 21], all: [0, 23] };

const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
/** Dönem seçeneği → {from,to} (restoranın saat diliminde). */
export function periodRange(period, tz, custom = {}) {
  const today = todayInTz(tz), [y, m] = today.split("-");
  switch (period) {
    case "yesterday": return { from: addDays(today, -1), to: addDays(today, -1) };
    case "last7": return { from: addDays(today, -6), to: today };
    case "last30": return { from: addDays(today, -29), to: today };
    case "this_month": return { from: `${y}-${m}-01`, to: today };
    case "custom": { const from = custom.from || today, to = custom.to || from; return from <= to ? { from, to } : { from: to, to: from }; }
    default: return { from: today, to: today };
  }
}

/** Gün çipini aç/kapat. Hiçbiri seçili kalmazsa "hepsi" (boş süzgeç yok). Sonuç sıralı ve tekil. */
export function toggleDay(selected, day) {
  const set = new Set(selected.length ? selected : ALL_DAYS);
  set.has(day) ? set.delete(day) : set.add(day);
  return set.size === 0 ? [...ALL_DAYS] : [...set].sort((a, b) => a - b);
}
export const allDaysSelected = (sel) => !sel.length || sel.length === 7;
/** Sunucuya gidecek gün listesi: hepsi seçiliyse null (süzgeç yok). */
export const daysForServer = (sel) => (allDaysSelected(sel) ? null : [...sel]);

/** Başlangıç > bitiş olursa ikisini de sınırlar/düzeltir (saat aralığı 0–23, dahil). */
export function normalizeHours(from, to) {
  let a = Math.min(23, Math.max(0, Math.trunc(Number(from)))), b = Math.min(23, Math.max(0, Math.trunc(Number(to))));
  if (Number.isNaN(a)) a = 0; if (Number.isNaN(b)) b = 23;
  return a <= b ? [a, b] : [b, a];
}
export const hourLabel = (h) => `${String(h).padStart(2, "0")}:00`;
export const hourSpan = (h) => `${hourLabel(h)}–${String(h).padStart(2, "0")}:59`;
export const isFullDay = (from, to) => from === 0 && to === 23;

/** Isı haritası: sunucunun seyrek hücreleri → 7×24 matris + en büyük değer. metric: sales | orders | visits. */
export function buildGrid(cells, metric) {
  const grid = Array.from({ length: 7 }, () => Array(24).fill(0));
  const key = { sales: "net_sales", orders: "orders", visits: "visits" }[metric] || "orders";
  let max = 0;
  for (const c of cells || []) { const v = Number(c[key]) || 0; grid[c.dow - 1][c.hour] = v; if (v > max) max = v; }
  return { grid, max };
}
/** Değer → 0..4 yoğunluk basamağı (0 = boş). */
export const heatLevel = (v, max) => (!v || !max ? 0 : Math.min(4, Math.max(1, Math.ceil((v / max) * 4))));

/** Saatlik seri (24 eleman) → seçilen ölçüye göre sayılar. */
export function hourlyValues(hourly, metric) {
  const key = { sales: "net_sales", orders: "orders", visits: "visits" }[metric] || "orders";
  return (hourly || []).map((h) => Number(h[key]) || 0);
}
/** "En yoğun" ölçüye göre (eşitlikte erken saat). Hiç veri yoksa null. */
export function busiest(values) {
  let best = -1, at = null; values.forEach((v, i) => { if (v > best) { best = v; at = i; } });
  return best > 0 ? at : null;
}
/** Ürün listesini kategoriye göre süz (istemci yalnız görüntü için; sunucu zaten süzebilir). */
export const shareOf = (value, total) => (total > 0 ? Math.round((value / total) * 100) : 0);
