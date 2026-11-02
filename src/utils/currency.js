// USD -> TRY canlı döviz kuru. Ücretsiz, API anahtarı gerektirmeyen Frankfurter
// (Avrupa Merkez Bankası verisiyle çalışan) servisi kullanılır. Sonuç, gereksiz
// istekleri önlemek için 6 saat localStorage'da önbelleğe alınır. Ağ hatası
// durumunda makul bir yedek (fallback) kur kullanılır.

const RATE_CACHE_KEY = "bc_usd_try_rate";
const RATE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const FALLBACK_USD_TRY_RATE = 42;

export async function getUsdToTryRate() {
  try {
    const cached = JSON.parse(localStorage.getItem(RATE_CACHE_KEY) || "null");
    if (cached && Date.now() - cached.ts < RATE_CACHE_TTL_MS && cached.rate > 0) {
      return cached.rate;
    }
  } catch {
    // localStorage okunamazsa (gizli sekme vb.) sessizce devam et
  }

  try {
    const res = await fetch("https://api.frankfurter.app/latest?from=USD&to=TRY");
    if (!res.ok) throw new Error("Kur servisi yanıt vermedi");
    const data = await res.json();
    const rate = data?.rates?.TRY;
    if (!rate) throw new Error("Kur verisi bulunamadı");
    try {
      localStorage.setItem(RATE_CACHE_KEY, JSON.stringify({ rate, ts: Date.now() }));
    } catch {
      // yazılamazsa önemli değil, bir sonraki sefer tekrar denenir
    }
    return rate;
  } catch (err) {
    console.warn("USD/TRY kuru alınamadı, yedek kur kullanılıyor:", err.message);
    return FALLBACK_USD_TRY_RATE;
  }
}

// locale "tr" ise güncel kurla TL'ye çevirip biçimlendirir, aksi halde USD gösterir.
export async function formatPlanPrice(usdAmount, locale) {
  if (locale === "tr") {
    const rate = await getUsdToTryRate();
    const tryAmount = Math.round(usdAmount * rate);
    return `₺${tryAmount.toLocaleString("tr-TR")}`;
  }
  return `$${usdAmount}`;
}
