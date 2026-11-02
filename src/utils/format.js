export function formatCurrency(amount, currency = "TRY", locale = "tr-TR") {
  const value = Number(amount || 0);
  return new Intl.NumberFormat(locale, { style: "currency", currency, maximumFractionDigits: 2 }).format(value);
}

// Boş/geçersiz tarih sayfayı çökertmesin ("Invalid time value") — "—" göster.
const validDate = (v) => { const d = v ? new Date(v) : null; return d && !Number.isNaN(d.getTime()) ? d : null; };

export function formatDate(dateStr, locale = "tr-TR") {
  const d = validDate(dateStr);
  return d ? new Intl.DateTimeFormat(locale, { day: "2-digit", month: "short", year: "numeric" }).format(d) : "—";
}

export function formatTime(dateStr, locale = "tr-TR") {
  const d = validDate(dateStr);
  return d ? new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(d) : "—";
}

export function timeAgoMinutes(dateStr) {
  const d = validDate(dateStr);
  return d ? Math.max(0, Math.floor((Date.now() - d.getTime()) / 60000)) : 0;
}

export function debounce(fn, delay = 300) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}

export function uuid() {
  return crypto.randomUUID();
}

// Kullanıcı tarafından girilen metinleri innerHTML içine basmadan önce kaçış
// karakterlerine çevirir (stored XSS önlemi). Her yerde kullanılmalı: masa/salon
// adı, personel adı, menü ürünü adı/açıklaması, sipariş notu vb.
export function escapeHtml(value) {
  if (value === null || value === undefined) return "";
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}
