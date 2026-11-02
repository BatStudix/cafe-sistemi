// Müşteri CRM'i + sadakat programı ayarları. Kişisel veri asgari; istatistik/puan sunucudan (yazılamaz).
import { i18n } from "../../i18n/i18n.js";
import { escapeHtml, debounce, formatCurrency, formatDate, formatTime } from "../../utils/format.js";
import { serverErrorMessage } from "../../utils/serverErrors.js";
import * as C from "../../services/customers.js";

const t = (k) => i18n.t(`crm.${k}`);
const initials = (name) => (name || "?").trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() || "").join("") || "?";
const SORTS = ["last_visit_at", "total_spent", "total_orders", "loyalty_points", "name"];

export function createCustomersPanel({ root, staff, ui, currency = "TRY" }) {
  const st = { tab: "customers", search: "", sort: "last_visit_at", page: 0 };
  const money = (v) => formatCurrency(v, currency);
  const mb = () => document.getElementById("modal-body");
  const body = () => document.getElementById("crm-content");
  const fail = (e) => ui.toastError(serverErrorMessage(e));
  const empty = (m) => `<div class="empty-state"><div class="icon">👥</div><div>${m}</div></div>`;

  async function load() {
    root.innerHTML = `
      <div class="flex justify-between items-center mb-3"><h3>${t("title")}</h3><div id="crm-actions"></div></div>
      <div class="salon-tabs" role="tablist">${["customers", "loyalty"].map((k) => `<button class="salon-tab ${st.tab === k ? "active" : ""}" role="tab" aria-selected="${st.tab === k}" data-crm-tab="${k}">${t("tab_" + k)}</button>`).join("")}</div>
      <div id="crm-content" aria-live="polite"><div class="empty-state">${i18n.t("common.loading")}</div></div>`;
    root.querySelectorAll("[data-crm-tab]").forEach((b) => b.addEventListener("click", () => { st.tab = b.dataset.crmTab; load(); }));
    try { await (st.tab === "customers" ? renderList() : renderLoyalty()); } catch (e) { body().innerHTML = empty(serverErrorMessage(e)); }
  }

  async function renderList() {
    document.getElementById("crm-actions").innerHTML = `<button class="btn btn-primary" id="crm-add">+ ${t("add")}</button>`;
    document.getElementById("crm-add").addEventListener("click", () => addModal());
    const { customers, total, pageSize } = await C.fetchCustomers(staff.restaurant_id, { search: st.search, sort: st.sort, page: st.page });
    body().innerHTML = `
      <div class="flex gap-2 mb-3" style="flex-wrap:wrap;align-items:center">
        <input type="search" id="crm-search" value="${escapeHtml(st.search)}" placeholder="${t("search_ph")}" aria-label="${t("search_ph")}" style="flex:1;min-width:200px;max-width:320px;min-height:44px;font-size:16px">
        <select id="crm-sort" aria-label="${t("sort")}" style="min-height:44px;font-size:15px">${SORTS.map((s) => `<option value="${s}" ${st.sort === s ? "selected" : ""}>${t("sort_" + s)}</option>`).join("")}</select></div>
      ${customers.length ? `<div class="table-wrap"><table><thead><tr><th>${t("name")}</th><th>${t("orders")}</th><th>${t("spent")}</th><th>${t("avg")}</th><th>${t("visits")}</th><th>${t("last_visit")}</th><th>${t("points")}</th></tr></thead><tbody>
        ${customers.map((c) => `<tr style="cursor:pointer" tabindex="0" data-cid="${c.id}"><td><div class="flex items-center gap-2"><span class="cx-avatar">${initials(c.full_name)}</span><div><b>${escapeHtml(c.full_name || t("no_name"))}</b>${c.phone ? `<div class="text-faint text-sm">${escapeHtml(c.phone)}</div>` : ""}</div></div></td><td>${c.total_orders}</td><td>${money(c.total_spent)}</td><td>${c.avg_order_value != null ? money(c.avg_order_value) : "—"}</td><td>${c.visit_count}</td><td>${c.last_visit_at ? formatDate(c.last_visit_at) : "—"}</td><td>${c.loyalty_points}</td></tr>`).join("")}</tbody></table></div>
        <div class="flex justify-between items-center mt-3"><span class="text-faint text-sm">${total} ${t("records")}</span><span class="flex gap-2 items-center"><button class="btn btn-secondary btn-sm" ${st.page <= 0 ? "disabled" : ""} data-cp="${st.page - 1}" aria-label="${i18n.t('common.back')}">‹</button><span class="text-sm">${st.page + 1} / ${Math.max(1, Math.ceil(total / pageSize))}</span><button class="btn btn-secondary btn-sm" ${(st.page + 1) * pageSize >= total ? "disabled" : ""} data-cp="${st.page + 1}" aria-label="${i18n.t('common.next')}">›</button></span></div>` : empty(t("none"))}
      <p class="text-faint text-sm mt-3">${t("privacy_note")}</p>`;
    const s = document.getElementById("crm-search");
    s.addEventListener("input", debounce(() => { st.search = s.value.trim(); st.page = 0; renderList().then(() => document.getElementById("crm-search")?.focus()).catch(fail); }, 350));
    document.getElementById("crm-sort").addEventListener("change", (e) => { st.sort = e.target.value; st.page = 0; load(); });
    body().querySelectorAll("[data-cp]").forEach((b) => b.addEventListener("click", () => { st.page = Number(b.dataset.cp); load(); }));
    body().querySelectorAll("[data-cid]").forEach((r) => { const open = () => detail(r.dataset.cid); r.addEventListener("click", open); r.addEventListener("keydown", (e) => { if (e.key === "Enter") open(); }); });
  }

  function addModal() {
    ui.openModal(t("add"), `
      <div class="field"><label for="c-name">${t("name")}</label><input id="c-name" maxlength="120"></div>
      <div class="field mt-2"><label for="c-phone">${t("phone")}</label><input id="c-phone" type="tel" maxlength="40"></div>
      <div class="field mt-2"><label for="c-email">${t("email")} <span class="text-faint">(${t("optional")})</span></label><input id="c-email" type="email"></div>
      <p class="text-faint text-sm mt-2">${t("minimal_note")}</p><button class="btn btn-primary btn-block mt-3" id="c-save">${i18n.t("common.save")}</button>`);
    mb().querySelector("#c-save").addEventListener("click", async (ev) => {
      ev.currentTarget.disabled = true;
      try { await C.findOrCreateCustomer(staff.restaurant_id, { name: mb().querySelector("#c-name").value, phone: mb().querySelector("#c-phone").value, email: mb().querySelector("#c-email").value }); ui.toastSuccess(t("saved")); ui.closeModal(); load(); }
      catch (e) { ev.currentTarget.disabled = false; fail(e); }
    });
  }

  async function detail(id) {
    let s, l, tx;
    try { [s, l, tx] = await Promise.all([C.getCustomerSummary(id), C.getCustomerLoyalty(id), C.fetchLoyaltyTransactions(id, 0, 8)]); } catch (e) { return fail(e); }
    ui.openModal(s.name || t("no_name"), `
      <div class="rp-smalls" style="margin:0 0 4px">
        ${[["orders", s.total_orders], ["spent", money(s.total_spent)], ["avg", s.avg_order_value != null ? money(s.avg_order_value) : "—"], ["visits", s.visit_count], ["last_visit", s.last_visit_at ? formatDate(s.last_visit_at) : "—"]].map(([k, v]) => `<div class="rp-small"><span>${t(k)}</span><b>${v}</b></div>`).join("")}</div>
      <div class="card mt-2"><b>${t("favorites")}</b><div class="text-sm">${s.favorites.length ? s.favorites.map((f) => `${escapeHtml(f.name)} ×${f.qty}`).join(" · ") : "—"}</div></div>
      ${l.active || l.points > 0 ? `<div class="card mt-2"><div class="flex justify-between"><b>${t("loyalty")}</b><span class="badge badge-info">${l.tier ? escapeHtml(l.tier) : t("no_tier")}</span></div>
        <div>${t("points")}: <b>${l.points}</b> · ${t("lifetime")}: ${l.lifetime_points}${l.next_tier ? ` · ${t("next_tier")}: ${escapeHtml(l.next_tier)} (${l.points_to_next_tier})` : ""}</div>
        ${l.redeem_points ? `<div class="text-faint text-sm">${l.redeem_points} ${t("points")} = ${money(l.redeem_value)} · ${l.redeemable_blocks} ${t("rewards_available")}</div>` : ""}</div>` : ""}
      <div class="mt-2"><b>${t("history")}</b>${tx.rows.length ? tx.rows.map((r) => `<div class="flex justify-between text-sm mt-1"><span>${formatDate(r.created_at)} ${formatTime(r.created_at)} · ${t("tx_" + r.type.toLowerCase())}${r.reason ? ` <span class="text-faint">(${escapeHtml(r.reason)})</span>` : ""}</span><b style="color:var(--${r.points < 0 ? "danger" : "success"})">${r.points > 0 ? "+" : ""}${r.points}</b></div>`).join("") : `<div class="text-faint text-sm">—</div>`}</div>
      <hr class="mt-3">
      <div class="field mt-2"><label for="d-name">${t("name")}</label><input id="d-name" value="${escapeHtml(s.name || "")}" maxlength="120"></div>
      <div class="flex gap-2 mt-2"><div class="field" style="flex:1"><label for="d-phone">${t("phone")}</label><input id="d-phone" value="${escapeHtml(s.phone || "")}" type="tel"></div><div class="field" style="flex:1"><label for="d-email">${t("email")}</label><input id="d-email" value="${escapeHtml(s.email || "")}" type="email"></div></div>
      <div class="field mt-2"><label for="d-notes">${t("notes")}</label><textarea id="d-notes" maxlength="1000">${escapeHtml(s.notes || "")}</textarea></div>
      <label class="flex items-center gap-2 mt-2"><input type="checkbox" id="d-consent" ${s.marketing_consent ? "checked" : ""}> ${t("marketing_consent")}</label>
      <div class="flex gap-2 mt-3" style="flex-wrap:wrap"><button class="btn btn-primary" id="d-save">${i18n.t("common.save")}</button><button class="btn btn-secondary" id="d-adjust">${t("adjust_points")}</button><button class="btn btn-danger" id="d-anon">${t("anonymize")}</button></div>`);
    const $ = (x) => mb().querySelector(x);
    $("#d-save").addEventListener("click", async (ev) => { ev.currentTarget.disabled = true; try { await C.updateCustomer(id, { name: $("#d-name").value, phone: $("#d-phone").value, email: $("#d-email").value, notes: $("#d-notes").value, marketing: $("#d-consent").checked }); ui.toastSuccess(t("saved")); ui.closeModal(); load(); } catch (e) { ev.currentTarget.disabled = false; fail(e); } });
    $("#d-adjust").addEventListener("click", async () => {
      const delta = await ui.promptDialog(t("adjust_prompt"), { inputType: "number" });
      if (!delta || !Number(delta)) return;
      const reason = await ui.promptDialog(t("reason_prompt"), { inputType: "text" });
      if (!reason?.trim()) return ui.toastError(t("reason_required"));
      try { await C.adjustLoyaltyPoints(id, Number(delta), reason); ui.toastSuccess(t("saved")); detail(id); } catch (e) { fail(e); }
    });
    $("#d-anon").addEventListener("click", async () => {
      if (!(await ui.confirmDialog(t("anonymize_confirm"), { danger: true }))) return;
      try { await C.anonymizeCustomer(id); ui.toastSuccess(t("anonymized")); ui.closeModal(); load(); } catch (e) { fail(e); }
    });
  }

  async function renderLoyalty() {
    document.getElementById("crm-actions").innerHTML = `<button class="btn btn-secondary btn-sm" id="crm-expire">${t("run_expiry")}</button>`;
    document.getElementById("crm-expire").addEventListener("click", async () => { try { const n = await C.expireLoyaltyPoints(staff.restaurant_id); ui.toastSuccess(`${t("expired_points")}: ${n}`); } catch (e) { fail(e); } });
    const { settings: s, tiers } = await C.fetchLoyaltyConfig(staff.restaurant_id);
    body().innerHTML = `
      <div class="card"><label class="flex items-center gap-2"><input type="checkbox" id="l-enabled" ${s.enabled ? "checked" : ""}> <b>${t("loyalty_enabled")}</b></label>
        <div class="grid gap-2 mt-2" style="grid-template-columns:repeat(auto-fit,minmax(170px,1fr))">
          <div class="field"><label for="l-ppc">${t("points_per_currency")}</label><input id="l-ppc" type="number" min="0" step="0.01" value="${s.points_per_currency}"></div>
          <div class="field"><label for="l-rp">${t("redeem_points")}</label><input id="l-rp" type="number" min="1" value="${s.redeem_points}"></div>
          <div class="field"><label for="l-rv">${t("redeem_value")}</label><input id="l-rv" type="number" min="0.01" step="0.01" value="${s.redeem_value}"></div>
          <div class="field"><label for="l-exp">${t("expiry_months")}</label><input id="l-exp" type="number" min="1" value="${s.expiry_months || ""}" placeholder="∞"></div></div>
        <p class="text-faint text-sm mt-1">${t("loyalty_example").replace("{p}", s.points_per_currency).replace("{r}", s.redeem_points).replace("{v}", money(s.redeem_value))}</p>
        <button class="btn btn-primary mt-2" id="l-save">${i18n.t("common.save")}</button></div>
      <div class="card mt-3"><div class="flex justify-between items-center"><b>${t("tiers")}</b><button class="btn btn-secondary btn-sm" id="t-add">+ ${t("add_tier")}</button></div>
        ${tiers.length ? tiers.map((x) => `<div class="flex justify-between items-center mt-2"><span><b>${escapeHtml(x.name)}</b> · ≥ ${x.min_lifetime_points} ${t("points")} · ×${Number(x.earn_multiplier)}</span><span><button class="btn btn-ghost btn-sm" data-tier="edit" data-id="${x.id}">${i18n.t("common.edit")}</button><button class="btn btn-ghost btn-sm" data-tier="del" data-id="${x.id}" aria-label="${i18n.t("common.delete")}">✕</button></span></div>`).join("") : `<div class="text-faint text-sm mt-2">${t("no_tiers")}</div>`}</div>`;
    document.getElementById("l-save").addEventListener("click", async (ev) => {
      ev.currentTarget.disabled = true;
      try { await C.saveLoyaltySettings(staff.restaurant_id, { enabled: document.getElementById("l-enabled").checked, points_per_currency: document.getElementById("l-ppc").value, redeem_points: document.getElementById("l-rp").value, redeem_value: document.getElementById("l-rv").value, expiry_months: document.getElementById("l-exp").value }); ui.toastSuccess(t("saved")); load(); }
      catch (e) { ev.currentTarget.disabled = false; fail(e); }
    });
    const tierModal = (x) => {
      ui.openModal(x ? t("edit_tier") : t("add_tier"), `<div class="field"><label for="t-name">${t("name")}</label><input id="t-name" value="${escapeHtml(x?.name || "")}" maxlength="40"></div>
        <div class="flex gap-2 mt-2"><div class="field" style="flex:1"><label for="t-min">${t("min_lifetime")}</label><input id="t-min" type="number" min="0" value="${x?.min_lifetime_points ?? 1000}"></div><div class="field" style="flex:1"><label for="t-mult">${t("multiplier")}</label><input id="t-mult" type="number" min="0" step="0.05" value="${x ? Number(x.earn_multiplier) : 1.5}"></div></div>
        <button class="btn btn-primary btn-block mt-3" id="t-save">${i18n.t("common.save")}</button>`);
      mb().querySelector("#t-save").addEventListener("click", async () => {
        if (!mb().querySelector("#t-name").value.trim()) return ui.toastError(t("name_required"));
        try { await C.saveTier(staff.restaurant_id, { id: x?.id, name: mb().querySelector("#t-name").value, min_lifetime_points: mb().querySelector("#t-min").value, earn_multiplier: mb().querySelector("#t-mult").value }); ui.toastSuccess(t("saved")); ui.closeModal(); load(); }
        catch (e) { fail(/duplicate|unique/i.test(e.message) ? new Error("duplicate key") : e); }
      });
    };
    document.getElementById("t-add").addEventListener("click", () => tierModal(null));
    body().querySelectorAll("[data-tier]").forEach((b) => b.addEventListener("click", async () => {
      const x = tiers.find((y) => y.id === b.dataset.id);
      if (b.dataset.tier === "edit") return tierModal(x);
      if (await ui.confirmDialog(t("delete_tier_confirm"), { danger: true })) { try { await C.deleteTier(x.id); load(); } catch (e) { fail(e); } }
    }));
  }

  return { load };
}
