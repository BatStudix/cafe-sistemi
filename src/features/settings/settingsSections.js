// Kapsamlı ayarlar: restoran profili, şubeler + çalışma saatleri, ödeme yöntemleri, bildirim tercihleri, yazıcı/fiş şablonları,
// veri dışa aktarma ve veri güvenliği. Her kaydetme HATA KONTROLLÜDÜR (başarısızsa başarı gösterilmez). Yetki/RLS sunucuda.
import { i18n } from "../../i18n/i18n.js";
import { supabase } from "../../supabase/client.js";
import { escapeHtml } from "../../utils/format.js";
import { serverErrorMessage } from "../../utils/serverErrors.js";
import { toCsv, downloadCsv } from "../../utils/csv.js";
import { presetRange, todayInTz } from "../../utils/dateRange.js";
import { logAuditEvent } from "../../services/analytics.js";
import * as X from "../../services/exports.js";
import { getNotifPrefs, saveNotifPrefs, NOTIFICATION_TYPES } from "../notifications/notificationCenter.js";
import { buildReceipt, renderText, DEFAULT_TEMPLATE } from "../printing/receiptModel.js";
import { printDocument } from "../printing/printService.js";

const t = (k) => i18n.t(`set.${k}`);
const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const CURRENCIES = ["TRY", "USD", "EUR", "GBP", "SAR", "AED", "EGP", "JOD", "KWD", "QAR"];
const must = (r) => { if (r.error) throw r.error; return r; };

