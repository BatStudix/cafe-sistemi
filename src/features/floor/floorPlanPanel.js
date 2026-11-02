// Kat planı: CANLI görünüm (gerçek zamanlı masa durumu, birleştir/ayır/taşı/rezervasyon) + DÜZENLEME modu
// (sürükle, boyutlandır, döndür, şekil, kapasite, alan, kat, masa ekle/sil). Yerleşim tek RPC ile atomik kaydedilir.
import { i18n } from "../../i18n/i18n.js";
import { supabase } from "../../supabase/client.js";
import { escapeHtml } from "../../utils/format.js";
import { serverErrorMessage } from "../../utils/serverErrors.js";
import { subscribeToTable } from "../../services/realtime.js";
import { createTable, deleteTable, updateTable } from "../../services/tables.js";
import * as F from "../../services/floor.js";

const t = (k) => i18n.t(`floor.${k}`);
const IC_PLUS = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true" style="vertical-align:-3px"><path d="M12 5v14M5 12h14"/></svg>';
const GRID = 10, AREAS = ["Indoor", "Outdoor", "Terrace", "VIP", "Bar"];
const COLORS = { AVAILABLE: "#3f9d6b", OCCUPIED: "#d9534f", WAITING_FOR_WAITER: "#e0a030", WAITING_FOR_PAYMENT: "#4c8fd6", CLEANING: "#8a8f98", RESERVED: "#9b6bd6" };
const snap = (v) => Math.round(v / GRID) * GRID;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export function createFloorPlanPanel({ root, staff, ui }) {
  const st = { branch: staff.branch_id || "", branches: [], tables: [], floor: null, mode: "live", selected: null, dirty: new Map(), subscribed: false, ready: false, timer: null };
  const mb = () => document.getElementById("modal-body");
  const fail = (e) => ui.toastError(serverErrorMessage(e));
  const canEdit = ["OWNER", "ADMIN", "MANAGER"].includes(staff.role);
  const tableById = (id) => st.tables.find((x) => x.id === id);

  async function init() {
    st.branches = (await supabase.from("branches").select("id, name").eq("restaurant_id", staff.restaurant_id).order("name")).data || [];
    if (!st.branch) st.branch = st.branches[0]?.id || "";
    st.ready = true;
  }

  async function load(keepMode = true) {
    if (!st.ready) await init();
    if (!st.branch) { root.innerHTML = `<div class="empty-state">${t("no_branch")}</div>`; return; }
    if (st.mode === "edit" && st.dirty.size) return; // düzenleme sürerken canlı yenileme yerleşimi ezmesin
    try { st.tables = await F.getFloorState(st.branch); } catch (e) { root.innerHTML = `<div class="empty-state">${serverErrorMessage(e)}</div>`; return; }
    const floors = [...new Set(st.tables.map((x) => x.floor))].sort((a, b) => a - b);
    if (st.floor == null || !floors.includes(st.floor)) st.floor = floors[0] ?? 0;
    render(floors);
    if (!st.subscribed) {
      st.subscribed = true;
      const refresh = () => { clearTimeout(st.timer); st.timer = setTimeout(() => { if (root.isConnected && root.offsetParent !== null && st.mode === "live") load(); }, 350); };
      subscribeToTable("tables", `branch_id=eq.${st.branch}`, refresh); subscribeToTable("reservations", `branch_id=eq.${st.branch}`, refresh); subscribeToTable("orders", `branch_id=eq.${st.branch}`, refresh);
    }
  }

  const css = `<style id="floor-css">
    .fp-canvas{position:relative;overflow:auto;border:1px solid var(--border);border-radius:var(--radius-lg);background-image:linear-gradient(var(--border) 1px,transparent 1px),linear-gradient(90deg,var(--border) 1px,transparent 1px);background-size:${GRID * 2}px ${GRID * 2}px}
    .fp-table{position:absolute;display:flex;flex-direction:column;align-items:center;justify-content:center;color:#fff;font-weight:700;user-select:none;cursor:pointer;box-shadow:0 1px 4px rgba(0,0,0,.25);border:2px solid transparent;text-align:center;line-height:1.25;padding:4px}
    .fp-table.round{border-radius:50%}.fp-table.sel{border-color:#fff;outline:3px solid var(--brand)}.fp-table.child{opacity:.45;border:2px dashed #fff}
    .fp-table:focus-visible{outline:3px solid var(--brand);outline-offset:2px}
    .fp-table small{font-weight:500;font-size:11px;opacity:.95}.fp-handle{position:absolute;right:0;bottom:0;width:20px;height:20px;background:rgba(255,255,255,.85);cursor:nwse-resize;border-radius:6px 0 6px 0}
    [dir="rtl"] .fp-handle{right:auto;left:0;border-radius:0 6px 0 6px}
    .fp-legend{display:flex;flex-wrap:wrap;gap:10px}
    .fp-legend span{display:inline-flex;align-items:center;gap:7px;font-size:13px;color:var(--text-muted);background:var(--bg-elevated);border:1px solid var(--border);border-radius:999px;padding:6px 12px 6px 8px}
    [dir="rtl"] .fp-legend span{padding:6px 8px 6px 12px}
    .fp-legend i{width:12px;height:12px;border-radius:50%;display:inline-block}
    .fp-toolbar select,.fp-toolbar input,.fp-side select{min-height:44px;font-size:15px}
    .fp-group{display:grid;gap:4px}.fp-group label{font-size:12.5px;color:var(--text-muted);font-weight:600}
    .fp-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding-top:10px;margin-top:10px;border-top:1px solid var(--border)}
    .fp-side-card{border-radius:var(--radius-lg);background:var(--bg-elevated);border:1px solid var(--border);padding:18px}
  </style>`;

  function render(floors) {
    if (!document.getElementById("floor-css")) document.head.insertAdjacentHTML("beforeend", css);
    const visible = st.tables.filter((x) => x.floor === st.floor);
    const w = Math.max(900, ...visible.map((x) => Number(x.pos_x) + Number(x.width) + 60)), h = Math.max(460, ...visible.map((x) => Number(x.pos_y) + Number(x.height) + 60));
    root.innerHTML = `
      <div class="mb-2"><h2 class="mk-h" style="font-size:22px;margin:0">${t("title")}</h2><p class="mk-sub" style="margin:4px 0 0">${t("subtitle")}</p></div>
      <div class="flex justify-between items-center mb-3" style="flex-wrap:wrap;gap:10px">
        <div class="flex gap-2" style="flex-wrap:wrap;align-items:center">
          ${!staff.branch_id && st.branches.length > 1 ? `<select id="fp-branch" aria-label="${t("branch")}">${st.branches.map((b) => `<option value="${b.id}" ${b.id === st.branch ? "selected" : ""}>${escapeHtml(b.name)}</option>`).join("")}</select>` : ""}
          <select id="fp-floor" aria-label="${t("floor")}">${(floors.length ? floors : [0]).map((f) => `<option value="${f}" ${f === st.floor ? "selected" : ""}>${t("floor")} ${f}</option>`).join("")}</select></div>
        ${canEdit ? `<button class="mk-btn" id="fp-mode">${st.mode === "edit" ? "✓ " + t("exit_edit") : "✏️ " + t("edit_layout")}</button>` : ""}</div>
      <div class="fp-legend mb-3">${Object.entries(COLORS).map(([k, c]) => `<span><i style="background:${c}"></i>${i18n.t("tables." + k.toLowerCase())}</span>`).join("")}</div>
      ${st.mode === "edit" ? toolbar() : ""}
      <div class="fp-canvas" id="fp-canvas" style="height:${Math.min(h, 760)}px" role="application" aria-label="${t("title")}"><div style="position:relative;width:${w}px;height:${h}px" id="fp-inner">
        ${visible.map(tileHtml).join("") || `<div class="empty-state" style="position:absolute;inset:0">${t("no_tables")}</div>`}</div></div>
      <div id="fp-side" class="mt-3"></div>`;
    root.querySelector("#fp-branch")?.addEventListener("change", (e) => { st.branch = e.target.value; st.subscribed = false; st.dirty.clear(); load(); });
    root.querySelector("#fp-floor").addEventListener("change", (e) => { st.floor = Number(e.target.value); render([...new Set(st.tables.map((x) => x.floor))].sort((a, b) => a - b)); });
    root.querySelector("#fp-mode")?.addEventListener("click", toggleMode);
    wireTiles();
    if (st.mode === "edit") wireToolbar(); else renderSide();
  }

  function tileHtml(x) {
    const eff = st.mode === "edit" ? x.status : x.effective_status;
    const child = !!x.merged_into;
    const primary = child ? tableById(x.merged_into) : null;
    const dirty = st.dirty.get(x.id) || {};
    const v = { ...x, ...dirty };
    return `<div class="fp-table ${v.shape === "ROUND" ? "round" : ""} ${st.selected === x.id ? "sel" : ""} ${child ? "child" : ""}" data-tid="${x.id}" tabindex="0" role="button"
      aria-label="${escapeHtml(x.label)}, ${i18n.t("tables." + eff.toLowerCase())}" style="left:${v.pos_x}px;top:${v.pos_y}px;width:${v.width}px;height:${v.height}px;background:${COLORS[eff] || "#666"};transform:rotate(${v.rotation}deg);border-radius:${v.shape === "ROUND" ? "50%" : "10px"}">
      <span>${escapeHtml(x.label)}</span><small>${x.merged_children?.length ? `${x.group_capacity}` : v.capacity} 👤${x.merged_children?.length ? ` +${x.merged_children.length}` : ""}</small>
      ${child ? `<small>→ ${escapeHtml(primary?.label || "")}</small>` : ""}${!child && x.reservation_name && st.mode === "live" ? `<small>📅 ${new Date(x.reservation_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</small>` : ""}
      ${st.mode === "edit" ? `<span class="fp-handle" data-handle="${x.id}" aria-label="${t("resize")}"></span>` : ""}</div>`;
  }

  function toolbar() {
    const x = st.selected ? { ...tableById(st.selected), ...(st.dirty.get(st.selected) || {}) } : null;
    const group = (label, id, field) => `<div class="fp-group"><label for="${id}">${label}</label>${field}</div>`;
    return `<div class="mk-card mb-3 fp-toolbar">
      <div class="flex justify-between items-center" style="flex-wrap:wrap;gap:10px"><p class="mk-sub" style="margin:0">${t("edit_hint")}</p><button class="mk-btn" id="fp-add">${IC_PLUS} ${t("add_table")}</button></div>
      ${x ? `<div class="flex gap-3 mt-3" style="flex-wrap:wrap">
        ${group(t("number"), "fp-label", `<input id="fp-label" value="${escapeHtml(x.label)}" style="width:100px" maxlength="20">`)}
        ${group(t("shape"), "fp-shape", `<select id="fp-shape">${["RECT", "SQUARE", "ROUND"].map((s) => `<option value="${s}" ${x.shape === s ? "selected" : ""}>${t("shape_" + s.toLowerCase())}</option>`).join("")}</select>`)}
        ${group(t("seats"), "fp-seats", `<input id="fp-seats" type="number" min="1" max="100" value="${x.capacity}" style="width:80px">`)}
        ${group(t("area"), "fp-area", `<input id="fp-area" list="fp-areas" value="${escapeHtml(x.area || "")}" style="width:130px"><datalist id="fp-areas">${AREAS.map((a) => `<option>${a}</option>`).join("")}</datalist>`)}
        ${group(t("floor"), "fp-flr", `<input id="fp-flr" type="number" value="${x.floor}" style="width:70px">`)}
        <div class="fp-group"><label>${t("rotate")}</label><div class="flex gap-1"><button class="mk-btn" id="fp-rot-l" aria-label="${t("rotate")} −15°" style="padding:0 14px">↺</button><button class="mk-btn" id="fp-rot-r" aria-label="${t("rotate")} +15°" style="padding:0 14px">↻</button></div></div>
      </div>
      <div class="fp-actions"><button class="mk-btn" id="fp-del" style="color:var(--danger);border-color:var(--danger)">🗑 ${i18n.t("common.delete")}</button><span style="flex:1"></span>
        ${st.dirty.size ? `<span class="badge badge-warning">${st.dirty.size} ${t("unsaved")}</span>` : ""}
        <button class="mk-btn" id="fp-discard" ${st.dirty.size ? "" : "disabled"}>${t("discard")}</button><button class="btn btn-primary" id="fp-save" ${st.dirty.size ? "" : "disabled"}>${i18n.t("common.save")}</button></div>`
        : `<p class="mk-hint mt-2" style="margin:0">${t("select_hint")}</p>
        <div class="fp-actions">${st.dirty.size ? `<span class="badge badge-warning">${st.dirty.size} ${t("unsaved")}</span>` : ""}<span style="flex:1"></span><button class="mk-btn" id="fp-discard" ${st.dirty.size ? "" : "disabled"}>${t("discard")}</button><button class="btn btn-primary" id="fp-save" ${st.dirty.size ? "" : "disabled"}>${i18n.t("common.save")}</button></div>`}
      </div>`;
  }

  const patch = (id, o) => { const cur = st.dirty.get(id) || {}; st.dirty.set(id, { ...cur, ...o }); };
  function refreshEdit() { render([...new Set(st.tables.map((x) => x.floor))].sort((a, b) => a - b)); }

  function wireToolbar() {
    const $ = (s) => root.querySelector(s), cur = () => ({ ...tableById(st.selected), ...(st.dirty.get(st.selected) || {}) });
    $("#fp-add").addEventListener("click", async () => {
      const label = await ui.promptDialog(t("new_label"), { inputType: "text" });
      if (!label?.trim()) return;
      try { const nt = await createTable({ restaurant_id: staff.restaurant_id, branch_id: st.branch, label: label.trim(), capacity: 4, floor: st.floor, pos_x: 40, pos_y: 40 }); st.selected = nt.id; ui.toastSuccess(t("saved")); const keep = new Map(st.dirty); st.dirty.clear(); await load(); keep.forEach((v, k) => st.dirty.set(k, v)); refreshEdit(); }
      catch (e) { fail(e); }
    });
    $("#fp-shape")?.addEventListener("change", (e) => { patch(st.selected, { shape: e.target.value, ...(e.target.value !== "RECT" ? { height: cur().width } : {}) }); refreshEdit(); });
    $("#fp-seats")?.addEventListener("change", (e) => { patch(st.selected, { capacity: clamp(Number(e.target.value) || 1, 1, 100) }); refreshEdit(); });
    $("#fp-area")?.addEventListener("change", (e) => { patch(st.selected, { area: e.target.value.trim() }); refreshEdit(); });
    $("#fp-flr")?.addEventListener("change", (e) => { patch(st.selected, { floor: Number(e.target.value) || 0 }); refreshEdit(); });
    $("#fp-rot-l")?.addEventListener("click", () => { patch(st.selected, { rotation: (cur().rotation + 345) % 360 }); refreshEdit(); });
    $("#fp-rot-r")?.addEventListener("click", () => { patch(st.selected, { rotation: (cur().rotation + 15) % 360 }); refreshEdit(); });
    $("#fp-label")?.addEventListener("change", async (e) => { try { await updateTable(st.selected, { label: e.target.value.trim() }); ui.toastSuccess(t("saved")); const keep = new Map(st.dirty); st.dirty.clear(); await load(); keep.forEach((v, k) => st.dirty.set(k, v)); refreshEdit(); } catch (err) { fail(/duplicate|unique/i.test(err.message) ? new Error("duplicate key") : err); } });
    $("#fp-del")?.addEventListener("click", async () => {
      if (!(await ui.confirmDialog(t("delete_confirm"), { danger: true }))) return;
      try { await deleteTable(st.selected); st.dirty.delete(st.selected); st.selected = null; const keep = new Map(st.dirty); st.dirty.clear(); await load(); keep.forEach((v, k) => st.dirty.set(k, v)); refreshEdit(); } catch (e) { fail(e); }
    });
    $("#fp-discard").addEventListener("click", () => { st.dirty.clear(); load(); });
    $("#fp-save").addEventListener("click", async (ev) => {
      ev.currentTarget.disabled = true;
      try { await F.saveFloorLayout(st.branch, [...st.dirty].map(([id, v]) => ({ id, ...v }))); st.dirty.clear(); ui.toastSuccess(t("saved")); await load(); }
      catch (e) { ev.currentTarget.disabled = false; fail(e); }
    });
  }

  // Sürükle/boyutlandır (pointer events: fare + dokunmatik) ve ok tuşlarıyla hassas taşıma (Shift = 10 birim).
  function wireTiles() {
    const inner = root.querySelector("#fp-inner");
    if (!inner) return;
    inner.querySelectorAll(".fp-table").forEach((el) => {
      const id = el.dataset.tid;
      el.addEventListener("click", (e) => { if (e.target.dataset.handle || el._moved) return; st.selected = id; st.mode === "edit" ? refreshEdit() : (inner.querySelectorAll(".fp-table").forEach((n) => n.classList.toggle("sel", n.dataset.tid === id)), renderSide()); });
      el.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); el.click(); return; }
        if (st.mode !== "edit" || !e.key.startsWith("Arrow")) return;
        e.preventDefault();
        const step = e.shiftKey ? GRID * 2 : GRID, cur = { ...tableById(id), ...(st.dirty.get(id) || {}) };
        patch(id, { pos_x: clamp(Number(cur.pos_x) + (e.key === "ArrowRight" ? step : e.key === "ArrowLeft" ? -step : 0), 0, 4000), pos_y: clamp(Number(cur.pos_y) + (e.key === "ArrowDown" ? step : e.key === "ArrowUp" ? -step : 0), 0, 4000) });
        st.selected = id; refreshEdit(); root.querySelector(`[data-tid="${id}"]`)?.focus();
      });
      if (st.mode !== "edit") return;
      const start = (e, resize) => {
        e.preventDefault(); e.stopPropagation();
        const cur = { ...tableById(id), ...(st.dirty.get(id) || {}) }, sx = e.clientX, sy = e.clientY;
        st.selected = id; el._moved = false; el.setPointerCapture?.(e.pointerId);
        const move = (m) => {
          const dx = m.clientX - sx, dy = m.clientY - sy;
          if (Math.abs(dx) + Math.abs(dy) > 3) el._moved = true;
          if (resize) { const nw = clamp(snap(Number(cur.width) + dx), 40, 600), nh = cur.shape === "RECT" ? clamp(snap(Number(cur.height) + dy), 40, 600) : nw; patch(id, { width: nw, height: nh }); el.style.width = nw + "px"; el.style.height = nh + "px"; }
          else { const nx = clamp(snap(Number(cur.pos_x) + dx), 0, 4000), ny = clamp(snap(Number(cur.pos_y) + dy), 0, 4000); patch(id, { pos_x: nx, pos_y: ny }); el.style.left = nx + "px"; el.style.top = ny + "px"; }
        };
        const up = () => { el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up); setTimeout(() => { el._moved = false; refreshEdit(); }, 0); };
        el.addEventListener("pointermove", move); el.addEventListener("pointerup", up);
      };
      el.addEventListener("pointerdown", (e) => start(e, !!e.target.dataset.handle));
    });
  }

  async function toggleMode() {
    if (st.mode === "edit" && st.dirty.size && !(await ui.confirmDialog(t("discard_confirm"), { danger: true }))) return; // kaydedilmemiş değişiklik uyarısı
    st.mode = st.mode === "edit" ? "live" : "edit"; st.dirty.clear(); st.selected = null; load();
  }

  // Canlı mod yan paneli: masa bilgisi + işlemler
  function renderSide() {
    const el = root.querySelector("#fp-side"); if (!el) return;
    const x = st.selected ? tableById(st.selected) : null;
    if (!x) { el.innerHTML = `<div class="text-faint text-sm">${t("select_hint")}</div>`; return; }
    const busy = x.open_orders > 0 || x.open_since;
    const mins = x.open_since ? Math.round((Date.now() - new Date(x.open_since)) / 60000) : null;
    el.innerHTML = `<div class="fp-side-card"><div class="flex justify-between items-center" style="flex-wrap:wrap;gap:8px"><div><b style="font-size:18px">${escapeHtml(x.label)}</b> <span class="badge badge-neutral">${i18n.t("tables." + x.effective_status.toLowerCase())}</span>
      <div class="text-faint text-sm">${x.group_capacity} ${t("seats")}${x.area ? ` · ${escapeHtml(x.area)}` : ""}${x.open_orders ? ` · ${x.open_orders} ${t("open_orders")}` : ""}${mins != null ? ` · ${mins} ${t("minutes")}` : ""}${x.reservation_name ? ` · 📅 ${escapeHtml(x.reservation_name)} (${x.reservation_guests})` : ""}</div></div>
      <div class="flex gap-1" style="flex-wrap:wrap">
        ${!x.merged_into && !busy ? `<button class="btn btn-secondary btn-sm" data-fa="merge">${t("merge")}</button>` : ""}
        ${x.merged_children?.length ? `<button class="btn btn-secondary btn-sm" data-fa="split">${t("split")}</button>` : ""}
        ${busy && !x.merged_into && !x.merged_children?.length ? `<button class="btn btn-secondary btn-sm" data-fa="transfer">${t("transfer")}</button>` : ""}</div></div></div>`;
    el.querySelectorAll("[data-fa]").forEach((b) => b.addEventListener("click", () => action(b.dataset.fa, x)));
  }

  async function action(a, x) {
    try {
      if (a === "split") { if (!(await ui.confirmDialog(t("split_confirm")))) return; await F.splitTables(x.id); ui.toastSuccess(t("saved")); return load(); }
      const free = st.tables.filter((y) => y.id !== x.id && !y.merged_into && !y.merged_children?.length && !y.open_orders && !y.open_since);
      if (!free.length) return ui.toastError(t("no_free_tables"));
      ui.openModal(a === "merge" ? t("merge") : t("transfer"), a === "merge"
        ? `<p class="text-sm text-muted">${t("merge_hint")}</p>${free.map((y) => `<label class="flex items-center gap-2 mt-1"><input type="checkbox" data-mt="${y.id}"> ${escapeHtml(y.label)} (${y.capacity})</label>`).join("")}<button class="btn btn-primary btn-block mt-3" id="fa-go">${t("merge")}</button>`
        : `<p class="text-sm text-muted">${t("transfer_hint")}</p>${free.filter((y) => ["AVAILABLE", "RESERVED"].includes(y.status)).map((y) => `<button class="btn btn-secondary btn-block mt-1" data-tt="${y.id}">${escapeHtml(y.label)} (${y.capacity})</button>`).join("")}`);
      mb().querySelector("#fa-go")?.addEventListener("click", async () => {
        const ids = [...mb().querySelectorAll("[data-mt]:checked")].map((c) => c.dataset.mt);
        if (!ids.length) return;
        try { await F.mergeTables(x.id, ids); ui.toastSuccess(t("saved")); ui.closeModal(); load(); } catch (e) { fail(e); }
      });
      mb().querySelectorAll("[data-tt]").forEach((b) => b.addEventListener("click", async () => { try { await F.transferTable(x.id, b.dataset.tt); ui.toastSuccess(t("saved")); ui.closeModal(); st.selected = b.dataset.tt; load(); } catch (e) { fail(e); } }));
    } catch (e) { fail(e); }
  }

  return { load };
}
