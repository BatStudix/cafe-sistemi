// Envanter paneli: Malzemeler | Hareketler | Tedarikçiler | Satın Alma. Tüm veri sunucu RPC/RLS üzerinden;
// bu modül sadece arayüzdür (stok/maliyet hesabı burada YAPILMAZ). mudur.html tek satırla bağlar.
import { i18n } from "../../i18n/i18n.js";
import { escapeHtml, debounce, formatCurrency, formatDate, formatTime } from "../../utils/format.js";
import { serverErrorMessage } from "../../utils/serverErrors.js";
import {
  fetchInventoryItems, fetchInventoryOptions, fetchItemCosts, createInventoryItem, updateInventoryItem, archiveInventoryItem,
  setInventoryCost, recordMovement, adjustStock, transferStock, fetchMovements, fetchValuation, fetchCategories, createCategory,
} from "../../services/inventory.js";
import { fetchSuppliers, saveSupplier, setSupplierActive, fetchSupplierHistory } from "../../services/suppliers.js";
import { fetchPurchaseOrders, createPurchaseOrder, replaceLines, setPurchaseOrderStatus, receivePurchaseOrder } from "../../services/purchaseOrders.js";

const t = (k) => i18n.t(`inv.${k}`);
const num = (v) => (v == null || v === "" ? "—" : String(Number(Number(v).toFixed(3))));
const MOVEMENT_TYPES = ["PURCHASE", "SALE", "WASTE", "ADJUSTMENT", "RETURN", "TRANSFER"];
const PO_BADGE = { DRAFT: "badge-neutral", ORDERED: "badge-info", PARTIALLY_RECEIVED: "badge-warning", RECEIVED: "badge-success", CANCELLED: "badge-danger" };