export function mountSettingsSections({ root, staff, ui }) {
  const fail = (e) => ui.toastError(serverErrorMessage(e));
  const ok = () => ui.toastSuccess(t("saved"));
  const mb = () => document.getElementById("modal-body");
  const card = (id, title, body = "") => { const d = document.createElement("div"); d.className = "card mt-3"; d.id = id; d.innerHTML = `<div class="card-title">${title}</div><div class="body mt-2">${body || i18n.t("common.loading")}</div>`; root.appendChild(d); return d.querySelector(".body"); };
  const guard = (btn, fn) => btn.addEventListener("click", async () => { btn.disabled = true; try { await fn(); } catch (e) { fail(e); } btn.disabled = false; });

  restaurantCard(); branchesCard(); paymentsCard(); notificationsCard(); printingCard(); exportCard(); safetyCard();

  /* ------------------------------ Restoran profili ------------------------------ */
  async function restaurantCard() {
    const box = card("set-restaurant", t("restaurant"));
    const { data: r, error: rErr } = await supabase.from("restaurants").select("*").eq("id", staff.restaurant_id).maybeSingle();
    if (!r) { box.innerHTML += `<div class="empty-state">${escapeHtml(serverErrorMessage(rErr || "not found"))}</div>`; return; }
    const tzs = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : ["Europe/Istanbul", "UTC"];
    box.innerHTML = `
      <div class="flex gap-3" style="align-items:center"><div id="lg-preview" style="width:64px;height:64px;border-radius:12px;background:var(--surface-2);display:flex;align-items:center;justify-content:center;overflow:hidden">${r.logo_url ? `<img src="${escapeHtml(r.logo_url)}" alt="" style="width:100%;height:100%;object-fit:cover">` : "🏪"}</div>
        <div class="field" style="flex:1"><label for="lg-file">${t("logo")}</label><input id="lg-file" type="file" accept="image/*"></div></div>
      <div class="field mt-2"><label for="rs-name">${t("name")}</label><input id="rs-name" value="${escapeHtml(r.name)}" maxlength="120"></div>
      <div class="flex gap-2 mt-2"><div class="field" style="flex:1"><label for="rs-phone">${t("phone")}</label><input id="rs-phone" type="tel" value="${escapeHtml(r.phone || "")}"></div><div class="field" style="flex:2"><label for="rs-address">${t("address")}</label><input id="rs-address" value="${escapeHtml(r.address || "")}"></div></div>
      <div class="flex gap-2 mt-2" style="flex-wrap:wrap"><div class="field" style="flex:1;min-width:130px"><label for="rs-cur">${t("currency")}</label><input id="rs-cur" list="cur-list" value="${escapeHtml(r.default_currency)}" maxlength="3" style="text-transform:uppercase"><datalist id="cur-list">${CURRENCIES.map((c) => `<option>${c}</option>`).join("")}</datalist></div>
        <div class="field" style="flex:2;min-width:180px"><label for="rs-tz">${t("timezone")}</label><input id="rs-tz" list="tz-list" value="${escapeHtml(r.timezone)}"><datalist id="tz-list">${tzs.map((z) => `<option>${z}</option>`).join("")}</datalist></div>
        <div class="field" style="flex:1;min-width:130px"><label for="rs-lang">${t("language")}</label><select id="rs-lang">${["tr", "en", "ar"].map((l) => `<option value="${l}" ${r.default_locale === l ? "selected" : ""}>${{ tr: "Türkçe", en: "English", ar: "العربية" }[l]}</option>`).join("")}</select></div></div>
      <p class="text-faint text-sm mt-1">${t("tz_hint")}</p><button class="btn btn-primary mt-2" id="rs-save">${i18n.t("common.save")}</button>`;
    let logo = r.logo_url;
    box.querySelector("#lg-file").addEventListener("change", async (e) => {
      const f = e.target.files[0]; if (!f) return;
      try {
        logo = await new Promise((res, rej) => { const img = new Image(); img.onload = () => { const c = document.createElement("canvas"), s = 256 / Math.max(img.width, img.height, 1); c.width = Math.round(img.width * Math.min(s, 1)); c.height = Math.round(img.height * Math.min(s, 1)); c.getContext("2d").drawImage(img, 0, 0, c.width, c.height); res(c.toDataURL("image/webp", 0.85)); }; img.onerror = () => rej(new Error("INVALID_IMAGE")); img.src = URL.createObjectURL(f); });
        box.querySelector("#lg-preview").innerHTML = `<img src="${logo}" alt="" style="width:100%;height:100%;object-fit:cover">`;
      } catch (err) { fail(err); }
    });
    guard(box.querySelector("#rs-save"), async () => {
      const tz = box.querySelector("#rs-tz").value.trim();
      try { new Intl.DateTimeFormat("en", { timeZone: tz }); } catch { throw new Error("INVALID_TIMEZONE"); }
      must(await supabase.from("restaurants").update({ name: box.querySelector("#rs-name").value.trim(), phone: box.querySelector("#rs-phone").value.trim() || null, address: box.querySelector("#rs-address").value.trim() || null,
        default_currency: box.querySelector("#rs-cur").value.trim().toUpperCase(), timezone: tz, default_locale: box.querySelector("#rs-lang").value, logo_url: logo }).eq("id", staff.restaurant_id));
      ok();
    });
  }

  /* ---------------------------------- Şubeler ---------------------------------- */
  async function branchesCard() {
    const box = card("set-branches", t("branches"));
    const load = async () => {
      const { data } = await supabase.from("branches").select("*").eq("restaurant_id", staff.restaurant_id).order("name");
      box.innerHTML = (data || []).map((b) => `<div class="flex justify-between items-center mt-1"><div><b>${escapeHtml(b.name)}</b> ${b.is_active ? "" : `<span class="badge badge-neutral">${t("inactive")}</span>`}<div class="text-faint text-sm">${escapeHtml(b.address || "")} ${escapeHtml(b.phone || "")}</div></div><button class="btn btn-secondary btn-sm" data-br="${b.id}">${i18n.t("common.edit")}</button></div>`).join("") + `<p class="text-faint text-sm mt-2">${t("branches_hint")}</p>`;
      box.querySelectorAll("[data-br]").forEach((btn) => btn.addEventListener("click", () => modal(data.find((x) => x.id === btn.dataset.br))));
    };
    const modal = (b) => {
      const oh = b.opening_hours || {};
      ui.openModal(`${t("branch")}: ${b.name}`, `<div class="field"><label for="b-name">${t("name")}</label><input id="b-name" value="${escapeHtml(b.name)}"></div>
        <div class="flex gap-2 mt-2"><div class="field" style="flex:1"><label for="b-phone">${t("phone")}</label><input id="b-phone" value="${escapeHtml(b.phone || "")}"></div><div class="field" style="flex:2"><label for="b-addr">${t("address")}</label><input id="b-addr" value="${escapeHtml(b.address || "")}"></div></div>
        <div class="mt-2"><b>${t("opening_hours")}</b>${DAYS.map((d) => { const v = oh[d] || {}; return `<div class="flex gap-2 items-center mt-1"><span style="width:44px">${t("d_" + d)}</span><label class="text-sm flex items-center gap-1"><input type="checkbox" data-closed="${d}" ${v.closed ? "checked" : ""}> ${t("closed")}</label><input type="time" data-open="${d}" value="${v.open || "09:00"}" aria-label="${t("opens")}" ${v.closed ? "disabled" : ""}><input type="time" data-close="${d}" value="${v.close || "23:00"}" aria-label="${t("closes")}" ${v.closed ? "disabled" : ""}></div>`; }).join("")}</div>
        <label class="flex items-center gap-2 mt-2"><input type="checkbox" id="b-active" ${b.is_active ? "checked" : ""}> ${t("branch_active")}</label><button class="btn btn-primary btn-block mt-3" id="b-save">${i18n.t("common.save")}</button>`);
      mb().querySelectorAll("[data-closed]").forEach((c) => c.addEventListener("change", () => { const d = c.dataset.closed; mb().querySelector(`[data-open="${d}"]`).disabled = c.checked; mb().querySelector(`[data-close="${d}"]`).disabled = c.checked; }));
      guard(mb().querySelector("#b-save"), async () => {
        const hours = {}; for (const d of DAYS) { const closed = mb().querySelector(`[data-closed="${d}"]`).checked; hours[d] = closed ? { closed: true } : { open: mb().querySelector(`[data-open="${d}"]`).value, close: mb().querySelector(`[data-close="${d}"]`).value }; }
        must(await supabase.from("branches").update({ name: mb().querySelector("#b-name").value.trim(), phone: mb().querySelector("#b-phone").value.trim() || null, address: mb().querySelector("#b-addr").value.trim() || null, opening_hours: hours, is_active: mb().querySelector("#b-active").checked }).eq("id", b.id));
        ok(); ui.closeModal(); load();
      });
    };
    load();
  }

  /* ------------------------------ Ödeme yöntemleri ------------------------------ */
  async function paymentsCard() {
    const box = card("set-payments", t("payment_methods"));
    const load = async () => {
      const { data } = await supabase.from("payment_methods").select("*").eq("restaurant_id", staff.restaurant_id).order("name");
      box.innerHTML = `<p class="text-faint text-sm">${t("pm_builtin")}</p>${(data || []).map((m) => `<div class="flex justify-between items-center mt-1"><span>${escapeHtml(m.name)} ${m.is_active ? "" : `<span class="badge badge-neutral">${t("inactive")}</span>`}</span><span><button class="btn btn-ghost btn-sm" data-pm="toggle" data-id="${m.id}">${m.is_active ? t("deactivate") : t("activate")}</button></span></div>`).join("") || `<div class="text-faint text-sm mt-1">${t("pm_none")}</div>`}
        <div class="flex gap-2 mt-2"><input id="pm-name" placeholder="${t("pm_name_ph")}" maxlength="40" aria-label="${t("pm_name_ph")}"><button class="btn btn-secondary btn-sm" id="pm-add">+ ${t("add")}</button></div>`;
      guard(box.querySelector("#pm-add"), async () => { const name = box.querySelector("#pm-name").value.trim(); if (!name) throw new Error("NAME_REQUIRED"); must(await supabase.from("payment_methods").insert({ restaurant_id: staff.restaurant_id, name, type: "OTHER" })); ok(); load(); });
      box.querySelectorAll("[data-pm]").forEach((b) => b.addEventListener("click", async () => { const m = data.find((x) => x.id === b.dataset.id); try { must(await supabase.from("payment_methods").update({ is_active: !m.is_active }).eq("id", m.id)); load(); } catch (e) { fail(e); } }));
    };
    load();
  }

  /* -------------------------------- Bildirimler -------------------------------- */
  function notificationsCard() {
    const box = card("set-notifs", t("notifications")), p = getNotifPrefs();
    box.innerHTML = `<label class="flex items-center gap-2"><input type="checkbox" id="np-sound" ${p.sound ? "checked" : ""}> ${t("n_sound")}</label>
      <label class="flex items-center gap-2 mt-1"><input type="checkbox" id="np-browser" ${p.browser ? "checked" : ""} ${window.Notification ? "" : "disabled"}> ${t("n_browser")}</label><div class="text-faint text-sm" id="np-status"></div>
      <div class="mt-2"><b>${t("n_types")}</b>${NOTIFICATION_TYPES.map((k) => `<label class="flex items-center gap-2 mt-1"><input type="checkbox" data-nt="${k}" ${p.muted.includes(k) ? "" : "checked"}> ${i18n.t("notif.t_" + k, k).replace(/\{\w+\}/g, "…")}</label>`).join("")}</div>
      <p class="text-faint text-sm mt-2">${t("n_device")}</p>`;
    const save = () => saveNotifPrefs({ sound: box.querySelector("#np-sound").checked, browser: box.querySelector("#np-browser").checked, muted: [...box.querySelectorAll("[data-nt]")].filter((c) => !c.checked).map((c) => c.dataset.nt) });
    box.querySelectorAll("input").forEach((i) => i.addEventListener("change", async () => {
      if (i.id === "np-browser" && i.checked && window.Notification && Notification.permission !== "granted") { const r = await Notification.requestPermission(); if (r !== "granted") { i.checked = false; box.querySelector("#np-status").textContent = t("n_denied"); } }
      save(); ok();
    }));
  }

  /* ------------------------------ Yazıcı ve fişler ------------------------------ */
  async function printingCard() {
    const box = card("set-printing", t("printing"));
    const branches = (await supabase.from("branches").select("id, name").eq("restaurant_id", staff.restaurant_id).order("name")).data || [];
    const stations = (await supabase.from("kitchen_stations").select("id, name, branch_id").eq("restaurant_id", staff.restaurant_id)).data || [];
    let branch = staff.branch_id || branches[0]?.id;
    const load = async () => {
      const printers = (await supabase.from("printers").select("*").eq("branch_id", branch).order("name")).data || [];
      box.innerHTML = `${!staff.branch_id && branches.length > 1 ? `<div class="field"><label for="pr-branch">${t("branch")}</label><select id="pr-branch">${branches.map((b) => `<option value="${b.id}" ${b.id === branch ? "selected" : ""}>${escapeHtml(b.name)}</option>`).join("")}</select></div>` : ""}
        <p class="text-faint text-sm">${t("pr_honest")}</p>
        ${printers.map((p) => `<div class="flex justify-between items-center mt-1"><span><b>${escapeHtml(p.name)}</b> <span class="badge badge-neutral">${t("pk_" + p.kind.toLowerCase())}</span> ${p.paper_width}mm · ${t("drv_" + p.driver.toLowerCase())} ${p.is_active ? "" : `<span class="badge badge-neutral">${t("inactive")}</span>`}</span><span><button class="btn btn-secondary btn-sm" data-pr="test" data-id="${p.id}">${t("test_print")}</button><button class="btn btn-ghost btn-sm" data-pr="edit" data-id="${p.id}">${i18n.t("common.edit")}</button><button class="btn btn-ghost btn-sm" data-pr="del" data-id="${p.id}" aria-label="${i18n.t("common.delete")}">✕</button></span></div>`).join("") || `<div class="text-faint text-sm mt-1">${t("pr_none")}</div>`}
        <button class="btn btn-secondary btn-sm mt-2" id="pr-add">+ ${t("add_printer")}</button>
        <div class="mt-3"><b>${t("templates")}</b><div id="tpl-area" class="mt-1"></div></div>`;
      box.querySelector("#pr-branch")?.addEventListener("change", (e) => { branch = e.target.value; load(); });
      box.querySelector("#pr-add").addEventListener("click", () => printerModal(null));
      box.querySelectorAll("[data-pr]").forEach((b) => b.addEventListener("click", async () => {
        const p = printers.find((x) => x.id === b.dataset.id);
        if (b.dataset.pr === "edit") return printerModal(p);
        if (b.dataset.pr === "test") { try { const r = await printDocument({ model: sampleReceipt(), printer: p, branchId: branch }); ui.toastSuccess(r.status === "QUEUED" ? t("queued_no_driver") : t("printed")); } catch (e) { fail(e); } return; }
        if (await ui.confirmDialog(t("del_printer_confirm"), { danger: true })) { try { must(await supabase.from("printers").delete().eq("id", p.id)); load(); } catch (e) { fail(e); } }
      }));
      templateEditor(box.querySelector("#tpl-area"));
    };
    const printerModal = (p) => {
      ui.openModal(p ? t("edit_printer") : t("add_printer"), `<div class="field"><label for="p-name">${t("name")}</label><input id="p-name" value="${escapeHtml(p?.name || "")}" maxlength="40"></div>
        <div class="flex gap-2 mt-2"><div class="field" style="flex:1"><label for="p-kind">${t("kind")}</label><select id="p-kind">${["KITCHEN", "BAR", "CASHIER", "RECEIPT"].map((k) => `<option value="${k}" ${p?.kind === k ? "selected" : ""}>${t("pk_" + k.toLowerCase())}</option>`).join("")}</select></div>
          <div class="field" style="flex:1"><label for="p-width">${t("paper")}</label><select id="p-width"><option value="58" ${p?.paper_width === 58 ? "selected" : ""}>58 mm</option><option value="80" ${p?.paper_width !== 58 ? "selected" : ""}>80 mm</option></select></div></div>
        <div class="field mt-2"><label for="p-driver">${t("driver")}</label><select id="p-driver">${["BROWSER", "NETWORK", "USB", "NONE"].map((k) => `<option value="${k}" ${p?.driver === k ? "selected" : ""}>${t("drv_" + k.toLowerCase())}</option>`).join("")}</select><div class="text-faint text-sm">${t("driver_hint")}</div></div>
        <div class="field mt-2"><label for="p-station">${t("station")}</label><select id="p-station"><option value="">—</option>${stations.filter((s) => s.branch_id === branch).map((s) => `<option value="${s.id}" ${p?.station_id === s.id ? "selected" : ""}>${escapeHtml(s.name)}</option>`).join("")}</select></div>
        <label class="flex items-center gap-2 mt-2"><input type="checkbox" id="p-active" ${p?.is_active !== false ? "checked" : ""}> ${t("active")}</label><button class="btn btn-primary btn-block mt-3" id="p-save">${i18n.t("common.save")}</button>`);
      guard(mb().querySelector("#p-save"), async () => {
        const payload = { restaurant_id: staff.restaurant_id, branch_id: branch, name: mb().querySelector("#p-name").value.trim(), kind: mb().querySelector("#p-kind").value, paper_width: Number(mb().querySelector("#p-width").value), driver: mb().querySelector("#p-driver").value, station_id: mb().querySelector("#p-station").value || null, is_active: mb().querySelector("#p-active").checked };
        if (!payload.name) throw new Error("NAME_REQUIRED");
        must(p ? await supabase.from("printers").update(payload).eq("id", p.id) : await supabase.from("printers").insert(payload)); ok(); ui.closeModal(); load();
      });
    };
    const labels = () => ({ order: t("l_order"), table: t("l_table"), subtotal: t("l_subtotal"), tax: t("l_tax"), discount: t("l_discount"), total: t("l_total"), paid: t("l_paid"), remaining: t("l_remaining"), general: t("l_general"), course: t("l_course") });
    const sampleReceipt = (tpl = {}) => buildReceipt({ restaurant: { name: "Servio Cafe", address: "1 Main Street", phone: "+90 555 000 00 00" }, order: { order_number: 204, table_label: "4", created_at: new Date().toISOString(), subtotal: 620, tax_total: 62, total: 682, discount_total: 0, paid_total: 0 },
      items: [{ quantity: 2, unit_price: 250, menu_items: { name: "Chicken Burger" }, order_item_modifiers: [{ label: "Whole Wheat", price_delta: 20 }], notes: "no onion" }, { quantity: 1, unit_price: 80, menu_items: { name: "Iced Latte" }, order_item_modifiers: [] }], template: tpl, labels: labels() });
    function templateEditor(area) {
      let width = 80, docType = "RECEIPT";
      const draw = async () => {
        const { data } = await supabase.from("receipt_templates").select("config").eq("restaurant_id", staff.restaurant_id).eq("doc_type", docType).eq("paper_width", width).maybeSingle();
        const c = { ...DEFAULT_TEMPLATE, ...(data?.config || {}) };
        area.innerHTML = `<div class="flex gap-2"><select id="tp-doc" aria-label="${t("doc")}"><option value="RECEIPT" ${docType === "RECEIPT" ? "selected" : ""}>${t("doc_receipt")}</option><option value="KITCHEN_TICKET" ${docType === "KITCHEN_TICKET" ? "selected" : ""}>${t("doc_ticket")}</option></select><select id="tp-width" aria-label="${t("paper")}"><option value="58" ${width === 58 ? "selected" : ""}>58 mm</option><option value="80" ${width === 80 ? "selected" : ""}>80 mm</option></select></div>
          <div class="field mt-2"><label for="tp-header">${t("t_header")}</label><input id="tp-header" value="${escapeHtml(c.header)}" maxlength="120"></div><div class="field mt-2"><label for="tp-footer">${t("t_footer")}</label><input id="tp-footer" value="${escapeHtml(c.footer)}" maxlength="160"></div>
          <div class="flex gap-3 mt-2" style="flex-wrap:wrap">${[["show_tax", "t_tax"], ["show_modifiers", "t_mods"], ["show_notes", "t_notes"], ["show_order_number", "t_number"]].map(([k, l]) => `<label class="text-sm flex items-center gap-1"><input type="checkbox" data-tk="${k}" ${c[k] ? "checked" : ""}> ${t(l)}</label>`).join("")}<label class="text-sm">${t("t_copies")} <input id="tp-copies" type="number" min="1" max="5" value="${c.copies}" style="width:60px"></label></div>
          <pre id="tp-preview" style="background:#fff;color:#000;padding:8px;margin-top:8px;font:12px/1.25 'Courier New',monospace;max-width:${width === 58 ? 260 : 380}px;overflow:auto;border-radius:6px"></pre><button class="btn btn-primary btn-sm mt-2" id="tp-save">${i18n.t("common.save")}</button>`;
        const cur = () => ({ header: area.querySelector("#tp-header").value, footer: area.querySelector("#tp-footer").value, copies: Number(area.querySelector("#tp-copies").value || 1), ...Object.fromEntries([...area.querySelectorAll("[data-tk]")].map((x) => [x.dataset.tk, x.checked])) });
        const prev = () => { area.querySelector("#tp-preview").textContent = renderText(sampleReceipt(cur()), width); };
        prev(); area.querySelectorAll("input").forEach((i) => i.addEventListener("input", prev));
        area.querySelector("#tp-doc").addEventListener("change", (e) => { docType = e.target.value; draw(); }); area.querySelector("#tp-width").addEventListener("change", (e) => { width = Number(e.target.value); draw(); });
        guard(area.querySelector("#tp-save"), async () => { must(await supabase.from("receipt_templates").upsert({ restaurant_id: staff.restaurant_id, doc_type: docType, paper_width: width, config: cur(), updated_at: new Date().toISOString() }, { onConflict: "restaurant_id,doc_type,paper_width" })); ok(); });
      };
      draw();
    }
    load();
  }

  /* ------------------------------ Veri dışa aktarma ------------------------------ */
  function exportCard() {
    const box = card("set-export", t("export"));
    const today = todayInTz(Intl.DateTimeFormat().resolvedOptions().timeZone);
    box.innerHTML = `<p class="text-faint text-sm">${t("ex_hint")}</p><div class="flex gap-2" style="flex-wrap:wrap"><div class="field"><label for="ex-from">${t("from")}</label><input id="ex-from" type="date" value="${presetRange("this_month", null).from}"></div><div class="field"><label for="ex-to">${t("to")}</label><input id="ex-to" type="date" value="${today}"></div></div>
      <div class="flex gap-2 mt-2" style="flex-wrap:wrap">${["orders", "sales", "products", "inventory", "expenses", "customers"].map((k) => `<button class="btn btn-secondary btn-sm" data-ex="${k}">⬇ ${t("ex_" + k)}</button>`).join("")}</div>`;
    box.querySelectorAll("[data-ex]").forEach((b) => b.addEventListener("click", async () => {
      const kind = b.dataset.ex, range = { from: box.querySelector("#ex-from").value, to: box.querySelector("#ex-to").value }, rid = staff.restaurant_id, br = staff.branch_id || null;
      if (kind === "customers" && !(await ui.confirmDialog(t("ex_pii"), { danger: false }))) return;
      b.disabled = true;
      try {
        const out = await { orders: () => X.exportOrders(rid, br, range), sales: () => X.exportSales(rid, br, range), products: () => X.exportProducts(rid, br, range), inventory: () => X.exportInventory(rid, br), expenses: () => X.exportExpenses(rid, br, range), customers: () => X.exportCustomers(rid) }[kind]();
        if (!out.rows.length) ui.toastError(t("ex_empty")); else { downloadCsv(out.filename, toCsv(out.columns, out.rows)); ui.toastSuccess(`${out.rows.length} ${t("rows")}`); }
        logAuditEvent({ restaurantId: rid, userId: staff.user_id, action: "DATA_EXPORTED", entity: "exports", metadata: { kind, from: range.from, to: range.to, rows: out.rows.length } });
      } catch (e) { fail(e); }
      b.disabled = false;
    }));
  }

  /* ------------------------------- Veri güvenliği ------------------------------- */
  function safetyCard() {
    const box = card("set-safety", t("safety"));
    box.innerHTML = `<ul class="text-sm" style="padding-inline-start:18px;margin:0">${["s1", "s2", "s3", "s4"].map((k) => `<li class="mt-1">${t(k)}</li>`).join("")}</ul><p class="text-faint text-sm mt-2">${t("s_doc")}</p>`;
  }
}
