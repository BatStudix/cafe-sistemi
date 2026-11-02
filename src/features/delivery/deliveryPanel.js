// Teslimat panosu (personel) ve "Teslimatlarım" (kurye) + online sipariş ayarları. Rol filtreleme sunucuda (get_delivery_board):
// kurye SADECE kendine atananları görür. Üçüncü taraf entegrasyonu YOK (mimari hazır: provider/external_ref/delivery_events).
import { copyText } from "../../utils/clipboard.js";
import { i18n } from "../../i18n/i18n.js";
import { supabase } from "../../supabase/client.js";
import { escapeHtml, formatCurrency, formatTime } from "../../utils/format.js";
import { serverErrorMessage } from "../../utils/serverErrors.js";
import { subscribeToTable } from "../../services/realtime.js";
import * as D from "../../services/delivery.js";

const t = (k) => i18n.t(`del.${k}`);
const BADGE = { RECEIVED: "badge-warning", CONFIRMED: "badge-info", PREPARING: "badge-info", READY: "badge-success", PICKED_UP: "badge-neutral", OUT_FOR_DELIVERY: "badge-info", DELIVERED: "badge-neutral", CANCELLED: "badge-danger" };
const TYPE_ICON = { DELIVERY: "🛵", PICKUP: "🛍️", TAKEAWAY: "🥡" };

