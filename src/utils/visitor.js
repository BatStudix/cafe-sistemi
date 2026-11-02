// Müşteri cihaz kimliği — YALNIZCA kullanıcı bildirimlere açıkça onay verdiğinde oluşturulur ve tarayıcıda (localStorage) durur.
// Sunucuya giden: rastgele device_id + gizli anahtar (sunucuda yalnızca SHA-256 özeti tutulur). İsim/telefon/parmak izi YOK.
// Anahtar restoran başına ayrıdır: aynı cihaz iki restoranda birbirinden bağımsız iki kayıttır.
const devKey = (restaurantId) => `servio_dev_${restaurantId}`;
const SNOOZE_KEY = "servio_push_snooze";

const safe = (fn, fallback = null) => { try { return fn(); } catch { return fallback; } };   // gizli sekme/engelli depolama: sessizce devam

export function randomSecret(bytes = 32) {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...a)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");   // base64url (32 bayt = 43 karakter)
}

export const loadDevice = (restaurantId) => safe(() => { const v = JSON.parse(localStorage.getItem(devKey(restaurantId)) || "null"); return v?.deviceId && v?.secret ? v : null; });
export const saveDevice = (restaurantId, device) => safe(() => localStorage.setItem(devKey(restaurantId), JSON.stringify(device)));
export const clearDevice = (restaurantId) => safe(() => localStorage.removeItem(devKey(restaurantId)));
export const newDevice = () => ({ deviceId: crypto.randomUUID(), secret: randomSecret(), endpoint: null });

/** "Şimdi değil" → 30 gün boyunca tekrar sorma. */
export const snoozeAsk = (days = 30) => safe(() => localStorage.setItem(SNOOZE_KEY, String(Date.now() + days * 864e5)));
export const isSnoozed = () => safe(() => Number(localStorage.getItem(SNOOZE_KEY) || 0) > Date.now(), false);
