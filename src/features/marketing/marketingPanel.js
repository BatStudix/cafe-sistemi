// Müşteri yeniden etkileşim paneli (yönetici): ayarlar + 3/7 gün adımları + istatistik. Sunucu (RPC) izin/plan/doğrulamayı zorlar.
import { i18n } from "../../i18n/i18n.js";
import { escapeHtml } from "../../utils/format.js";
import { serverErrorMessage } from "../../utils/serverErrors.js";
import { getMarketingSettings, saveMarketingSettings, getMarketingStats, fetchActiveCouponCodes, uploadPushIcon } from "../../services/marketing.js";

const t = (k, ...a) => i18n.t(`mkt.${k}`, ...a);
import { LOCALES, toEditable, toPayload, validateSteps, checkIconFile, COUPON_TAIL, bodyLimit, toWindow, fromWindow } from "./marketingModel.js";
const isoDay = (d) => d.toISOString().slice(0, 10);

export function createMarketingPanel({ root, staff, ui }) {
  const st = { s: null, steps: [], coupons: [], stats: null, days: 30, lang: "ar", dirty: false };

  async function load() {
    root.innerHTML = `<div class="empty-state">${i18n.t("common.loading")}</div>`;
    try {
      const [s, coupons] = await Promise.all([getMarketingSettings(staff.restaurant_id), fetchActiveCouponCodes(staff.restaurant_id).catch(() => [])]);
      st.s = s; st.steps = toEditable(s.steps); st.coupons = coupons; st.dirty = false; st.lang = ["tr", "en", "ar"].includes(i18n.locale) ? i18n.locale : "tr";
      await loadStats(); render();
    } catch (e) { root.innerHTML = `<div class="empty-state"><div>${escapeHtml(serverErrorMessage(e))}</div></div>`; }
  }
  async function loadStats() {
    const to = new Date(), from = new Date(Date.now() - (st.days - 1) * 864e5);
    st.stats = await getMarketingStats(staff.restaurant_id, isoDay(from), isoDay(to)).catch(() => null);
  }
  const tile = (label, value, hint = "") => `<div class="card" style="padding:14px"><div class="text-muted text-sm">${escapeHtml(label)}</div><div style="font-size:24px;font-weight:650;margin-top:4px">${escapeHtml(String(value))}</div>${hint ? `<div class="text-faint text-sm">${escapeHtml(hint)}</div>` : ""}</div>`;

  function statsHtml() {
    const x = st.stats; if (!x) return `<div class="empty-state">${t("stats_unavailable")}</div>`;
    const rate = x.sent > 0 ? `${Math.round((x.returned_7d / x.sent) * 100)}%` : "—";
    return `<div class="grid grid-cols-4" style="gap:12px">${tile(t("st_scans"), x.scans)}${tile(t("st_optins"), x.opt_ins, t("st_optouts") + ": " + x.opt_outs)}${tile(t("st_active"), x.devices_active, x.devices_expired ? t("st_expired") + ": " + x.devices_expired : "")}${tile(t("st_visits"), x.visits)}${tile(t("st_sent"), x.sent, x.failed ? t("st_failed") + ": " + x.failed : "")}${tile(t("st_returned"), x.returned_7d, t("st_return_rate") + ": " + rate)}</div>`;
  }
  const IC = {
    bell: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>',
    clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
    image: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="9" cy="9" r="2"/><path d="m21 15-5-5L5 21"/></svg>',
    chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
    chart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3v18h18"/><path d="m7 15 4-4 3 3 5-6"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2m-9 0 1 14h8l1-14"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  };
  /** Seçilen resmi ortadan kare kırpıp 192×192 PNG'ye çevirir (bildirim ikonu için ideal boyut; dosya küçük kalır). */
  const squarePng = (file) => new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => { const n = Math.min(img.width, img.height), c = document.createElement("canvas"); c.width = c.height = 192;
      c.getContext("2d").drawImage(img, (img.width - n) / 2, (img.height - n) / 2, n, n, 0, 0, 192, 192); URL.revokeObjectURL(url); c.toBlob((b) => (b ? resolve(b) : reject(new Error("BLOB"))), "image/png"); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("IMG")); }; img.src = url;
  });
  const LANG_NAME = { ar: "العربية", tr: "Türkçe", en: "English" };
  const iconSrc = () => { const v = st.s.icon_url || st.s.logo_url || ""; return /^https:\/\/\S+$/.test(v) ? v : "/images/logo.png"; };
  const titleIsName = (s) => (s.messages[st.lang].title || "").trim() === "{restaurant}" || !(s.messages[st.lang].title || "").trim();
  const previewOf = (s) => { const m = s.messages[st.lang]; const rep = (v) => (v || "").replaceAll("{restaurant}", st.s.restaurant || "").replaceAll("{coupon}", s.coupon_code || ""); return { title: rep(m.title) || st.s.restaurant || "", body: rep(m.body) + (s.coupon_code && !(m.body || "").includes("{coupon}") ? rep(COUPON_TAIL) : "") }; };
  const phone = (p) => `<div class="mk-phone" aria-label="${t("n_preview")}"><img data-prev-icon alt="" src="${escapeHtml(iconSrc())}"><div style="min-width:0;flex:1"><div class="who"><span>${escapeHtml(st.s.restaurant || "")}</span><span>${t("n_now")}</span></div><div class="ttl" data-p="t">${escapeHtml(p.title || "…")}</div><div class="msg" data-p="b">${escapeHtml(p.body || "…")}</div></div></div>`;

  function stepHtml(s, i) {
    const m = s.messages[st.lang], lim = bodyLimit(s.coupon_code), name = titleIsName(s);
    return `<div class="mk-step ${s.is_active ? "" : "is-off"}" data-step="${i}">
      <div class="mk-step-head"><b>${t("n_msg_n")} ${i + 1}</b>
        <div class="flex items-center gap-2" style="gap:12px">
          <label class="mk-check"><span class="mk-switch"><input type="checkbox" role="switch" data-f="is_active" ${s.is_active ? "checked" : ""} aria-label="${t("n_active")}"><span></span></span>${t("n_active")}</label>
          <button type="button" class="mk-iconbtn" data-del="${i}" aria-label="${t("n_del")}" title="${t("n_del")}">${IC.trash}</button></div></div>
      <div class="mk-row"><label for="mk-d${i}">${t("n_after")}</label><input id="mk-d${i}" type="number" inputmode="numeric" min="1" max="90" value="${escapeHtml(String(s.after_days))}" data-f="after_days" style="width:90px"><span>${t("n_after_days")}</span></div>
      <div class="mk-field"><label for="mk-b${i}"><span>${t("n_text")}</span><span class="mk-count" data-count>${m.body.length}/${lim}</span></label><textarea id="mk-b${i}" data-f="body" maxlength="${lim}" rows="3" placeholder="${escapeHtml(t("n_ph"))}">${escapeHtml(m.body)}</textarea></div>
      <label class="mk-check"><input type="checkbox" data-f="title_name" ${name ? "checked" : ""}>${t("n_title_name")}</label>
      <div class="mk-field" data-title-wrap ${name ? "hidden" : ""}><label for="mk-t${i}"><span>${t("n_title_custom")}</span></label><input id="mk-t${i}" type="text" data-f="title" maxlength="60" value="${escapeHtml(name ? "" : m.title)}"></div>
      ${st.coupons.length ? `<div class="mk-field"><label for="mk-c${i}"><span>${t("n_coupon")}</span></label><select id="mk-c${i}" data-f="coupon_code" style="min-height:44px"><option value="">${t("n_no_coupon")}</option>${st.coupons.map((c) => `<option ${c === s.coupon_code ? "selected" : ""}>${escapeHtml(c)}</option>`).join("")}</select><p class="mk-hint" style="margin:0">${t("n_coupon_hint")}</p></div>` : ""}
      <div class="mk-field"><span class="mk-lbl">${t("n_preview")}</span>${phone(previewOf(s))}</div>
    </div>`;
  }

  function statsHtml() {
    const x = st.stats; if (!x) return `<p class="mk-sub" style="margin:0">${t("stats_unavailable")}</p>`;
    const rate = x.sent > 0 ? `${Math.round((x.returned_7d / x.sent) * 100)}%` : "—";
    const tile = (l, v, h = "") => `<div class="mk-stat"><span class="text-sm text-muted">${escapeHtml(l)}</span><b>${escapeHtml(String(v))}</b>${h ? `<small>${escapeHtml(h)}</small>` : ""}</div>`;
    return `<div class="mk-stats">${tile(t("st_scans"), x.scans)}${tile(t("st_optins"), x.opt_ins)}${tile(t("st_sent"), x.sent)}${tile(t("st_returned"), x.returned_7d, rate)}</div>`;
  }

  const GAPS = [1, 2, 3, 5, 7, 14];
  function render() {
    const s = st.s, w = toWindow(s.quiet_start, s.quiet_end), gapDays = s.min_gap_hours % 24 === 0 ? s.min_gap_hours / 24 : null;
    root.innerHTML = `<div class="mk">
      <div><h2 class="mk-h" style="font-size:22px">${IC.bell}${t("n_title")}</h2><p class="mk-sub" style="margin:0">${t("n_sub")}</p></div>

      <div class="mk-card"><div class="mk-switch-row"><div><div class="mk-h" id="mk-state" style="margin:0">${s.enabled ? t("n_on") : t("n_off")}</div><p class="mk-hint" style="margin:4px 0 0" id="mk-state-hint">${s.enabled ? t("n_on_hint") : t("n_off_hint")}</p></div>
        <label class="mk-switch"><input type="checkbox" role="switch" id="mk-enabled" ${s.enabled ? "checked" : ""} aria-labelledby="mk-state"><span></span></label></div></div>

      <div class="mk-card"><div class="flex justify-between items-center" style="flex-wrap:wrap;gap:8px"><h3 class="mk-h" style="margin:0">${IC.chart}${t("n_stats")}</h3>
        <select id="mk-range" style="min-height:44px" aria-label="${t("stats")}">${[7, 30, 90].map((d) => `<option value="${d}" ${d === st.days ? "selected" : ""}>${d} ${t("n_days")}</option>`).join("")}</select></div><div style="margin-top:14px">${statsHtml()}</div></div>

      <div class="mk-card"><h3 class="mk-h">${IC.clock}${t("n_when")}</h3>
        <div class="mk-row"><label for="mk-from">${t("n_window")}</label><input type="time" id="mk-from" value="${escapeHtml(w.from)}" ${w.anytime ? "disabled" : ""}><span>${t("n_and")}</span><input type="time" id="mk-to" value="${escapeHtml(w.to)}" ${w.anytime ? "disabled" : ""}></div>
        <label class="mk-check"><input type="checkbox" id="mk-any" ${w.anytime ? "checked" : ""}>${t("n_anytime")}</label>
        <p class="mk-hint">${t("n_window_hint")}</p>
        <div class="mk-row"><label for="mk-mw">${t("n_maxweek")}</label><select id="mk-mw">${[1, 2, 3, 4, 5, 6, 7].map((n) => `<option ${n === s.max_per_week ? "selected" : ""}>${n}</option>`).join("")}</select></div>
        <div class="mk-row"><label for="mk-gap">${t("n_gap")}</label><select id="mk-gap">${(gapDays && GAPS.includes(gapDays) ? GAPS : [...GAPS, gapDays ?? s.min_gap_hours / 24].sort((a, b) => a - b)).map((d) => `<option value="${d * 24}" ${d * 24 === s.min_gap_hours ? "selected" : ""}>${Number.isInteger(d) ? `${d} ${d === 1 ? t("n_day1") : t("n_days")}` : `${s.min_gap_hours} h`}</option>`).join("")}</select></div></div>

      <div class="mk-card"><h3 class="mk-h">${IC.image}${t("n_icon")}</h3>
        <div class="mk-iconrow"><img id="mk-icon-prev" alt="" src="${escapeHtml(iconSrc())}">
          <label class="mk-btn" style="cursor:pointer" id="mk-upload-lbl">${IC.image}<span id="mk-upload-txt">${t("n_icon_upload")}</span><input type="file" id="mk-icon-file" accept="image/png,image/jpeg,image/webp" hidden></label>
          ${s.logo_url ? `<button type="button" class="mk-btn" id="mk-icon-logo">${t("n_icon_logo")}</button>` : ""}
          ${s.icon_url ? `<button type="button" class="mk-btn" id="mk-icon-default">${t("n_icon_default")}</button>` : ""}</div>
        <details class="mt-2"><summary style="min-height:44px;display:flex;align-items:center;cursor:pointer" class="text-sm text-muted">${t("n_icon_url")}</summary><input type="url" id="mk-icon" maxlength="500" placeholder="https://…" dir="ltr" value="${escapeHtml(s.icon_url || "")}" style="width:100%;min-height:44px;font-size:16px"></details>
        <p class="mk-hint">${t("icon_hint")}</p></div>

      <div class="mk-card"><div class="flex justify-between items-center" style="flex-wrap:wrap;gap:10px"><h3 class="mk-h" style="margin:0">${IC.chat}${t("n_msgs")}</h3>
        <div class="mk-tabs" role="tablist" aria-label="${t("n_lang")}">${LOCALES.map((l) => `<button type="button" class="mk-tab" role="tab" aria-selected="${l === st.lang}" data-lang="${l}">${LANG_NAME[l]}</button>`).join("")}</div></div>
        <p class="mk-hint">${t("n_msgs_hint")}</p><p class="mk-hint" style="margin-top:2px">${t("n_lang_hint")}</p>
        <div id="mk-steps">${st.steps.map(stepHtml).join("")}</div>
        <div style="margin-top:14px"><button type="button" class="mk-btn" id="mk-add" ${st.steps.length >= 5 ? "disabled" : ""}>${IC.plus}${t("n_add")}</button></div></div>

      <p class="mk-hint" style="margin:0">${t("privacy")}</p>
      <div class="mk-savebar"><span class="msg" id="mk-msg" aria-live="polite"></span><button class="btn btn-primary" id="mk-save">${t("n_save")}</button></div></div>`;
    wire(); setDirty(st.dirty);
  }

  function setDirty(v) { st.dirty = v; const m = root.querySelector("#mk-msg"); if (m) { m.textContent = v ? t("n_unsaved") : ""; m.classList.toggle("dirty", v); } }

  function readForm() {
    st.s.enabled = root.querySelector("#mk-enabled").checked;
    Object.assign(st.s, fromWindow({ anytime: root.querySelector("#mk-any").checked, from: root.querySelector("#mk-from").value || "09:00", to: root.querySelector("#mk-to").value || "22:00" }));
    st.s.icon_url = root.querySelector("#mk-icon").value.trim(); st.s.max_per_week = Number(root.querySelector("#mk-mw").value); st.s.min_gap_hours = Number(root.querySelector("#mk-gap").value);
    root.querySelectorAll("[data-step]").forEach((el) => {
      const s = st.steps[Number(el.dataset.step)], m = s.messages[st.lang], q = (f) => el.querySelector(`[data-f="${f}"]`);
      s.after_days = Number(q("after_days").value); s.is_active = q("is_active").checked; s.coupon_code = q("coupon_code")?.value ?? s.coupon_code;
      m.body = q("body").value; m.title = q("title_name").checked ? "{restaurant}" : q("title").value;
    });
  }
  function wire() {
    const q = (sel) => root.querySelector(sel), icon = q("#mk-icon");
    const refresh = () => {                                              // yazarken ekranı yerinde günceller (yeniden çizmeden → odak kaybolmaz)
      root.querySelectorAll("[data-prev-icon], #mk-icon-prev").forEach((im) => { im.src = iconSrc(); });
      q("#mk-state").textContent = st.s.enabled ? t("n_on") : t("n_off"); q("#mk-state-hint").textContent = st.s.enabled ? t("n_on_hint") : t("n_off_hint");
      q("#mk-from").disabled = q("#mk-to").disabled = q("#mk-any").checked;
      root.querySelectorAll("[data-step]").forEach((el) => {
        const s = st.steps[Number(el.dataset.step)], m = s.messages[st.lang], p = previewOf(s), lim = bodyLimit(s.coupon_code);
        el.classList.toggle("is-off", !s.is_active); el.querySelector("[data-title-wrap]").hidden = el.querySelector('[data-f="title_name"]').checked;
        const body = el.querySelector('[data-f="body"]'); body.maxLength = lim; if (body.value.length > lim) { body.value = body.value.slice(0, lim); m.body = body.value; }
        el.querySelector("[data-count]").textContent = `${body.value.length}/${lim}`;
        el.querySelector('[data-p="t"]').textContent = p.title || "…"; el.querySelector('[data-p="b"]').textContent = p.body || "…";
      });
    };
    const changed = () => { readForm(); setDirty(true); refresh(); };
    root.querySelectorAll("input, select, textarea").forEach((el) => { if (el.id !== "mk-range") { el.addEventListener("input", changed); el.addEventListener("change", changed); } });
    q("#mk-icon-prev").addEventListener("error", (e) => { e.target.src = "/images/logo.png"; });
    q("#mk-icon-file").addEventListener("change", async (e) => {
      const f = e.target.files?.[0]; e.target.value = ""; if (!f) return;
      const bad = checkIconFile(f); if (bad) return ui.toastError(t(`err_${bad}`));
      const txt = q("#mk-upload-txt"); txt.textContent = t("n_icon_uploading");
      try { icon.value = await uploadPushIcon(staff.restaurant_id, await squarePng(f)); changed(); ui.toastSuccess(t("n_icon_ready")); }
      catch { ui.toastError(t("err_icon_upload")); }
      txt.textContent = t("n_icon_upload");
    });
    q("#mk-icon-logo")?.addEventListener("click", () => { icon.value = st.s.logo_url || ""; changed(); });
    q("#mk-icon-default")?.addEventListener("click", () => { icon.value = ""; changed(); });
    q("#mk-range").addEventListener("change", async (e) => { readForm(); st.days = Number(e.target.value); await loadStats(); render(); });
    root.querySelectorAll("[data-lang]").forEach((b) => b.addEventListener("click", () => { readForm(); st.lang = b.dataset.lang; render(); }));
    root.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", () => { readForm(); st.steps.splice(Number(b.dataset.del), 1); st.dirty = true; render(); }));
    q("#mk-add").addEventListener("click", () => {
      readForm(); const last = st.steps.at(-1)?.after_days || 0;
      st.steps.push({ after_days: Math.min(90, Number(last) + 4), is_active: true, coupon_code: "", messages: Object.fromEntries(LOCALES.map((l) => [l, { title: "{restaurant}", body: "" }])) }); st.dirty = true; render();
      root.querySelector("#mk-steps").lastElementChild?.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    });
    q("#mk-save").addEventListener("click", async (ev) => {
      readForm(); const bad = validateSteps(st.steps); if (bad) return ui.toastError(t(`err_${bad}`));
      const btn = ev.currentTarget; btn.disabled = true;
      try {
        await saveMarketingSettings(staff.restaurant_id, { enabled: st.s.enabled, quiet_start: st.s.quiet_start, quiet_end: st.s.quiet_end, max_per_week: st.s.max_per_week, min_gap_hours: st.s.min_gap_hours, icon_url: st.s.icon_url || null }, toPayload(st.steps));
        ui.toastSuccess(t("saved")); await load();
      } catch (e) { ui.toastError(serverErrorMessage(e)); btn.disabled = false; }
    });
  }
  return { load };
}
