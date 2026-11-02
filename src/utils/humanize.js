// Ham kod → okunur metin. Yazılım kodları (CUSTOMER_REQUEST_RESOLVED, menu_items.update, push_max_per_week) ekranda ASLA olduğu gibi görünmesin.
/** "CUSTOMER_REQUEST_RESOLVED" / "push_max_per_week" / "menu_items.update" → "Customer request resolved" (yalnızca çeviri yoksa son çare). */
export function humanizeCode(code) {
  const s = String(code ?? "").replace(/[._-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim().toLowerCase();
  return s ? s[0].toUpperCase() + s.slice(1) : "";
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Değişiklik ayrıntısındaki değer: true/false → evet/hayır sözcükleri; boş → "—"; kimlik (UUID) → null (gösterme). */
export function humanizeValue(v, { yes = "Yes", no = "No" } = {}) {
  if (v === null || v === undefined || v === "") return "—";
  if (v === true) return yes;
  if (v === false) return no;
  const s = String(v);
  if (UUID.test(s)) return null;
  return s.length > 40 ? s.slice(0, 38) + "…" : s;
}
