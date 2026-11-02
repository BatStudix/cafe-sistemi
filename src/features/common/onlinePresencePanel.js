// Sade "Çevrimiçi Sipariş & Rezervasyon" paneli: Teslimat/Rezervasyon panelleri geçici olarak "yakında" ekranına alındığında
// (bkz. src/features/common/comingSoonPanel.js) restoranın çevrimiçi kapısını kapatmamak için bu küçük panel açık kalır.
// Yalnızca AÇMA/KAPAMA + genel bağlantı — masa/kurye/sipariş yönetimi burada YOK (o mantık deliveryPanel.js'te duruyor, silinmedi).
import { i18n } from "../../i18n/i18n.js";
import { copyText } from "../../utils/clipboard.js";
import { escapeHtml } from "../../utils/format.js";
import { serverErrorMessage } from "../../utils/serverErrors.js";
import * as D from "../../services/delivery.js";

const t = (k) => i18n.t(`del.${k}`);
const TYPES = ["TAKEAWAY", "PICKUP", "DELIVERY"];

export function createOnlinePresencePanel({ root, staff, ui, slug }) {
  async function load() {
    root.innerHTML = `<div class="empty-state">${i18n.t("common.loading")}</div>`;
    let s;
    try { s = await D.fetchOnlineSettings(staff.restaurant_id); } catch (e) { root.innerHTML = `<div class="empty-state"><div>${escapeHtml(serverErrorMessage(e))}</div></div>`; return; }
    const link = slug ? D.publicOrderUrl(slug) : null;
    root.innerHTML = `<div class="mk" style="max-width:640px">
      <div><h2 class="mk-h" style="font-size:22px;margin:0">${t("public_link")}</h2><p class="mk-sub" style="margin:4px 0 0">${t("link_hint")}</p></div>
      ${link ? `<div class="mk-card"><div class="flex gap-2 items-center" style="flex-wrap:wrap"><input readonly value="${escapeHtml(link)}" style="flex:1;min-width:200px;min-height:44px;font-size:15px" dir="ltr" aria-label="${t("public_link")}"><button type="button" class="mk-btn" id="op-copy">📋 ${t("copy")}</button><a class="mk-btn" href="${escapeHtml(link)}" target="_blank" rel="noopener">↗</a></div></div>` : ""}
      <div class="mk-card">
        <label class="mk-check" style="font-size:15px;font-weight:650"><span class="mk-switch"><input type="checkbox" id="op-order" role="switch" ${s.online_ordering_enabled ? "checked" : ""}><span></span></span>${t("enable_online")}</label>
        <div class="an-chips mt-2" id="op-types">${TYPES.map((k) => `<label class="dr-chip"><input type="checkbox" data-ot="${k}" ${s.online_order_types.includes(k) ? "checked" : ""}><span>${t("type_" + k.toLowerCase())}</span></label>`).join("")}</div>
        <div class="mk-row mt-2"><label for="op-min">${t("min_order")}</label><input id="op-min" type="number" min="0" step="0.01" value="${s.online_min_order}" style="width:120px"></div>
        <label class="mk-check mt-2"><input type="checkbox" id="op-auto" ${s.online_auto_confirm ? "checked" : ""}>${t("auto_confirm")}</label>
      </div>
      <div class="mk-card"><label class="mk-check" style="font-size:15px;font-weight:650"><span class="mk-switch"><input type="checkbox" id="op-res" role="switch" ${s.online_reservations_enabled ? "checked" : ""}><span></span></span>${t("enable_reservations")}</label></div>
      <p class="mk-hint">${t("online_limits")}</p>
      <div class="mk-savebar"><span></span><button class="btn btn-primary" id="op-save">${i18n.t("common.save")}</button></div>
    </div>`;
    root.querySelector("#op-copy")?.addEventListener("click", async () => { try { await copyText(link); ui.toastSuccess(t("copied")); } catch { ui.toastError(link); } });
    root.querySelector("#op-save").addEventListener("click", async (ev) => {
      const types = [...root.querySelectorAll("[data-ot]:checked")].map((x) => x.dataset.ot);
      if (root.querySelector("#op-order").checked && !types.length) return ui.toastError(t("pick_type"));
      ev.currentTarget.disabled = true;
      try {
        await D.saveOnlineSettings(staff.restaurant_id, {
          online_ordering_enabled: root.querySelector("#op-order").checked, online_order_types: types, online_min_order: root.querySelector("#op-min").value,
          online_auto_confirm: root.querySelector("#op-auto").checked, online_pickup_lead_minutes: s.online_pickup_lead_minutes, online_reservations_enabled: root.querySelector("#op-res").checked,
        });
        ui.toastSuccess(t("saved"));
      } catch (e) { ui.toastError(serverErrorMessage(e)); }
      ev.currentTarget.disabled = false;
    });
  }
  return { load };
}
