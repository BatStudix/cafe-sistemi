// Rezervasyonlar: gün görünümü, oluştur/düzenle, uygun masa önerisi, oturt, durum akışı. Çift rezervasyon/kapasite sunucuda (migration 0045).
import { i18n } from "../../i18n/i18n.js";
import { supabase } from "../../supabase/client.js";
import { escapeHtml } from "../../utils/format.js";
import { serverErrorMessage } from "../../utils/serverErrors.js";
import { todayInTz, zonedTimeToIso } from "../../utils/dateRange.js";
import { subscribeToTable } from "../../services/realtime.js";
import * as R from "../../services/reservations.js";

const t = (k) => i18n.t(`res.${k}`);
const BADGE = { PENDING: "badge-warning", CONFIRMED: "badge-info", SEATED: "badge-success", COMPLETED: "badge-neutral", CANCELLED: "badge-danger", NO_SHOW: "badge-danger" };
const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

export function createReservationsPanel({ root, staff, ui, onChange }) {
  const st = { tz: "Europe/Istanbul", date: null, branch: staff.branch_id || "", branches: [], rows: [], tables: [], ready: false, subscribed: false };
  const mb = () => document.getElementById("modal-body");
  const fail = (e) => ui.toastError(serverErrorMessage(e));
  const timeOf = (iso) => new Intl.DateTimeFormat("en-GB", { timeZone: st.tz, hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
  const dateOf = (iso) => new Intl.DateTimeFormat("en-CA", { timeZone: st.tz }).format(new Date(iso));

  async function init() {
    const [{ data: rest }, { data: br }] = await Promise.all([supabase.from("restaurants").select("timezone").eq("id", staff.restaurant_id).maybeSingle(), supabase.from("branches").select("id, name").eq("restaurant_id", staff.restaurant_id).order("name")]);
    st.tz = rest?.timezone || st.tz; st.branches = br || []; st.date = todayInTz(st.tz);
    if (!st.branch) st.branch = st.branches[0]?.id || "";
    st.ready = true;
  }

  async function load() {
    if (!st.ready) await init();
    if (!st.branch) { root.innerHTML = `<div class="empty-state">${t("no_branch")}</div>`; return; }
    root.innerHTML = `<div class="empty-state">${i18n.t("common.loading")}</div>`;
    try {
      const [rows, tables] = await Promise.all([R.fetchReservations(st.branch, { from: zonedTimeToIso(st.date, "00:00", st.tz), to: zonedTimeToIso(addDays(st.date, 1), "00:00", st.tz) }),
        supabase.from("tables").select("id, label, capacity, merged_into").eq("branch_id", st.branch).is("merged_into", null).order("label").then((r) => r.data || [])]);
      st.rows = rows; st.tables = tables; render();
      if (!st.subscribed) { st.subscribed = true; subscribeToTable("reservations", `branch_id=eq.${st.branch}`, () => {
        clearTimeout(st.refreshTimer);
        st.refreshTimer = setTimeout(() => { const modalOpen = !document.getElementById("modal-overlay")?.classList.contains("hidden"); if (root.isConnected && root.offsetParent !== null && !modalOpen) load(); }, 400);
      }); }
    } catch (e) { root.innerHTML = `<div class="empty-state">${serverErrorMessage(e)}</div>`; }
  }

  function actions(r) {
    const past = new Date(r.reserved_at) <= new Date();
    const b = (a, label, cls = "btn-secondary") => `<button class="btn ${cls} btn-sm" data-ra="${a}" data-id="${r.id}">${label}</button>`;
    if (r.status === "PENDING") return b("confirm", t("confirm"), "btn-primary") + b("seat", t("seat")) + b("edit", i18n.t("common.edit")) + b("cancel", i18n.t("common.cancel"));
    if (r.status === "CONFIRMED") return b("seat", t("seat"), "btn-primary") + b("edit", i18n.t("common.edit")) + (past ? b("noshow", t("no_show")) : "") + b("cancel", i18n.t("common.cancel"));
    if (r.status === "SEATED") return b("complete", t("complete"), "btn-primary");
    return "";
  }

  function render() {
    const total = st.rows.filter((r) => ["PENDING", "CONFIRMED", "SEATED"].includes(r.status)).reduce((s, r) => s + r.guests, 0);
    root.innerHTML = `
      <div class="flex justify-between items-center mb-3" style="flex-wrap:wrap;gap:8px"><h3>${t("title")}</h3><button class="btn btn-primary" id="rs-add">+ ${t("add")}</button></div>
      <div class="flex gap-2 mb-3" style="flex-wrap:wrap;align-items:center">
        <button class="btn btn-secondary btn-sm" id="rs-prev" aria-label="${t("prev_day")}" aria-label="${i18n.t('common.back')}">‹</button><input type="date" id="rs-date" value="${st.date}" aria-label="${t("date")}"><button class="btn btn-secondary btn-sm" id="rs-next" aria-label="${t("next_day")}" aria-label="${i18n.t('common.next')}">›</button>
        <button class="btn btn-ghost btn-sm" id="rs-today">${t("today")}</button>
        ${!staff.branch_id && st.branches.length > 1 ? `<select id="rs-branch" aria-label="${t("branch")}">${st.branches.map((b) => `<option value="${b.id}" ${b.id === st.branch ? "selected" : ""}>${escapeHtml(b.name)}</option>`).join("")}</select>` : ""}
        <span class="text-faint text-sm">${st.rows.length} ${t("reservations")} · ${total} ${t("guests")}</span></div>
      ${st.rows.length ? st.rows.map((r) => `<div class="card mt-2" style="${["CANCELLED", "NO_SHOW", "COMPLETED"].includes(r.status) ? "opacity:.6" : ""}"><div class="flex justify-between items-center" style="flex-wrap:wrap;gap:8px">
        <div><b style="font-size:18px">${timeOf(r.reserved_at)}</b> · <b>${escapeHtml(r.customer_name)}</b> · ${r.guests} ${t("guests")} <span class="badge ${BADGE[r.status]}">${t("st_" + r.status.toLowerCase())}</span> ${r.source === "ONLINE" ? `<span class="badge badge-neutral">🌐 ${t("online")}</span>` : ""}
          <div class="text-faint text-sm">${r.tables?.label ? `${t("table")} ${escapeHtml(r.tables.label)}` : `<span style="color:var(--warning)">${t("no_table")}</span>`}${r.phone ? ` · ${escapeHtml(r.phone)}` : ""}${r.notes ? ` · 📝 ${escapeHtml(r.notes)}` : ""}</div></div>
        <div class="flex gap-1" style="flex-wrap:wrap">${actions(r)}</div></div></div>`).join("") : `<div class="empty-state"><div class="icon">📅</div><div>${t("none")}</div></div>`}`;
    root.querySelector("#rs-add").addEventListener("click", () => modal(null));
    const go = (d) => { st.date = d; load(); };
    root.querySelector("#rs-prev").addEventListener("click", () => go(addDays(st.date, -1)));
    root.querySelector("#rs-next").addEventListener("click", () => go(addDays(st.date, 1)));
    root.querySelector("#rs-today").addEventListener("click", () => go(todayInTz(st.tz)));
    root.querySelector("#rs-date").addEventListener("change", (e) => e.target.value && go(e.target.value));
    root.querySelector("#rs-branch")?.addEventListener("change", (e) => { st.branch = e.target.value; load(); });
    root.querySelectorAll("[data-ra]").forEach((b) => b.addEventListener("click", () => act(b.dataset.ra, st.rows.find((x) => x.id === b.dataset.id))));
  }

  async function act(a, r) {
    try {
      if (a === "edit") return modal(r);
      if (a === "confirm") await R.setReservationStatus(r.id, "CONFIRMED");
      else if (a === "complete") await R.setReservationStatus(r.id, "COMPLETED");
      else if (a === "noshow") { if (!(await ui.confirmDialog(t("no_show_confirm"), { danger: true }))) return; await R.setReservationStatus(r.id, "NO_SHOW"); }
      else if (a === "cancel") { if (!(await ui.confirmDialog(t("cancel_confirm"), { danger: true }))) return; await R.setReservationStatus(r.id, "CANCELLED"); }
      else if (a === "seat") {
        let tableId = r.table_id;
        if (!tableId) { tableId = await pickTable(r); if (!tableId) return; }
        await R.seatReservation(r.id, tableId);
        ui.toastSuccess(t("seated"));
      }
      onChange?.(); load();
    } catch (e) { fail(e); }
  }

  // Masasız rezervasyonu oturturken uygun masa seç (öneri listesi).
  async function pickTable(r) {
    const sug = await R.suggestTables(st.branch, new Date().toISOString(), r.guests, 60).catch(() => []);
    if (!sug.length) { ui.toastError(t("no_suggestion")); return null; }
    return new Promise((resolve) => {
      ui.openModal(t("pick_table"), `<div>${sug.map((s) => `<button class="btn btn-secondary btn-block mt-1" data-pick="${s.table_id}">${escapeHtml(s.label)} · ${s.capacity} ${t("seats")}${s.area ? ` · ${escapeHtml(s.area)}` : ""}</button>`).join("")}</div>`);
      mb().querySelectorAll("[data-pick]").forEach((b) => b.addEventListener("click", () => { ui.closeModal(); resolve(b.dataset.pick); }));
    });
  }

  function modal(r) {
    const d = r ? dateOf(r.reserved_at) : st.date, tm = r ? timeOf(r.reserved_at) : "19:00";
    ui.openModal(r ? t("edit") : t("add"), `
      <div class="flex gap-2"><div class="field" style="flex:2"><label for="r-name">${t("name")}</label><input id="r-name" maxlength="120" value="${escapeHtml(r?.customer_name || "")}"></div><div class="field" style="flex:1"><label for="r-guests">${t("guests")}</label><input id="r-guests" type="number" min="1" max="100" value="${r?.guests || 2}"></div></div>
      <div class="field mt-2"><label for="r-phone">${t("phone")}</label><input id="r-phone" type="tel" maxlength="40" value="${escapeHtml(r?.phone || "")}"></div>
      <div class="flex gap-2 mt-2"><div class="field" style="flex:1"><label for="r-date">${t("date")}</label><input id="r-date" type="date" value="${d}"></div><div class="field" style="flex:1"><label for="r-time">${t("time")}</label><input id="r-time" type="time" value="${tm}"></div><div class="field" style="flex:1"><label for="r-dur">${t("duration")}</label><input id="r-dur" type="number" min="15" max="480" step="15" value="${r?.duration_minutes || 90}"></div></div>
      <div class="field mt-2"><label for="r-table">${t("table")}</label><div class="flex gap-2"><select id="r-table" style="flex:1"><option value="">${t("no_table")}</option>${st.tables.map((x) => `<option value="${x.id}" ${r?.table_id === x.id ? "selected" : ""}>${escapeHtml(x.label)} (${x.capacity})</option>`).join("")}</select><button type="button" class="btn btn-secondary btn-sm" id="r-suggest">${t("suggest")}</button></div><div id="r-sug" class="text-sm mt-1"></div></div>
      <div class="field mt-2"><label for="r-notes">${t("notes")}</label><input id="r-notes" maxlength="500" value="${escapeHtml(r?.notes || "")}"></div>
      ${r ? "" : `<label class="flex items-center gap-2 mt-2"><input type="checkbox" id="r-confirm" checked> ${t("confirm_now")}</label>`}
      <button class="btn btn-primary btn-block mt-3" id="r-save">${i18n.t("common.save")}</button>`);
    const $ = (x) => mb().querySelector(x);
    const atIso = () => zonedTimeToIso($("#r-date").value, $("#r-time").value || "19:00", st.tz);
    $("#r-suggest").addEventListener("click", async () => {
      try {
        const sug = await R.suggestTables(st.branch, atIso(), $("#r-guests").value, $("#r-dur").value);
        $("#r-sug").innerHTML = sug.length ? sug.slice(0, 6).map((s) => `<button type="button" class="btn btn-ghost btn-sm" data-sug="${s.table_id}">${escapeHtml(s.label)} · ${s.capacity}</button>`).join("") : `<span class="text-faint">${t("no_suggestion")}</span>`;
        $("#r-sug").querySelectorAll("[data-sug]").forEach((x) => x.addEventListener("click", () => { $("#r-table").value = x.dataset.sug; }));
      } catch (e) { fail(e); }
    });
    $("#r-save").addEventListener("click", async (ev) => {
      if (!$("#r-name").value.trim()) return ui.toastError(t("name_required"));
      const v = { name: $("#r-name").value, phone: $("#r-phone").value, guests: $("#r-guests").value, at: atIso(), tableId: $("#r-table").value, notes: $("#r-notes").value, duration: $("#r-dur").value };
      ev.currentTarget.disabled = true;
      try { if (r) await R.updateReservation(r.id, v); else await R.createReservation(st.branch, { ...v, confirm: $("#r-confirm").checked }); ui.toastSuccess(t("saved")); ui.closeModal(); onChange?.(); load(); }
      catch (e) { ev.currentTarget.disabled = false; fail(e); }
    });
  }

  return { load };
}
