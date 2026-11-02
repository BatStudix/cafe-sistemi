// Bildirim merkezi: zil + okunmamış sayacı + liste; Supabase Realtime ile anlık; ses/tarayıcı bildirimi tercihlere bağlı.
import { i18n } from "../../i18n/i18n.js";
import { escapeHtml, timeAgoMinutes } from "../../utils/format.js";
import { toast } from "../../utils/toast.js";
import { fetchNotifications, countUnread, markRead, markAllRead, subscribeNotifications, notifyUpcomingReservations } from "../../services/notifications.js";

const t = (k) => i18n.t(`notif.${k}`);
const ICON = { TABLE_NEEDS_WAITER: "🔔", BILL_REQUESTED: "🧾", TABLE_NEEDS_HELP: "💬", KITCHEN_NEW_ORDER: "👨‍🍳", ORDER_READY: "✅", ONLINE_ORDER_NEW: "🌐", PAYMENT_COMPLETED: "💳", LOW_STOCK: "📉", OUT_OF_STOCK: "⛔", RESERVATION_ARRIVING: "📅", DELIVERY_ASSIGNED: "🛵" };
export const NOTIFICATION_TYPES = Object.keys(ICON);
const PREFS_KEY = "servio_notif_prefs";

export function getNotifPrefs() {
  try { return { sound: true, browser: false, muted: [], ...(JSON.parse(localStorage.getItem(PREFS_KEY) || "{}")) }; } catch { return { sound: true, browser: false, muted: [] }; }
}
export function saveNotifPrefs(p) { try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* özel mod */ } }

// {table} {order_number} ... yer tutucuları metadata ile doldurur; bilinmeyen tür → sunucunun yedek başlığı.
export function renderNotificationText(n) {
  const tpl = i18n.t(`notif.t_${n.type}`, "");
  if (!tpl) return n.title;
  return tpl.replace(/\{(\w+)\}/g, (_, k) => (n.metadata?.[k] ?? "—"));
}

let audioCtx = null;
function beep() {
  try { audioCtx ||= new (window.AudioContext || window.webkitAudioContext)(); const o = audioCtx.createOscillator(), g = audioCtx.createGain(); o.connect(g); g.connect(audioCtx.destination); o.frequency.value = 880; g.gain.value = 0.12; o.start(); o.stop(audioCtx.currentTime + 0.16); } catch { /* ses kilitli olabilir */ }
}

export function createNotificationCenter({ staff, mount, onNavigate, pollReservations = false }) {
  let items = [], unread = 0, open = false, timer = null;
  mount.innerHTML = `<div style="position:relative;display:inline-block">
    <button class="btn btn-ghost btn-sm" id="nc-bell" aria-haspopup="dialog" aria-expanded="false" aria-label="${t("title")}" style="position:relative;font-size:18px">🔔<span id="nc-badge" class="badge badge-danger hidden" style="position:absolute;top:-4px;inset-inline-end:-4px;font-size:10px;padding:1px 5px">0</span></button>
    <div id="nc-panel" role="dialog" aria-label="${t("title")}" class="card hidden" style="position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);width:min(420px,92vw);max-height:70vh;overflow:auto;z-index:1000;box-shadow:0 0 0 100vmax rgba(0,0,0,.35),0 8px 30px rgba(0,0,0,.35)"></div></div>`;
  const $ = (s) => mount.querySelector(s);

  async function refresh() {
    try { [items, unread] = await Promise.all([fetchNotifications(staff.id, { limit: 30 }), countUnread(staff.id)]); } catch { return; }
    const badge = $("#nc-badge"); badge.textContent = unread > 99 ? "99+" : unread; badge.classList.toggle("hidden", !unread);
    if (open) paint();
  }
  function paint() {
    const p = $("#nc-panel");
    p.innerHTML = `<div class="flex justify-between items-center mb-2"><b>${t("title")}</b><button class="btn btn-ghost btn-sm" id="nc-all" ${unread ? "" : "disabled"}>${t("mark_all")}</button></div>
      ${items.length ? items.map((n) => `<div role="button" tabindex="0" data-nid="${n.id}" class="flex gap-2 items-start" style="padding:8px 6px;border-bottom:1px solid var(--border);cursor:pointer;${n.is_read ? "opacity:.6" : "font-weight:600"}">
        <span style="font-size:18px">${ICON[n.type] || "🔔"}</span><div style="flex:1"><div>${escapeHtml(renderNotificationText(n))}</div><div class="text-faint text-sm" style="font-weight:400">${timeAgoMinutes(n.created_at)} ${t("min_ago")}</div></div>${n.is_read ? "" : `<span style="width:8px;height:8px;border-radius:50%;background:var(--brand);margin-top:6px"></span>`}</div>`).join("") : `<div class="empty-state"><div>${t("none")}</div></div>`}`;
    $("#nc-all")?.addEventListener("click", async () => { try { await markAllRead(staff.id); } catch { /* ağ */ } refresh(); });
    p.querySelectorAll("[data-nid]").forEach((row) => { const go = async () => { const n = items.find((x) => x.id === row.dataset.nid); if (!n.is_read) { try { await markRead([n.id]); } catch { /* ağ */ } } close(); refresh(); onNavigate?.(n); }; row.addEventListener("click", go); row.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); }); });
  }
  function toggle() { open ? close() : (open = true, $("#nc-panel").classList.remove("hidden"), $("#nc-bell").setAttribute("aria-expanded", "true"), paint(), refresh()); }
  function close() { open = false; $("#nc-panel").classList.add("hidden"); $("#nc-bell").setAttribute("aria-expanded", "false"); }
  $("#nc-bell").addEventListener("click", toggle);
  document.addEventListener("click", (e) => { if (open && !mount.contains(e.target)) close(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && open) { close(); $("#nc-bell").focus(); } });

  subscribeNotifications(staff.id, (payload) => {
    if (payload.eventType === "INSERT") {
      const n = payload.new, prefs = getNotifPrefs();
      if (!prefs.muted.includes(n.type)) {
        toast(`${ICON[n.type] || "🔔"} ${renderNotificationText(n)}`, "info", 5000);
        if (prefs.sound) beep();
        if (prefs.browser && document.hidden && window.Notification?.permission === "granted") { try { new Notification("Servio", { body: renderNotificationText(n), tag: n.id }); } catch { /* desteklenmiyor */ } }
      }
    }
    refresh();
  });
  refresh();
  if (pollReservations) { const tick = () => notifyUpcomingReservations(staff.restaurant_id).catch(() => {}); tick(); timer = setInterval(() => { if (!document.hidden) tick(); }, 60_000); }
  return { refresh, destroy() { clearInterval(timer); } };
}
