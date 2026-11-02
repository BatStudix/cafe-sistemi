// Bağlantı durumu: ONLINE / RECONNECTING / OFFLINE. tarayıcı olayları + sunucuya hafif kalp atışı (zaman aşımlı).
// Kural: OFFLINE iken ÖDEME ve mutfak durum değişikliği yapılmaz (güvenli değil); sipariş girişi kuyruğa alınabilir (idempotent).
export function isNetworkError(err) {
  const m = String(err?.message || err || "");
  return /failed to fetch|networkerror|load failed|network request failed|timeout|aborted/i.test(m);
}

export function createConnectionMonitor({ ping, intervalMs = 15000, timeoutMs = 5000, onChange } = {}) {
  let state = navigator.onLine ? "ONLINE" : "OFFLINE", failures = 0, timer = null;
  const set = (s) => { if (s !== state) { state = s; onChange?.(state); } };
  async function check() {
    if (!navigator.onLine) { failures = 2; return set("OFFLINE"); }
    try {
      await Promise.race([ping(), new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), timeoutMs))]);
      failures = 0; set("ONLINE");
    } catch {
      failures += 1; set(failures >= 2 ? "OFFLINE" : "RECONNECTING");
      if (failures < 2) setTimeout(check, 2500); // hızlı ikinci deneme: geçici kesinti ile gerçek kopukluğu ayırır
    }
  }
  window.addEventListener("online", () => { set("RECONNECTING"); check(); });
  window.addEventListener("offline", () => { failures = 2; set("OFFLINE"); });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) check(); });
  timer = setInterval(check, intervalMs);
  check();
  return { get state() { return state; }, isOnline: () => state === "ONLINE", check, destroy() { clearInterval(timer); } };
}

// Sabit bir durum rozeti (erişilebilir, canlı bölge).
export function mountConnectionBadge(root, monitor, { labels, pending = () => 0 } = {}) {
  const el = document.createElement("div");
  el.setAttribute("role", "status"); el.setAttribute("aria-live", "polite");
  el.style.cssText = "position:fixed;top:8px;inset-inline-start:50%;transform:translateX(-50%);z-index:9000;padding:4px 12px;border-radius:999px;font-size:12px;font-weight:700;color:#fff;box-shadow:0 2px 8px rgba(0,0,0,.3)";
  root.appendChild(el);
  const COLORS = { ONLINE: "#3f9d6b", RECONNECTING: "#e0a030", OFFLINE: "#d9534f" };
  const paint = () => {
    const s = monitor.state, n = pending();
    el.textContent = `${s === "ONLINE" ? "●" : s === "RECONNECTING" ? "◐" : "○"} ${labels[s]}${n ? ` · ${n} ${labels.pending}` : ""}`;
    el.style.background = COLORS[s]; el.style.display = s === "ONLINE" && !n ? "none" : "block"; // çevrimiçiyken rahatsız etmez
  };
  paint();
  return { paint };
}
