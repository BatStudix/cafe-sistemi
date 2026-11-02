// Saf (DOM/ağ yok) yardımcılar — birim testli.
export const LOCALES = ["tr", "en", "ar"];

/** Sunucudaki adımları düzenleme durumuna çevirir (her dil için title/body her zaman vardır). */
export const COUPON_TAIL = " 🎁 {coupon}";                      // kupon seçilince mesajın sonuna otomatik eklenir (yönetici yer tutucu görmez)
export const bodyLimit = (coupon) => 180 - (coupon ? COUPON_TAIL.length : 0);
const stripTail = (b, coupon) => (coupon && b.endsWith(COUPON_TAIL) ? b.slice(0, -COUPON_TAIL.length) : b);
export function toEditable(steps) {
  return steps.map((s) => ({ after_days: s.after_days, is_active: s.is_active !== false, coupon_code: s.coupon_code || "", messages: Object.fromEntries(LOCALES.map((l) => [l, { title: s.messages?.[l]?.title ?? "", body: stripTail(s.messages?.[l]?.body ?? "", s.coupon_code) }])) }));
}
/** Sunucudaki "sessiz saat" ↔ yöneticinin gördüğü "gönderim aralığı" (sessiz başlangıç = gönderim sonu). Aynı iki değer = kısıt yok. */
export const toWindow = (qs, qe) => ({ anytime: qs === qe, from: qe, to: qs });
export const fromWindow = ({ anytime, from, to }) => (anytime ? { quiet_start: "00:00", quiet_end: "00:00" } : { quiet_start: to, quiet_end: from });
/** Kaydederken: boş gövdeli diller çıkarılır (sunucu en az bir dolu mesaj ister); kupon boşsa null. */
export function toPayload(steps) {
  return steps.map((s) => ({ after_days: Number(s.after_days), is_active: !!s.is_active, coupon_code: s.coupon_code || null,
    messages: Object.fromEntries(LOCALES.filter((l) => (s.messages[l].body || "").trim()).map((l) => { const b = s.messages[l].body.trim(); return [l, { title: s.messages[l].title.trim(), body: s.coupon_code && !b.includes("{coupon}") ? b + COUPON_TAIL : b }]; })) }));
}
/** İstemci tarafı ön doğrulama (sunucu yine de doğrular): gün artan olmalı, en az bir dilde mesaj. */
export function validateSteps(steps) {
  let prev = 0;
  for (const s of steps) {
    const d = Number(s.after_days);
    if (!Number.isInteger(d) || d < 1 || d > 90) return "days_range";
    if (d <= prev) return "days_order";
    prev = d;
    if (!LOCALES.some((l) => (s.messages[l].body || "").trim())) return "empty_message";
  }
  return null;
}


export const ICON_MAX_INPUT = 8 * 1024 * 1024;
/** Yüklenecek dosya için ön kontrol: yalnızca PNG/JPEG/WebP ve makul boyut; aksi halde hata anahtarı. */
export const checkIconFile = (f) => (!f || !/^image\/(png|jpeg|webp)$/.test(f.type || "") ? "icon_type" : f.size > ICON_MAX_INPUT ? "icon_size" : null);