export function createInventoryPanel({ root, staff, ui, currency = "TRY" }) {
  const money = (v) => formatCurrency(v, currency);
  const st = { tab: "items", search: "", low: false, out: false, page: 0, mvPage: 0, mvItem: null, mvType: "", poPage: 0, poStatus: "", costs: new Map(), suppliers: [], canCost: false };
  const body = () => document.getElementById("inv-content");
  const modalBody = () => document.getElementById("modal-body");
  const fail = (e) => ui.toastError(serverErrorMessage(e));

  async function guarded(fn) { try { return await fn(); } catch (e) { fail(e); } }

  function shell() {
    root.innerHTML = `
      <div class="flex justify-between items-center mb-3"><h3>${t("title")}</h3><div id="inv-actions" class="flex gap-2"></div></div>
      <div class="salon-tabs" role="tablist">${["items", "movements", "suppliers", "orders"].map((k) =>
        `<button class="salon-tab ${st.tab === k ? "active" : ""}" role="tab" aria-selected="${st.tab === k}" data-inv-tab="${k}">${t("tab_" + k)}</button>`).join("")}</div>
      <div id="inv-content" aria-live="polite"></div>`;
    root.querySelectorAll("[data-inv-tab]").forEach((b) => b.addEventListener("click", () => { st.tab = b.dataset.invTab; load(); }));
  }

  const skeleton = () => { body().innerHTML = `<div class="empty-state">${i18n.t("common.loading")}</div>`; };
  const empty = (msg) => `<div class="empty-state"><div class="icon">📦</div><div>${msg}</div></div>`;
  const pager = (page, total, size, attr) => {
    const pages = Math.max(1, Math.ceil(total / size));
    return `<div class="flex justify-between items-center mt-3"><span class="text-faint text-sm">${total} ${t("records")}</span>
      <span class="flex gap-2 items-center"><button class="btn btn-secondary btn-sm" ${page <= 0 ? "disabled" : ""} data-${attr}="${page - 1}" aria-label="${i18n.t('common.back')}">‹</button>
      <span class="text-sm">${page + 1} / ${pages}</span>
      <button class="btn btn-secondary btn-sm" ${page + 1 >= pages ? "disabled" : ""} data-${attr}="${page + 1}" aria-label="${i18n.t('common.next')}">›</button></span></div>`;
  };

  async function load() {
    shell();
    skeleton();
    await guarded(async () => {
      if (st.tab === "items") await renderItems();
      else if (st.tab === "movements") await renderMovements();
      else if (st.tab === "suppliers") await renderSuppliers();
      else await renderOrders();
    });
  }

  /* ------------------------------ Malzemeler ------------------------------ */
  async function renderItems() {
    document.getElementById("inv-actions").innerHTML = `<button class="btn btn-primary" id="inv-add">+ ${t("add_item")}</button>`;
    document.getElementById("inv-add").addEventListener("click", () => itemModal(null));
    const [{ items, total, pageSize }, costs, val] = await Promise.all([
      fetchInventoryItems(staff.restaurant_id, { search: st.search, lowOnly: st.low, outOnly: st.out, page: st.page }),
      fetchItemCosts(staff.restaurant_id).catch(() => new Map()),
      fetchValuation(staff.restaurant_id).catch(() => null), // izin yoksa değerleme gösterilmez
    ]);
    st.costs = costs; st.canCost = costs.size > 0 || !!val;
    const rows = items.map((it) => {
      const cost = costs.get(it.id);
      const badge = it.is_out ? `<span class="badge badge-danger">${t("out")}</span>` : it.is_low ? `<span class="badge badge-warning">${t("low")}</span>` : "";
      return `<tr>
        <td>${escapeHtml(it.sku || "—")}</td>
        <td><b>${escapeHtml(it.name)}</b> ${badge}</td>
        <td>${num(it.current_stock)} ${escapeHtml(it.unit)}</td>
        <td>${num(it.min_stock)} / ${num(it.max_stock)}</td>
        ${st.canCost ? `<td>${cost ? money(cost) : `<span class="text-faint" title="${t("cost_unknown_hint")}">${t("cost_unknown")}</span>`}</td>` : ""}
        <td style="position:relative;width:1%;white-space:nowrap">
          <button class="tile-menu-btn" style="position:static" data-menu="${it.id}" aria-label="${t("more_actions")}" aria-haspopup="true">⋮</button>
          <div class="tile-menu hidden" id="inv-menu-${it.id}" style="top:auto;right:auto;inset-inline-end:8px">
            <div class="tile-menu-item" data-act="count" data-id="${it.id}">📏 ${t("count")}</div>
            <div class="tile-menu-item" data-act="waste" data-id="${it.id}">🗑 ${t("waste")}</div>
            <div class="tile-menu-item" data-act="transfer" data-id="${it.id}">↔ ${t("transfer")}</div>
            <div class="tile-menu-item" data-act="history" data-id="${it.id}">🕘 ${t("history")}</div>
            <div class="tile-menu-item" data-act="edit" data-id="${it.id}">✎ ${i18n.t("common.edit")}</div>
          </div>
        </td></tr>`;
    }).join("");
    body().innerHTML = `
      ${val ? `<div class="mk-card mb-3"><div class="rp-smalls" style="margin:0">
        <div class="rp-small"><span>${t("valuation")}</span><b>${money(val.total_value)}</b></div>
        <div class="rp-small"><span>${t("items_costed")}</span><b>${val.items_with_cost} / ${val.items_total}</b></div>
        ${val.complete ? "" : `<div class="rp-small"><span>${t("valuation_incomplete").split("{n}")[0]}</span><b style="color:var(--warning,#b7791f)">${val.items_missing_cost}</b></div>`}
      </div></div>` : ""}
      <div class="flex gap-2 mb-3" style="flex-wrap:wrap;align-items:center">
        <input type="search" id="inv-search" placeholder="${t("search_ph")}" value="${escapeHtml(st.search)}" style="flex:1;min-width:200px;max-width:320px;min-height:44px;font-size:16px" aria-label="${t("search_ph")}">
        <button type="button" class="an-chip" id="inv-low" aria-pressed="${st.low}">${t("only_low")}</button>
        <button type="button" class="an-chip" id="inv-out" aria-pressed="${st.out}">${t("only_out")}</button>
      </div>
      ${items.length ? `<div class="table-wrap"><table><thead><tr><th>${t("sku")}</th><th>${t("item")}</th><th>${t("stock")}</th><th>${t("min_max")}</th>${st.canCost ? `<th>${t("unit_cost")}</th>` : ""}<th></th></tr></thead><tbody>${rows}</tbody></table></div>${pager(st.page, total, pageSize, "ipage")}` : empty(t("no_items"))}`;
    const searchEl = document.getElementById("inv-search");
    searchEl.addEventListener("input", debounce(() => { st.search = searchEl.value.trim(); st.page = 0; guarded(renderItems).then(() => document.getElementById("inv-search")?.focus()); }, 350));
    document.getElementById("inv-low").addEventListener("click", () => { st.low = !st.low; st.page = 0; load(); });
    document.getElementById("inv-out").addEventListener("click", () => { st.out = !st.out; st.page = 0; load(); });
    body().querySelectorAll("[data-ipage]").forEach((b) => b.addEventListener("click", () => { st.page = Number(b.dataset.ipage); load(); }));
    const closeMenus = () => body().querySelectorAll(".tile-menu").forEach((m) => m.classList.add("hidden"));
    body().querySelectorAll("[data-menu]").forEach((b) => b.addEventListener("click", (e) => {
      e.stopPropagation(); const m = document.getElementById(`inv-menu-${b.dataset.menu}`), open = m.classList.contains("hidden");
      closeMenus(); if (open) m.classList.remove("hidden");
    }));
    document.addEventListener("click", closeMenus, { once: true });
    body().querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", () => {
      closeMenus();
      const it = items.find((x) => x.id === b.dataset.id);
      ({ count: () => countModal(it), waste: () => wasteModal(it), transfer: () => transferModal(it), history: () => { st.tab = "movements"; st.mvItem = it; st.mvPage = 0; load(); }, edit: () => itemModal(it) })[b.dataset.act]();
    }));
  }

  async function itemModal(it) {
    const [cats, sups] = await Promise.all([fetchCategories(staff.restaurant_id).catch(() => []), fetchSuppliers(staff.restaurant_id).catch(() => [])]);
    const cost = it ? st.costs.get(it.id) : null;
    ui.openModal(it ? t("edit_item") : t("add_item"), `
      <div class="field"><label>${t("item")}</label><input id="f-name" value="${escapeHtml(it?.name || "")}" maxlength="120"></div>
      <div class="flex gap-2 mt-2"><div class="field" style="flex:1"><label>${t("sku")}</label><input id="f-sku" value="${escapeHtml(it?.sku || "")}" maxlength="40"></div>
        <div class="field" style="flex:1"><label>${t("unit")}</label><input id="f-unit" value="${escapeHtml(it?.unit || "adet")}" list="inv-units" maxlength="12"><datalist id="inv-units"><option>kg</option><option>g</option><option>l</option><option>ml</option><option>adet</option></datalist></div></div>
      <div class="flex gap-2 mt-2"><div class="field" style="flex:1"><label>${t("category")}</label><select id="f-cat"><option value="">—</option>${cats.map((c) => `<option value="${c.id}" ${it?.category_id === c.id ? "selected" : ""}>${escapeHtml(c.name)}</option>`).join("")}<option value="__new">＋ ${t("new_category")}</option></select></div>
        <div class="field" style="flex:1"><label>${t("supplier")}</label><select id="f-sup"><option value="">—</option>${sups.map((s) => `<option value="${s.id}" ${it?.supplier_id === s.id ? "selected" : ""}>${escapeHtml(s.name)}</option>`).join("")}</select></div></div>
      <div class="flex gap-2 mt-2"><div class="field" style="flex:1"><label>${t("min_stock")}</label><input id="f-min" type="number" min="0" step="any" value="${it ? num(it.min_stock) : 0}"></div>
        <div class="field" style="flex:1"><label>${t("max_stock")}</label><input id="f-max" type="number" min="0" step="any" value="${it?.max_stock != null ? num(it.max_stock) : ""}"></div></div>
      ${it ? "" : `<div class="field mt-2"><label>${t("initial_stock")}</label><input id="f-stock" type="number" min="0" step="any" value="0"></div>`}
      <div class="field mt-2"><label>${t("unit_cost")} <span class="text-faint">(${t("optional")})</span></label><input id="f-cost" type="number" min="0" step="any" value="${cost != null ? cost : ""}" placeholder="${t("cost_unknown")}"></div>
      ${it ? `<p class="text-faint text-sm mt-2">${t("stock_via_movements")}</p>` : ""}
      <div class="flex gap-2 mt-3"><button class="btn btn-primary" id="f-save">${i18n.t("common.save")}</button>${it ? `<button class="btn btn-danger" id="f-archive">${t("archive")}</button>` : ""}</div>`);
    const mb = modalBody();
    mb.querySelector("#f-cat").addEventListener("change", async (e) => {
      if (e.target.value !== "__new") return;
      const name = await ui.promptDialog(t("new_category"), { inputType: "text" });
      e.target.value = "";
      if (!name?.trim()) return;
      const c = await guarded(() => createCategory(staff.restaurant_id, name));
      if (c) { e.target.insertAdjacentHTML("afterbegin", `<option value="${c.id}">${escapeHtml(c.name)}</option>`); e.target.value = c.id; }
    });
    mb.querySelector("#f-save").addEventListener("click", async (ev) => {
      const name = mb.querySelector("#f-name").value.trim();
      if (!name) return ui.toastError(t("name_required"));
      const min = Number(mb.querySelector("#f-min").value || 0), maxRaw = mb.querySelector("#f-max").value;
      const max = maxRaw === "" ? null : Number(maxRaw);
      if (max != null && max < min) return ui.toastError(t("max_lt_min"));
      const payload = { name, sku: mb.querySelector("#f-sku").value.trim() || null, unit: mb.querySelector("#f-unit").value.trim() || "adet",
        category_id: mb.querySelector("#f-cat").value || null, supplier_id: mb.querySelector("#f-sup").value || null, min_stock: min, max_stock: max };
      const costRaw = mb.querySelector("#f-cost").value;
      ev.currentTarget.disabled = true;
      try {
        if (it) {
          await updateInventoryItem(it.id, payload);
          if (costRaw !== "" && Number(costRaw) !== cost) await setInventoryCost(it.id, Number(costRaw));
        } else {
          await createInventoryItem({ ...payload, restaurant_id: staff.restaurant_id, branch_id: staff.branch_id || null, current_stock: Number(mb.querySelector("#f-stock").value || 0), cost: costRaw });
        }
        ui.toastSuccess(t("saved")); ui.closeModal(); load();
      } catch (e) { ev.currentTarget.disabled = false; fail(e); }
    });
    mb.querySelector("#f-archive")?.addEventListener("click", async () => {
      if (!(await ui.confirmDialog(t("archive_confirm"), { danger: true }))) return;
      if (await guarded(() => archiveInventoryItem(it.id).then(() => true))) { ui.toastSuccess(t("archived")); ui.closeModal(); load(); }
    });
  }

  function countModal(it) {
    ui.openModal(`${t("count")}: ${it.name}`, `
      <p class="text-sm text-muted">${t("current")}: <b>${num(it.current_stock)} ${escapeHtml(it.unit)}</b></p>
      <div class="field mt-2"><label>${t("counted")} (${escapeHtml(it.unit)})</label><input id="f-qty" type="number" min="0" step="any" value="${num(it.current_stock)}"></div>
      <div class="field mt-2"><label>${t("reason")}</label><input id="f-reason" maxlength="200" placeholder="${t("count_reason_ph")}"></div>
      <button class="btn btn-primary mt-3" id="f-save">${i18n.t("common.save")}</button>`);
    modalBody().querySelector("#f-save").addEventListener("click", async (ev) => {
      const qty = modalBody().querySelector("#f-qty").value;
      if (qty === "" || Number(qty) < 0) return ui.toastError(t("qty_invalid"));
      ev.currentTarget.disabled = true;
      try { await adjustStock(it.id, Number(qty), modalBody().querySelector("#f-reason").value); ui.toastSuccess(t("saved")); ui.closeModal(); load(); }
      catch (e) { ev.currentTarget.disabled = false; fail(e); }
    });
  }

  function wasteModal(it) {
    ui.openModal(`${t("waste")}: ${it.name}`, `
      <p class="text-sm text-muted">${t("current")}: <b>${num(it.current_stock)} ${escapeHtml(it.unit)}</b></p>
      <div class="field mt-2"><label>${t("waste_qty")} (${escapeHtml(it.unit)})</label><input id="f-qty" type="number" min="0" step="any"></div>
      <div class="field mt-2"><label>${t("reason")}</label><select id="f-reason">${["spoiled", "expired", "dropped", "prep_error", "other"].map((r) => `<option value="${r}">${t("waste_" + r)}</option>`).join("")}</select></div>
      <button class="btn btn-danger mt-3" id="f-save">${t("record_waste")}</button>`);
    modalBody().querySelector("#f-save").addEventListener("click", async (ev) => {
      const qty = Number(modalBody().querySelector("#f-qty").value);
      if (!(qty > 0)) return ui.toastError(t("qty_invalid"));
      ev.currentTarget.disabled = true;
      try { await recordMovement({ inventoryItemId: it.id, type: "WASTE", quantity: qty, reason: modalBody().querySelector("#f-reason").value }); ui.toastSuccess(t("saved")); ui.closeModal(); load(); }
      catch (e) { ev.currentTarget.disabled = false; fail(e); }
    });
  }

  async function transferModal(it) {
    const all = await guarded(() => fetchInventoryOptions(staff.restaurant_id));
    if (!all) return;
    const targets = all.filter((x) => x.id !== it.id && x.unit === it.unit);
    if (!targets.length) return ui.toastError(t("no_transfer_target"));
    ui.openModal(`${t("transfer")}: ${it.name}`, `
      <p class="text-sm text-muted">${t("current")}: <b>${num(it.current_stock)} ${escapeHtml(it.unit)}</b></p>
      <div class="field mt-2"><label>${t("transfer_to")}</label><select id="f-to">${targets.map((x) => `<option value="${x.id}">${escapeHtml(x.name)}${x.sku ? ` (${escapeHtml(x.sku)})` : ""}</option>`).join("")}</select></div>
      <div class="field mt-2"><label>${t("quantity")} (${escapeHtml(it.unit)})</label><input id="f-qty" type="number" min="0" step="any"></div>
      <div class="field mt-2"><label>${t("note")}</label><input id="f-note" maxlength="200"></div>
      <button class="btn btn-primary mt-3" id="f-save">${t("transfer")}</button>`);
    modalBody().querySelector("#f-save").addEventListener("click", async (ev) => {
      const qty = Number(modalBody().querySelector("#f-qty").value);
      if (!(qty > 0)) return ui.toastError(t("qty_invalid"));
      ev.currentTarget.disabled = true;
      try { await transferStock(it.id, modalBody().querySelector("#f-to").value, qty, modalBody().querySelector("#f-note").value); ui.toastSuccess(t("saved")); ui.closeModal(); load(); }
      catch (e) { ev.currentTarget.disabled = false; fail(e); }
    });
  }

  /* ------------------------------- Hareketler ------------------------------ */
  async function renderMovements() {
    document.getElementById("inv-actions").innerHTML = "";
    const { movements, total, pageSize } = await fetchMovements(staff.restaurant_id, { itemId: st.mvItem?.id, type: st.mvType || undefined, page: st.mvPage });
    body().innerHTML = `
      <div class="flex gap-2 mb-2" style="flex-wrap:wrap;align-items:center">
        <select id="mv-type" aria-label="${t("type")}"><option value="">${t("all_types")}</option>${MOVEMENT_TYPES.map((k) => `<option value="${k}" ${st.mvType === k ? "selected" : ""}>${t("mv_" + k)}</option>`).join("")}</select>
        ${st.mvItem ? `<span class="badge badge-info">${escapeHtml(st.mvItem.name)}</span><button class="btn btn-ghost btn-sm" id="mv-clear" aria-label="${i18n.t('common.close')}">✕</button>` : ""}
      </div>
      ${movements.length ? `<div class="table-wrap"><table><thead><tr><th>${t("when")}</th><th>${t("item")}</th><th>${t("type")}</th><th>${t("change")}</th><th>${t("after")}</th><th>${t("reason")}</th></tr></thead><tbody>
        ${movements.map((m) => `<tr><td>${formatDate(m.created_at)} ${formatTime(m.created_at)}</td><td>${escapeHtml(m.inventory_items?.name || "—")}</td>
          <td><span class="badge badge-neutral">${t("mv_" + m.type)}</span></td>
          <td style="color:var(--${Number(m.delta) < 0 ? "danger" : "success"})"><b>${Number(m.delta) > 0 ? "+" : ""}${num(m.delta)}</b> ${escapeHtml(m.inventory_items?.unit || "")}</td>
          <td>${num(m.stock_after)}</td><td class="text-sm">${escapeHtml(m.reason || "")}</td></tr>`).join("")}</tbody></table></div>${pager(st.mvPage, total, pageSize, "mpage")}` : empty(t("no_movements"))}`;
    document.getElementById("mv-type").addEventListener("change", (e) => { st.mvType = e.target.value; st.mvPage = 0; load(); });
    document.getElementById("mv-clear")?.addEventListener("click", () => { st.mvItem = null; st.mvPage = 0; load(); });
    body().querySelectorAll("[data-mpage]").forEach((b) => b.addEventListener("click", () => { st.mvPage = Number(b.dataset.mpage); load(); }));
  }

  /* ------------------------------- Tedarikçiler ---------------------------- */
  async function renderSuppliers() {
    document.getElementById("inv-actions").innerHTML = `<button class="btn btn-primary" id="sup-add">+ ${t("add_supplier")}</button>`;
    document.getElementById("sup-add").addEventListener("click", () => supplierModal(null));
    const list = await fetchSuppliers(staff.restaurant_id, { includeInactive: true });
    body().innerHTML = list.length ? list.map((s) => `
      <div class="card mt-2" style="${s.is_active ? "" : "opacity:.6"}"><div class="flex justify-between items-center" style="flex-wrap:wrap;gap:8px">
        <div><b>${escapeHtml(s.name)}</b> ${s.is_active ? "" : `<span class="badge badge-neutral">${t("inactive")}</span>`}
          <div class="text-faint text-sm">${[s.phone, s.email].filter(Boolean).map(escapeHtml).join(" · ")}</div>
          ${s.address ? `<div class="text-faint text-sm">${escapeHtml(s.address)}</div>` : ""}${s.notes ? `<div class="text-sm mt-1">${escapeHtml(s.notes)}</div>` : ""}</div>
        <div class="flex gap-1"><button class="btn btn-secondary btn-sm" data-sup="hist" data-id="${s.id}">${t("purchase_history")}</button>
          <button class="btn btn-ghost btn-sm" data-sup="edit" data-id="${s.id}">${i18n.t("common.edit")}</button>
          <button class="btn btn-ghost btn-sm" data-sup="toggle" data-id="${s.id}">${s.is_active ? t("deactivate") : t("activate")}</button></div></div></div>`).join("") : empty(t("no_suppliers"));
    body().querySelectorAll("[data-sup]").forEach((b) => b.addEventListener("click", async () => {
      const s = list.find((x) => x.id === b.dataset.id);
      if (b.dataset.sup === "edit") supplierModal(s);
      else if (b.dataset.sup === "toggle") { if (await guarded(() => setSupplierActive(s.id, !s.is_active).then(() => true))) load(); }
      else historyModal(s);
    }));
  }

  function supplierModal(s) {
    ui.openModal(s ? t("edit_supplier") : t("add_supplier"), `
      <div class="field"><label>${t("name")}</label><input id="f-name" value="${escapeHtml(s?.name || "")}" maxlength="120"></div>
      <div class="flex gap-2 mt-2"><div class="field" style="flex:1"><label>${t("phone")}</label><input id="f-phone" type="tel" value="${escapeHtml(s?.phone || "")}"></div>
        <div class="field" style="flex:1"><label>${t("email")}</label><input id="f-email" type="email" value="${escapeHtml(s?.email || "")}"></div></div>
      <div class="field mt-2"><label>${t("address")}</label><input id="f-address" value="${escapeHtml(s?.address || "")}"></div>
      <div class="field mt-2"><label>${t("note")}</label><textarea id="f-notes">${escapeHtml(s?.notes || "")}</textarea></div>
      <button class="btn btn-primary mt-3" id="f-save">${i18n.t("common.save")}</button>`);
    const mb = modalBody();
    mb.querySelector("#f-save").addEventListener("click", async (ev) => {
      const name = mb.querySelector("#f-name").value.trim();
      if (!name) return ui.toastError(t("name_required"));
      ev.currentTarget.disabled = true;
      try { await saveSupplier(staff.restaurant_id, { id: s?.id, name, phone: mb.querySelector("#f-phone").value.trim(), email: mb.querySelector("#f-email").value.trim(), address: mb.querySelector("#f-address").value.trim(), notes: mb.querySelector("#f-notes").value.trim() }); ui.toastSuccess(t("saved")); ui.closeModal(); load(); }
      catch (e) { ev.currentTarget.disabled = false; fail(e); }
    });
  }

  async function historyModal(s) {
    const rows = await guarded(() => fetchSupplierHistory(s.id));
    if (!rows) return;
    ui.openModal(`${t("purchase_history")}: ${s.name}`, rows.length ? `<div class="table-wrap"><table><thead><tr><th>PO</th><th>${t("status")}</th><th>${t("ordered")}</th><th>${t("received_value")}</th></tr></thead><tbody>
      ${rows.map((r) => `<tr><td>#${r.po_number}</td><td><span class="badge ${PO_BADGE[r.status]}">${t("po_" + r.status)}</span></td><td>${r.ordered_at ? formatDate(r.ordered_at) : "—"}</td>
        <td>${money(r.received_value)}${r.lines_missing_cost ? ` <span class="badge badge-warning" title="${t("missing_cost_lines")}">${r.lines_missing_cost}?</span>` : ""}</td></tr>`).join("")}</tbody></table></div>
      <p class="text-faint text-sm mt-2">${t("history_note")}</p>` : empty(t("no_history")));
  }

  /* ------------------------------ Satın alma ------------------------------- */
  async function renderOrders() {
    document.getElementById("inv-actions").innerHTML = `<button class="btn btn-primary" id="po-add">+ ${t("new_po")}</button>`;
    document.getElementById("po-add").addEventListener("click", () => poModal());
    const { orders, total, pageSize } = await fetchPurchaseOrders(staff.restaurant_id, { status: st.poStatus || undefined, page: st.poPage });
    body().innerHTML = `
      <div class="flex gap-2 mb-2"><select id="po-status" aria-label="${t("status")}"><option value="">${t("all_statuses")}</option>${Object.keys(PO_BADGE).map((k) => `<option value="${k}" ${st.poStatus === k ? "selected" : ""}>${t("po_" + k)}</option>`).join("")}</select></div>
      ${orders.length ? orders.map((o) => {
        const lines = o.purchase_order_items || [];
        const missing = lines.filter((l) => l.unit_cost == null).length;
        const value = lines.reduce((s, l) => s + (l.unit_cost == null ? 0 : Number(l.quantity_ordered) * Number(l.unit_cost)), 0);
        const can = { edit: o.status === "DRAFT", order: o.status === "DRAFT", receive: ["ORDERED", "PARTIALLY_RECEIVED"].includes(o.status), cancel: ["DRAFT", "ORDERED", "PARTIALLY_RECEIVED"].includes(o.status) };
        return `<div class="card mt-2"><div class="flex justify-between items-center" style="flex-wrap:wrap;gap:8px">
          <div><b>#${o.po_number}</b> · ${escapeHtml(o.suppliers?.name || "")} <span class="badge ${PO_BADGE[o.status]}">${t("po_" + o.status)}</span>
            <div class="text-faint text-sm">${formatDate(o.created_at)}${o.expected_at ? ` · ${t("expected")}: ${formatDate(o.expected_at)}` : ""} · ${money(value)}${missing ? ` <span class="badge badge-warning" title="${t("missing_cost_lines")}">${missing}?</span>` : ""}</div></div>
          <div class="flex gap-1">${can.edit ? `<button class="btn btn-ghost btn-sm" data-po="edit" data-id="${o.id}">${i18n.t("common.edit")}</button>` : ""}
            ${can.order ? `<button class="btn btn-secondary btn-sm" data-po="order" data-id="${o.id}">${t("mark_ordered")}</button>` : ""}
            ${can.receive ? `<button class="btn btn-primary btn-sm" data-po="receive" data-id="${o.id}">${t("receive")}</button>` : ""}
            ${can.cancel ? `<button class="btn btn-ghost btn-sm" data-po="cancel" data-id="${o.id}">${i18n.t("common.cancel")}</button>` : ""}</div></div>
          <div class="text-sm mt-2">${lines.map((l) => `${escapeHtml(l.inventory_items?.name || "")}: ${num(l.quantity_received)}/${num(l.quantity_ordered)} ${escapeHtml(l.inventory_items?.unit || "")}`).join(" · ")}</div></div>`;
      }).join("") + pager(st.poPage, total, pageSize, "ppage") : empty(t("no_pos"))}`;
    document.getElementById("po-status").addEventListener("change", (e) => { st.poStatus = e.target.value; st.poPage = 0; load(); });
    body().querySelectorAll("[data-ppage]").forEach((b) => b.addEventListener("click", () => { st.poPage = Number(b.dataset.ppage); load(); }));
    body().querySelectorAll("[data-po]").forEach((b) => b.addEventListener("click", async () => {
      const o = orders.find((x) => x.id === b.dataset.id);
      if (b.dataset.po === "edit") poModal(o);
      else if (b.dataset.po === "receive") receiveModal(o);
      else if (b.dataset.po === "order") { if (await ui.confirmDialog(t("order_confirm"))) { if (await guarded(() => setPurchaseOrderStatus(o.id, "ORDERED").then(() => true))) { ui.toastSuccess(t("saved")); load(); } } }
      else if (await ui.confirmDialog(t("po_cancel_confirm"), { danger: true })) { if (await guarded(() => setPurchaseOrderStatus(o.id, "CANCELLED").then(() => true))) { ui.toastSuccess(t("saved")); load(); } }
    }));
  }

  async function poModal(existing) {
    const [sups, options] = await Promise.all([fetchSuppliers(staff.restaurant_id), fetchInventoryOptions(staff.restaurant_id)]);
    if (!sups.length) return ui.toastError(t("add_supplier_first"));
    if (!options.length) return ui.toastError(t("no_items"));
    let rows = (existing?.purchase_order_items || []).map((l) => ({ item: l.inventory_item_id, qty: Number(l.quantity_ordered), cost: l.unit_cost ?? "" }));
    if (!rows.length) rows = [{ item: options[0].id, qty: "", cost: "" }];
    const draw = () => {
      modalBody().querySelector("#po-lines").innerHTML = rows.map((r, i) => `<div class="flex gap-2 mt-1" style="align-items:center">
        <select data-i="${i}" data-f="item" style="flex:2" aria-label="${t("item")}">${options.map((o) => `<option value="${o.id}" ${o.id === r.item ? "selected" : ""}>${escapeHtml(o.name)} (${escapeHtml(o.unit)})</option>`).join("")}</select>
        <input type="number" min="0" step="any" data-i="${i}" data-f="qty" value="${r.qty}" placeholder="${t("quantity")}" style="flex:1" aria-label="${t("quantity")}">
        <input type="number" min="0" step="any" data-i="${i}" data-f="cost" value="${r.cost}" placeholder="${t("unit_cost")}" style="flex:1" aria-label="${t("unit_cost")}">
        <button class="btn btn-ghost btn-sm" data-rm="${i}" aria-label="${t("remove")}">✕</button></div>`).join("");
      modalBody().querySelectorAll("[data-f]").forEach((el) => el.addEventListener("change", () => { rows[el.dataset.i][el.dataset.f] = el.value; }));
      modalBody().querySelectorAll("[data-rm]").forEach((b) => b.addEventListener("click", () => { rows.splice(Number(b.dataset.rm), 1); draw(); }));
    };
    ui.openModal(existing ? `${t("edit_po")} #${existing.po_number}` : t("new_po"), `
      <div class="field"><label>${t("supplier")}</label><select id="f-sup" ${existing ? "disabled" : ""}>${sups.map((s) => `<option value="${s.id}" ${existing?.supplier_id === s.id ? "selected" : ""}>${escapeHtml(s.name)}</option>`).join("")}</select></div>
      <div class="flex gap-2 mt-2"><div class="field" style="flex:1"><label>${t("expected")}</label><input id="f-exp" type="date" value="${existing?.expected_at || ""}"></div>
        <div class="field" style="flex:2"><label>${t("note")}</label><input id="f-notes" value="${escapeHtml(existing?.notes || "")}" maxlength="300"></div></div>
      <div class="mt-3"><b>${t("lines")}</b><div id="po-lines"></div><button class="btn btn-secondary btn-sm mt-2" id="po-addline">+ ${t("add_line")}</button></div>
      <button class="btn btn-primary mt-3" id="f-save">${i18n.t("common.save")}</button>`);
    draw();
    modalBody().querySelector("#po-addline").addEventListener("click", () => { rows.push({ item: options[0].id, qty: "", cost: "" }); draw(); });
    modalBody().querySelector("#f-save").addEventListener("click", async (ev) => {
      const lines = rows.map((r) => ({ inventoryItemId: r.item, quantity: Number(r.qty), unitCost: r.cost }));
      if (!lines.length || lines.some((l) => !(l.quantity > 0))) return ui.toastError(t("qty_invalid"));
      if (new Set(lines.map((l) => l.inventoryItemId)).size !== lines.length) return ui.toastError(t("duplicate_lines"));
      ev.currentTarget.disabled = true;
      try {
        const mb = modalBody();
        if (existing) await replaceLines(existing.id, lines);
        else await createPurchaseOrder({ restaurantId: staff.restaurant_id, branchId: staff.branch_id, supplierId: mb.querySelector("#f-sup").value, notes: mb.querySelector("#f-notes").value, expectedAt: mb.querySelector("#f-exp").value, lines, createdBy: staff.id });
        ui.toastSuccess(t("saved")); ui.closeModal(); st.tab = "orders"; load();
      } catch (e) { ev.currentTarget.disabled = false; fail(e); }
    });
  }

  function receiveModal(o) {
    const receiptKey = crypto.randomUUID(); // onay tekrarlanırsa (çift tıklama/ağ) sunucu ikinci kez stok eklemez
    const lines = (o.purchase_order_items || []).map((l) => ({ ...l, remaining: Number(l.quantity_ordered) - Number(l.quantity_received) })).filter((l) => l.remaining > 0);
    ui.openModal(`${t("receive")} #${o.po_number}`, `
      <div class="table-wrap"><table><thead><tr><th>${t("item")}</th><th>${t("remaining")}</th><th>${t("receive_qty")}</th><th>${t("unit_cost")}</th></tr></thead><tbody>
      ${lines.map((l) => `<tr><td>${escapeHtml(l.inventory_items?.name || "")}</td><td>${num(l.remaining)} ${escapeHtml(l.inventory_items?.unit || "")}</td>
        <td><input type="number" min="0" max="${l.remaining}" step="any" value="${l.remaining}" data-rq="${l.id}" style="width:90px" aria-label="${t("receive_qty")}"></td>
        <td><input type="number" min="0" step="any" value="${l.unit_cost ?? ""}" placeholder="${t("cost_unknown")}" data-rc="${l.id}" style="width:90px" aria-label="${t("unit_cost")}"></td></tr>`).join("")}</tbody></table></div>
      <p class="text-faint text-sm mt-2">${t("receive_note")}</p>
      <button class="btn btn-primary mt-3" id="f-save">${t("confirm_receive")}</button>`);
    modalBody().querySelector("#f-save").addEventListener("click", async (ev) => {
      const picked = lines.map((l) => ({ poItemId: l.id, quantity: Number(modalBody().querySelector(`[data-rq="${l.id}"]`).value || 0), unitCost: modalBody().querySelector(`[data-rc="${l.id}"]`).value })).filter((l) => l.quantity > 0);
      if (!picked.length) return ui.toastError(t("qty_invalid"));
      ev.currentTarget.disabled = true;
      try { const r = await receivePurchaseOrder(o.id, picked, receiptKey); ui.toastSuccess(r.duplicate ? t("already_received") : t("received_ok")); ui.closeModal(); load(); }
      catch (e) { ev.currentTarget.disabled = false; fail(e); }
    });
  }

  return { load };
}
