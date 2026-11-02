// Basit localStorage tabanlı cache — az değişen referans verileri için
// (salonlar, menü yapısı). "Sık değişen operasyonel veriler" (masa durumu,
// siparişler, müşteri istekleri) buraya KONULMAZ — onlar zaten realtime
// abonelikleriyle (subscribeTables, subscribeOrders...) her zaman güncel
// tutulur; onları cache'lemek yanlış/eski verinin gösterilmesine yol açar.
//
// Kullanım: cached("salons:<branchId>", 60_000, () => fetchSalons(...))
// Bir yazma (create/update/delete) işleminden sonra ilgili anahtar/prefix
// invalidateCache(...) ile hemen silinir — böylece bir sonraki okuma taze
// veri getirir, süresi dolmasını beklemez.
const PREFIX = "bc_cache_";

function readRaw(key) {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeRaw(key, data) {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify({ data, savedAt: Date.now() }));
  } catch {
    // localStorage dolu/erişilemez olabilir (gizli sekme vb.) — cache olmadan devam et.
  }
}

// fetcher sadece cache boşsa veya süresi dolmuşsa çağrılır.
export async function cached(key, maxAgeMs, fetcher) {
  const hit = readRaw(key);
  if (hit && Date.now() - hit.savedAt < maxAgeMs) return hit.data;
  const data = await fetcher();
  writeRaw(key, data);
  return data;
}

// Tek bir anahtarı veya (prefix verilirse) o prefix'le başlayan tüm anahtarları siler.
export function invalidateCache(keyOrPrefix) {
  try {
    const full = PREFIX + keyOrPrefix;
    Object.keys(localStorage)
      .filter((k) => k === full || k.startsWith(full))
      .forEach((k) => localStorage.removeItem(k));
  } catch {
    // yok say
  }
}
