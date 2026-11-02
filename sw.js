// Servio - Push bildirim Service Worker'ı (personel + müşteri). Kök dizinde durur (kapsam /) — /pages/ altındaki tüm sayfalar aynı SW'yi kullanır.
// Tarayıcı KAPALI/arka planda olsa bile "push" event'i işletim sistemi tarafından bu dosyaya teslim edilir.
//
// Yük (JSON): { title, body, tag, kind: "staff" | "customer", url }   — eski yük biçimi (yalnızca title/body/tag) aynen çalışır.
//   kind=staff    → varsayılan hedef /pages/personal.html, her bildirimde yeniden uyarır (renotify).
//   kind=customer → hedef payload.url (yalnızca AYNI KÖKENLİ yol; başka köken/şema yok sayılır), sessiz (renotify yok).
// pushsubscriptionchange: tarayıcı aboneliği yenilediyse sayfa bir sonraki açılışta kendini yeniden kaydeder (SW gizli anahtara erişmez).

const DEFAULT_URL = { staff: "/pages/personal.html", customer: "/" };

/** Yalnızca aynı köken: "https://evil.com/x", "//evil.com", "javascript:" gibi hedefler reddedilir (null). */
function sameOriginPath(u) {
  if (typeof u !== "string" || !u || u.startsWith("//")) return null;         // undefined/boş/protokol-göreli ("//evil.com") → geçersiz
  try {
    const url = new URL(u, self.location.origin);
    return url.origin === self.location.origin && /^https?:$/.test(url.protocol) ? url.pathname + url.search + url.hash : null;
  } catch { return null; }
}

self.addEventListener("push", (event) => {
  let data = {};
  try { if (event.data) data = event.data.json() || {}; } catch { /* düz metinse yoksay */ }
  const kind = data.kind === "customer" ? "customer" : "staff";
  const title = String(data.title || "Servio").slice(0, 80);
  const body = String(data.body || (kind === "staff" ? "Yeni bir bildiriminiz var" : "")).slice(0, 200);
  const url = sameOriginPath(data.url) || DEFAULT_URL[kind];
  const icon = kind === "customer" && typeof data.icon === "string" && /^https:\/\/[^\s]{4,500}$/.test(data.icon) ? data.icon : "/images/logo.png";   // restoran ikonu (yalnızca https); yoksa Servio
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon,
      badge: "/images/logo.png",
      tag: String(data.tag || (kind === "staff" ? "servio-notification" : "servio-customer")).slice(0, 40),
      renotify: kind === "staff",
      vibrate: kind === "staff" ? [120, 60, 120] : [80],
      data: { url, kind },
    })
  );
});

// Bildirime tıklayınca ilgili sekmeyi öne getirir, yoksa yeni sekme açar.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = sameOriginPath(event.notification.data?.url) || DEFAULT_URL[event.notification.data?.kind === "customer" ? "customer" : "staff"];
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        const c = sameOriginPath(client.url);
        if (c && c.split("#")[0] === target.split("#")[0] && "focus" in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow(target);
    })
  );
});
