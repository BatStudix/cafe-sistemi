// Canlı komuta merkezi: tek RPC (get_command_center) + gerçek zamanlı yenileme (seçici abonelikler, debounce) + 60 sn yedek.
import { i18n } from "../../i18n/i18n.js";
import { supabase } from "../../supabase/client.js";
import { formatCurrency } from "../../utils/format.js";
import { subscribeToTable } from "../../services/realtime.js";
import { getCommandCenter } from "../../services/ops.js";

const t = (k) => i18n.t(`cc.${k}`);

export function createCommandCenter({ root, staff, onNavigate, currency = "TRY" }) {
  const st = { data: null, branch: staff.branch_id || "", branches: [], timer: null, sub: false, err: null };
  const money = (v) => (v == null ? "—" : formatCurrency(v, currency));

  async function load() {
    if (!st.branches.length) st.branches = (await supabase.from("branches").select("id, name").eq("restaurant_id", staff.restaurant_id).order("name")).data || [];
    try { st.data = await getCommandCenter(staff.restaurant_id, st.branch || null); st.err = null; } catch (e) { st.err = e; }
    render();
    if (!st.sub) {
      st.sub = true;
      const refresh = () => { clearTimeout(st.timer); st.timer = setTimeout(() => { if (root.isConnected && root.offsetParent !== null) load(); }, 1200); };
      // Sadece komuta merkezini etkileyen tablolar; şubeye göre filtreli abonelik (tüm restoran akışı çekilmez).
      const f = st.branch ? `branch_id=eq.${st.branch}` : null;
      ["orders", "tables", "customer_requests", "kitchen_orders", "inventory_items"].forEach((tb) => subscribeToTable(tb, tb === "inventory_items" ? null : f, refresh));
      setInterval(() => { if (root.isConnected && root.offsetParent !== null && !document.hidden) load(); }, 60_000);
    }
  }

  const tile = (icon, label, value, { tone, sub, go } = {}) => `<button type="button" class="card" ${go ? `data-go="${go}"` : "disabled"} style="text-align:start;cursor:${go ? "pointer" : "default"};border:1.5px solid ${tone ? `var(--${tone})` : "var(--border)"};${tone ? `background:var(--${tone}-subtle)` : ""}">
      <div class="text-sm text-muted">${icon} ${label}</div><div style="font-size:26px;font-weight:700">${value}</div>${sub ? `<div class="text-faint text-sm">${sub}</div>` : ""}</button>`;

  function render() {
    if (st.err) { root.innerHTML = `<div class="card"><div class="text-muted text-sm">${t("unavailable")}</div></div>`; return; }
    const d = st.data; if (!d) return;
    const summary = [`${d.tables_occupied} ${t("occupied")}`, `${d.waiting_requests} ${t("waiting")}`, `${d.kitchen_delayed} ${t("delayed")}`, `${d.unpaid_bills} ${t("unpaid")}`, `${d.low_stock + d.out_of_stock} ${t("low")}`].join(" · ");
    const staffCount = Object.values(d.active_staff || {}).reduce((s, n) => s + n, 0);
    root.innerHTML = `<div class="flex justify-between items-center mb-2" style="flex-wrap:wrap;gap:8px"><div><b>${t("title")}</b> <span class="badge badge-success">● ${t("live")}</span><div class="text-sm text-muted" aria-live="polite">${summary}</div></div>
        ${!staff.branch_id && st.branches.length > 1 ? `<select id="cc-branch" aria-label="${t("branch")}"><option value="">${t("all_branches")}</option>${st.branches.map((b) => `<option value="${b.id}" ${b.id === st.branch ? "selected" : ""}>${b.name.replace(/</g, "&lt;")}</option>`).join("")}</select>` : ""}</div>
      <div class="grid gap-2" style="grid-template-columns:repeat(auto-fit,minmax(170px,1fr))">
        ${tile("💰", t("revenue"), money(d.revenue_today))}
        ${tile("🧾", t("orders"), d.orders_today)}
        ${tile("🍽️", t("occupied_tables"), `${d.tables_occupied}/${d.tables_total}`, { sub: `${d.tables_available} ${t("available")}${d.tables_reserved ? ` · ${d.tables_reserved} ${t("reserved")}` : ""}`, go: "floor" })}
        ${tile("🔔", t("waiting_requests"), d.waiting_requests, { tone: d.waiting_requests ? "warning" : null, go: "floor" })}
        ${tile("⏱️", t("kitchen_delays"), d.kitchen_delayed, { tone: d.kitchen_delayed ? "danger" : null, sub: d.kitchen_delayed ? `${t("oldest")}: ${d.kitchen_oldest_minutes} ${t("min")} (> ${d.kitchen_delay_minutes})` : `> ${d.kitchen_delay_minutes} ${t("min")}` })}
        ${tile("💳", t("unpaid_bills"), d.unpaid_bills, { tone: d.unpaid_bills ? "info" : null, sub: d.unpaid_bills ? money(d.unpaid_amount) : "", go: "floor" })}
        ${tile("📦", t("low_stock"), d.low_stock + d.out_of_stock, { tone: d.out_of_stock ? "danger" : d.low_stock ? "warning" : null, sub: d.out_of_stock ? `${d.out_of_stock} ${t("out")}` : "", go: "inventory" })}
        ${tile("👥", t("active_staff"), staffCount, { sub: Object.entries(d.active_staff || {}).map(([r, n]) => `${n} ${r.toLowerCase()}`).join(" · ") })}
        ${d.pending_online_orders || d.active_deliveries ? tile("🌐", t("online"), d.pending_online_orders, { tone: d.pending_online_orders ? "warning" : null, sub: `${d.active_deliveries} ${t("deliveries")}`, go: "delivery" }) : ""}
        ${d.reservations_soon ? tile("📅", t("reservations_soon"), d.reservations_soon, { go: "reservations" }) : ""}
      </div>`;
    root.querySelector("#cc-branch")?.addEventListener("change", (e) => { st.branch = e.target.value; st.sub = false; load(); });
    root.querySelectorAll("[data-go]").forEach((b) => b.addEventListener("click", () => onNavigate?.(b.dataset.go)));
  }
  return { load };
}
