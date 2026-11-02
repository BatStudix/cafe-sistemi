// Personel (garson/kasiyer/mutfak/yönetici) hesapları gerçek e-posta ile
// oluşturulmaz — sadece kullanıcı adı + şifre yeterlidir. Supabase Auth
// e-posta zorunlu kıldığı için, kullanıcı adı sabit bir iç alan adıyla
// birleştirilip "sahte" ama geçerli bir e-posta olarak kullanılır.
//
// Kullanıcı adları RESTORANA ÖZEL benzersizdir (global değil) — iki farklı
// restoran aynı "ahmet" kullanıcı adını rahatça kullanabilir. Bunun için
// restoran slug'ı e-posta alan adının bir parçası olarak eklenir:
//   ahmet@zoom-cafe.staff.servio.internal
//
// Cihaz, hangi restorana ait olduğunu login.html/map.html/personal.html gibi
// sayfalara eklenen ?r=<slug> parametresinden öğrenir ve localStorage'a
// kaydeder — bir kez açıldıktan sonra bir daha parametreye gerek kalmaz
// (bkz. resolveRestaurantSlug). invite-staff Edge Function'da AYNI mantık
// birebir tekrarlanır — ikisi senkron tutulmalıdır.
//
// Geriye dönük uyumluluk: bu özellik eklenmeden ÖNCE oluşturulmuş personel
// hesapları restoran slug'ı OLMADAN (ahmet@staff.servio.internal) kaydedildi.
// Giriş ekranları önce yeni (restorana özel) formatı, o başarısız olursa eski
// (genel) formatı dener — bkz. usernameToAuthEmailCandidates.
const STAFF_EMAIL_DOMAIN = "staff.servio.internal";
const SLUG_STORAGE_KEY = "bc_restaurant_slug";

export function sanitizeUsername(raw) {
  return String(raw || "").trim().toLowerCase().replace(/[^a-z0-9._-]/g, "");
}

// URL'den (?r=<slug>) restoran slug'ını okur ve cihaza kalıcı olarak kaydeder.
// URL'de yoksa daha önce bu cihazda kaydedilmiş slug'ı döner (varsa).
export function resolveRestaurantSlug() {
  try {
    const fromUrl = new URLSearchParams(window.location.search).get("r");
    if (fromUrl) {
      const clean = sanitizeUsername(fromUrl);
      if (clean) localStorage.setItem(SLUG_STORAGE_KEY, clean);
      return clean || null;
    }
    return localStorage.getItem(SLUG_STORAGE_KEY) || null;
  } catch {
    return null;
  }
}

// Yeni (restorana özel) formatta e-posta üretir. restaurantSlug yoksa eski
// (genel) formata düşer — bkz. modül başındaki not.
export function usernameToAuthEmail(username, restaurantSlug) {
  const user = sanitizeUsername(username);
  if (!restaurantSlug) return `${user}@${STAFF_EMAIL_DOMAIN}`;
  return `${user}@${sanitizeUsername(restaurantSlug)}.${STAFF_EMAIL_DOMAIN}`;
}

// Girişte denenecek e-posta adaylarını sırayla döner: önce restorana özel
// (biliniyorsa), sonra eski genel format (geriye dönük uyumluluk için).
export function usernameToAuthEmailCandidates(username, restaurantSlug) {
  const candidates = [];
  if (restaurantSlug) candidates.push(usernameToAuthEmail(username, restaurantSlug));
  candidates.push(usernameToAuthEmail(username, null));
  return candidates;
}

export function isStaffAuthEmail(email) {
  const e = String(email || "").toLowerCase();
  return e.endsWith(`@${STAFF_EMAIL_DOMAIN}`) || e.endsWith(`.${STAFF_EMAIL_DOMAIN}`);
}