export function createDeliveryPanel({ root, staff, ui, currency = "TRY", withSettings = true }) {
  const isDriver = staff.role === "DRIVER";
  const st = { branch: staff.branch_id || "", branches: [], rows: [], drivers: [], slug: null, subscribed: false, ready: false, timer: null, showDone: false };
  const money = (v) => formatCurrency(v, currency);
  const fail = (e) => ui.toastError(serverErrorMessage(e));

  async function init() {
    const [{ data: br }, { data: rest }] = await Promise.all([supabase.from("branches").select("id, name").eq("restaurant_id", staff.restaurant_id).order("name"), supabase.from("restaurants").select("slug").eq("id", staff.restaurant_id).maybeSingle()]);
    st.branches = br || []; st.slug = rest?.slug || null;
    if (!st.branch) st.branch = st.branches[0]?.id || "";
    st.ready = true;
  }

  async function load() {
    if (!st.ready) await init();
    if (!st.branch) { root.innerHTML = `<div class="empty-state">${t("no_branch")}</div>`; return; }
    try {
      [st.rows, st.drivers] = await Promise.all([D.getDeliveryBoard(st.branch, !st.showDone), isDriver ? [] : D.listDrivers(st.branch).catch(() => [])]);
      render();
    } catch (e) { root.innerHTML = `<div class="empty-state">${serverErrorMessage(e)}</div>`; }
    if (!st.subscribed) {
      st.subscribed = true;
      const refresh = () => { clearTimeout(st.timer); st.timer = setTimeout(() => { if (root.isConnected && root.offsetParent !== null) load(); }, 400); };
      subscribeToTable("deliveries", `branch_id=eq.${st.branch}`, refresh); subscribeToTable("orders", `branch_id=eq.${st.branch}`, refresh);
      setInterval(() => { if (root.isConnected && root.offsetParent !== null && !document.hidden) load(); }, 30000);
    }
  }

  const mapsLink = (a) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(a)}`;

  function card(d) {
    const pendingOnline = d.source === "ONLINE" && d.order_status === "PENDING";
    const btn = (a, label, cls = "btn-secondary", extra = "") => `<button class="btn ${cls} btn-sm" data-da="${a}" data-id="${d.delivery_id}" data-oid="${d.order_id}" ${extra}>${label}</button>`;
    let acts = "";
    if (isDriver) {
      if (d.status === "READY") acts = btn("out", t("out_for_delivery"), "btn-primary");
      if (d.status === "OUT_FOR_DELIVERY") acts = btn("delivered", t("delivered"), "btn-primary");
    } else if (pendingOnline) acts = btn("confirm", t("confirm"), "btn-primary") + btn("reject", t("reject"), "btn-danger");
    else {
      if (d.status === "READY") acts = d.order_type === "DELIVERY" ? btn("out", t("out_for_delivery"), "btn-primary", d.driver_id ? "" : "disabled title=\"" + t("driver_first") + "\"") : btn("pickedup", t("picked_up"), "btn-primary");
      if (d.status === "OUT_FOR_DELIVERY") acts = btn("delivered", t("delivered"), "btn-primary");
      if (!["DELIVERED", "PICKED_UP", "CANCELLED"].includes(d.status)) acts += btn("cancel", i18n.t("common.cancel"), "btn-ghost");
    }
    return `<div class="card mt-2"><div class="flex justify-between items-start" style="flex-wrap:wrap;gap:8px">
      <div style="min-width:220px"><b>#${d.order_number}</b> ${TYPE_ICON[d.order_type]} ${t("type_" + d.order_type.toLowerCase())} <span class="badge ${BADGE[d.status]}">${t("st_" + d.status.toLowerCase())}</span> ${d.source === "ONLINE" ? `<span class="badge badge-neutral">🌐</span>` : ""}
        ${pendingOnline ? `<span class="badge badge-warning">${t("awaiting")}</span>` : ""}
        <div class="mt-1"><b>${escapeHtml(d.customer_name || "—")}</b> ${d.customer_phone ? `· <a href="tel:${escapeHtml(d.customer_phone)}">${escapeHtml(d.customer_phone)}</a>` : ""}</div>
        ${d.delivery_address ? `<div class="text-sm">📍 <a href="${mapsLink(d.delivery_address)}" target="_blank" rel="noopener">${escapeHtml(d.delivery_address)}</a></div>` : ""}
        ${d.delivery_notes ? `<div class="text-sm text-faint">📝 ${escapeHtml(d.delivery_notes)}</div>` : ""}
        ${d.pickup_at ? `<div class="text-sm">⏰ ${t("pickup_at")}: <b>${formatTime(d.pickup_at)}</b></div>` : ""}
        <div class="text-sm text-muted mt-1">${escapeHtml(d.items || "")}</div></div>
      <div style="text-align:end"><div>${t("total")}: <b>${money(Number(d.total) - Number(d.discount_total))}</b></div>
        <div class="text-sm" style="color:var(--${Number(d.remaining) > 0 ? "danger" : "success"})">${Number(d.remaining) > 0 ? `${t("collect")}: <b>${money(d.remaining)}</b>` : t("paid")}</div></div></div>
      ${!isDriver && d.order_type === "DELIVERY" && !["DELIVERED", "CANCELLED"].includes(d.status) ? `<div class="flex gap-2 mt-2" style="align-items:center"><label class="text-sm" for="drv-${d.delivery_id}">🛵 ${t("driver")}</label><select id="drv-${d.delivery_id}" data-drv="${d.delivery_id}" ${d.status === "PICKED_UP" ? "disabled" : ""}><option value="">${t("unassigned")}</option>${st.drivers.map((x) => `<option value="${x.staff_id}" ${x.staff_id === d.driver_id ? "selected" : ""}>${escapeHtml(x.name)}</option>`).join("")}</select></div>` : (d.driver_name && !isDriver ? `<div class="text-sm mt-1">🛵 ${escapeHtml(d.driver_name)}</div>` : "")}
      <div class="flex gap-2 mt-2" style="flex-wrap:wrap">${acts}</div></div>`;
  }

  function render() {
    const groups = isDriver ? [["out_for_delivery", ["READY", "OUT_FOR_DELIVERY"]], ["done", ["DELIVERED", "CANCELLED"]]]
      : [["new_orders", null], ["in_kitchen", ["RECEIVED", "CONFIRMED", "PREPARING"]], ["ready", ["READY"]], ["out_for_delivery", ["OUT_FOR_DELIVERY"]], ["done", ["PICKED_UP", "DELIVERED", "CANCELLED"]]];
    const pending = st.rows.filter((d) => d.source === "ONLINE" && d.order_status === "PENDING" && d.status !== "CANCELLED");
    const bucket = (g, list) => g === "new_orders" ? pending : list ? st.rows.filter((d) => list.includes(d.status) && !pending.includes(d)) : [];
    root.innerHTML = `
      <div class="flex justify-between items-center mb-3" style="flex-wrap:wrap;gap:8px"><h3>${isDriver ? t("my_deliveries") : t("title")}</h3>
        <div class="flex gap-2" style="align-items:center">${!staff.branch_id && st.branches.length > 1 && !isDriver ? `<select id="dl-branch" aria-label="${t("branch")}">${st.branches.map((b) => `<option value="${b.id}" ${b.id === st.branch ? "selected" : ""}>${escapeHtml(b.name)}</option>`).join("")}</select>` : ""}
          <label class="text-sm flex items-center gap-1"><input type="checkbox" id="dl-done" ${st.showDone ? "checked" : ""}> ${t("show_done")}</label><button class="btn btn-secondary btn-sm" id="dl-refresh" aria-label="${i18n.t('pages.waiter.refresh')}">↻</button></div></div>
      ${!isDriver && withSettings ? `<details class="card mb-3" id="dl-settings"><summary style="cursor:pointer"><b>🌐 ${t("online_settings")}</b></summary><div id="dl-settings-body" class="mt-2">${i18n.t("common.loading")}</div></details>` : ""}
      ${groups.map(([g, list]) => { const rows = bucket(g, list); if (!rows.length && (g === "done" && !st.showDone)) return ""; return `<h4 class="mt-3">${t("g_" + g)} <span class="text-faint">(${rows.length})</span></h4>${rows.map(card).join("") || `<div class="text-faint text-sm">—</div>`}`; }).join("") || `<div class="empty-state"><div class="icon">🛵</div><div>${t("none")}</div></div>`}`;
    root.querySelector("#dl-branch")?.addEventListener("change", (e) => { st.branch = e.target.value; st.subscribed = false; load(); });
    root.querySelector("#dl-done").addEventListener("change", (e) => { st.showDone = e.target.checked; load(); });
    root.querySelector("#dl-refresh").addEventListener("click", load);
    root.querySelectorAll("[data-da]").forEach((b) => b.addEventListener("click", () => act(b)));
    root.querySelectorAll("[data-drv]").forEach((s) => s.addEventListener("change", async () => { try { await D.assignDriver(s.dataset.drv, s.value || null); ui.toastSuccess(t("saved")); load(); } catch (e) { fail(e); load(); } }));
    root.querySelector("#dl-settings")?.addEventListener("toggle", (e) => { if (e.target.open) renderSettings(); }, { once: true });
  }

  async function act(b) {
    const { da: a, id, oid } = { da: b.dataset.da, id: b.dataset.id, oid: b.dataset.oid };
    b.disabled = true;
    try {
      if (a === "confirm") await D.confirmOnlineOrder(oid);
      else if (a === "reject") { const r = await ui.promptDialog(t("reject_reason"), { inputType: "text" }); if (r === null) { b.disabled = false; return; } await D.rejectOnlineOrder(oid, r); }
      else if (a === "out") await D.setDeliveryStatus(id, "OUT_FOR_DELIVERY");
      else if (a === "delivered") await D.setDeliveryStatus(id, "DELIVERED");
      else if (a === "pickedup") await D.setDeliveryStatus(id, "PICKED_UP");
      else if (a === "cancel") { if (!(await ui.confirmDialog(t("cancel_confirm"), { danger: true }))) { b.disabled = false; return; } await D.setDeliveryStatus(id, "CANCELLED", "cancelled by staff"); }
      ui.toastSuccess(t("saved")); load();
    } catch (e) { b.disabled = false; fail(e); }
  }

  async function renderSettings() {
    const box = root.querySelector("#dl-settings-body"); if (!box) return;
    try {
      const s = await D.fetchOnlineSettings(staff.restaurant_id);
      const link = st.slug ? D.publicOrderUrl(st.slug) : null;
      box.innerHTML = `
        <label class="flex items-center gap-2"><input type="checkbox" id="os-enabled" ${s.online_ordering_enabled ? "checked" : ""}> <b>${t("enable_online")}</b></label>
        <div class="flex gap-3 mt-2" style="flex-wrap:wrap">${["TAKEAWAY", "PICKUP", "DELIVERY"].map((k) => `<label class="flex items-center gap-1"><input type="checkbox" data-ot="${k}" ${s.online_order_types.includes(k) ? "checked" : ""}> ${t("type_" + k.toLowerCase())}</label>`).join("")}</div>
        <div class="flex gap-2 mt-2" style="flex-wrap:wrap"><div class="field"><label for="os-min">${t("min_order")}</label><input id="os-min" type="number" min="0" step="0.01" value="${s.online_min_order}" style="width:120px"></div><div class="field"><label for="os-lead">${t("lead_minutes")}</label><input id="os-lead" type="number" min="0" max="240" value="${s.online_pickup_lead_minutes}" style="width:110px"></div></div>
        <label class="flex items-center gap-2 mt-2"><input type="checkbox" id="os-auto" ${s.online_auto_confirm ? "checked" : ""}> ${t("auto_confirm")}</label>
        <label class="flex items-center gap-2 mt-1"><input type="checkbox" id="os-res" ${s.online_reservations_enabled ? "checked" : ""}> ${t("enable_reservations")}</label>
        ${link ? `<div class="mt-2 text-sm">${t("public_link")}: <a href="${link}" target="_blank" rel="noopener">${escapeHtml(link)}</a> <button class="btn btn-ghost btn-sm" id="os-copy">${t("copy")}</button><div class="text-faint">${t("link_hint")}</div></div>` : ""}
        <p class="text-faint text-sm mt-2">${t("online_limits")}</p><button class="btn btn-primary btn-sm mt-2" id="os-save">${i18n.t("common.save")}</button>`;
      box.querySelector("#os-copy")?.addEventListener("click", async () => { try { await copyText(link); ui.toastSuccess(t("copied")); } catch { ui.toastError(link); } });
      box.querySelector("#os-save").addEventListener("click", async (ev) => {
        const types = [...box.querySelectorAll("[data-ot]:checked")].map((x) => x.dataset.ot);
        if (box.querySelector("#os-enabled").checked && !types.length) return ui.toastError(t("pick_type"));
        ev.currentTarget.disabled = true;
        try { await D.saveOnlineSettings(staff.restaurant_id, { online_ordering_enabled: box.querySelector("#os-enabled").checked, online_order_types: types, online_min_order: box.querySelector("#os-min").value, online_auto_confirm: box.querySelector("#os-auto").checked, online_pickup_lead_minutes: box.querySelector("#os-lead").value, online_reservations_enabled: box.querySelector("#os-res").checked }); ui.toastSuccess(t("saved")); }
        catch (e) { fail(e); }
        ev.currentTarget.disabled = false;
      });
    } catch (e) { box.textContent = serverErrorMessage(e); }
  }

  return { load };
}
