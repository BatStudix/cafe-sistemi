// İndirim kuralları (happy hour, ürün/kategori, kupon, BOGO, müşteriye özel) + "kim indirim uyguladı" günlüğü.
// Kural doğrulaması ve uygulama sunucuda (migration 0041); buradaki kontroller sadece erken geri bildirimdir.
import { i18n } from "../../i18n/i18n.js";
import { supabase } from "../../supabase/client.js";
import { escapeHtml, formatCurrency, formatDate, formatTime } from "../../utils/format.js";
import { serverErrorMessage } from "../../utils/serverErrors.js";
import { fetchDiscountRules, saveDiscountRule, setRuleActive, deleteDiscountRule, fetchDiscountLog } from "../../services/discounts.js";
import { fetchStaff } from "../../services/staff.js";
import { zonedTimeToIso } from "../../utils/dateRange.js";

const f = (k) => i18n.t(`fin.${k}`);
const DAYS = [1, 2, 3, 4, 5, 6, 0]; // Pzt…Paz

export function createDiscountsPanel({ root, staff, ui, currency = "TRY" }) {
  const st = { tz: "Europe/Istanbul", rules: [], items: [], cats: [], branches: [], log: { rows: [], total: 0, page: 0, pageSize: 30 }, staffNames: new Map(), tab: "rules" };
  const money = (v) => formatCurrency(v, currency);
  const modalBody = () => document.getElementById("modal-body");

  async function load() {
    root.innerHTML = `<div class="empty-state">${i18n.t("common.loading")}</div>`;
    try {
      st.tz = (await supabase.from("restaurants").select("timezone").eq("id", staff.restaurant_id).maybeSingle()).data?.timezone || st.tz;
      const [rules, items, cats, br] = await Promise.all([
        fetchDiscountRules(staff.restaurant_id),
        supabase.from("menu_items").select("id, name").eq("restaurant_id", staff.restaurant_id).order("name").then((r) => r.data || []),
        supabase.from("menu_categories").select("id, name").eq("restaurant_id", staff.restaurant_id).order("name").then((r) => r.data || []),
        supabase.from("branches").select("id, name").eq("restaurant_id", staff.restaurant_id).order("name").then((r) => r.data || []),
      ]);
      Object.assign(st, { rules, items, cats, branches: br });
      render();
    } catch (e) { root.innerHTML = `<div class="empty-state"><div>${serverErrorMessage(e)}</div></div>`; }
  }

  const describe = (r) => {
    const val = r.kind === "PERCENT" ? `${Number(r.value)}%` : r.kind === "FIXED" ? `${money(r.value)}` : `${r.buy_qty}+${r.get_qty}`;
    const target = r.scope === "PRODUCT" ? st.items.find((i) => i.id === r.target_menu_item_id)?.name : r.scope === "CATEGORY" ? st.cats.find((c) => c.id === r.target_category_id)?.name : f("whole_order");
    const when = [r.start_time ? `${String(r.start_time).slice(0, 5)}–${String(r.end_time).slice(0, 5)}` : "", r.days_of_week ? r.days_of_week.map((d) => f("day_" + d)).join(" ") : "", r.ends_at ? `${f("until")} ${formatDate(r.ends_at)}` : ""].filter(Boolean).join(" · ");
    return { val, target: target || "—", when };
  };

  function render() {
    root.innerHTML = `
      <div class="flex justify-between items-center mb-3"><h3>${f("discounts_title")}</h3><button class="btn btn-primary" id="dr-add">+ ${f("add_rule")}</button></div>
      <div class="salon-tabs" role="tablist">${["rules", "log"].map((k) => `<button class="salon-tab ${st.tab === k ? "active" : ""}" role="tab" aria-selected="${st.tab === k}" data-dt="${k}">${f("dtab_" + k)}</button>`).join("")}</div>
      <div id="dr-body"></div>`;
    root.querySelector("#dr-add").addEventListener("click", () => ruleModal(null));
    root.querySelectorAll("[data-dt]").forEach((b) => b.addEventListener("click", () => { st.tab = b.dataset.dt; render(); }));
    if (st.tab === "rules") renderRules(); else renderLog();
  }

  function renderRules() {
    const el = root.querySelector("#dr-body");
    el.innerHTML = st.rules.length ? st.rules.map((r) => {
      const d = describe(r);
      const tags = [r.auto_apply ? `<span class="badge badge-info">${f("auto")}</span>` : "", r.coupon_code ? `<span class="badge badge-neutral">🏷 ${escapeHtml(r.coupon_code)}</span>` : "", r.customer_id ? `<span class="badge badge-neutral">👤 ${f("customer_specific")}</span>` : "", !r.auto_apply && !r.coupon_code ? `<span class="badge badge-neutral">${f("offer")}</span>` : ""].join(" ");
      return `<div class="card mt-2" style="${r.is_active ? "" : "opacity:.55"}"><div class="flex justify-between items-center" style="flex-wrap:wrap;gap:8px">
        <div><b>${escapeHtml(r.name)}</b> ${tags} ${r.is_active ? "" : `<span class="badge badge-danger">${f("inactive")}</span>`}
          <div class="text-sm">${f("k_" + r.kind.toLowerCase())}: <b>${escapeHtml(d.val)}</b> · ${escapeHtml(f("s_" + r.scope.toLowerCase()))}: ${escapeHtml(d.target)}${r.min_order_amount > 0 ? ` · ${f("min_order")} ${money(r.min_order_amount)}` : ""}</div>
          <div class="text-faint text-sm">${escapeHtml(d.when)}${r.max_uses ? ` · ${r.uses_count}/${r.max_uses} ${f("uses")}` : r.uses_count ? ` · ${r.uses_count} ${f("uses")}` : ""}</div></div>
        <div class="flex gap-1"><button class="btn btn-ghost btn-sm" data-dr="toggle" data-id="${r.id}">${r.is_active ? f("deactivate") : f("activate")}</button><button class="btn btn-ghost btn-sm" data-dr="edit" data-id="${r.id}">${i18n.t("common.edit")}</button><button class="btn btn-ghost btn-sm" data-dr="del" data-id="${r.id}" aria-label="${i18n.t("common.delete")}">✕</button></div></div></div>`;
    }).join("") : `<div class="empty-state"><div class="icon">🏷</div><div>${f("no_rules")}</div></div>`;
    el.querySelectorAll("[data-dr]").forEach((b) => b.addEventListener("click", async () => {
      const r = st.rules.find((x) => x.id === b.dataset.id);
      try {
        if (b.dataset.dr === "edit") return ruleModal(r);
        if (b.dataset.dr === "toggle") { await setRuleActive(r.id, !r.is_active); ui.toastSuccess(f("saved")); return load(); }
        if (await ui.confirmDialog(f("delete_rule_confirm"), { danger: true })) { await deleteDiscountRule(r.id); ui.toastSuccess(f("deleted")); load(); }
      } catch (e) { ui.toastError(serverErrorMessage(e)); }
    }));
  }

  async function renderLog() {
    const el = root.querySelector("#dr-body");
    el.innerHTML = `<div class="empty-state">${i18n.t("common.loading")}</div>`;
    try {
      if (!st.staffNames.size) (await fetchStaff(staff.restaurant_id).catch(() => [])).forEach((s) => st.staffNames.set(s.id, s.full_name || s.email || "—"));
      st.log = await fetchDiscountLog(staff.restaurant_id, { page: st.log.page });
      const { rows, total, page, pageSize } = st.log;
      el.innerHTML = rows.length ? `<div class="table-wrap"><table><thead><tr><th>${f("c_date")}</th><th>${f("c_order")}</th><th>${f("c_discount")}</th><th>${f("c_amount")}</th><th>${f("c_source")}</th><th>${f("c_applied_by")}</th><th>${f("c_reason")}</th></tr></thead><tbody>
        ${rows.map((r) => `<tr><td>${formatDate(r.created_at)} ${formatTime(r.created_at)}</td><td>#${r.orders?.order_number ?? "—"}</td><td>${escapeHtml(r.name)}</td><td><b>${money(r.amount)}</b></td><td><span class="badge badge-neutral">${f("src_" + r.source.toLowerCase())}</span></td><td>${escapeHtml(st.staffNames.get(r.applied_by) || "—")}</td><td class="text-sm">${escapeHtml(r.reason || "")}</td></tr>`).join("")}</tbody></table></div>
        <div class="flex justify-between items-center mt-3"><span class="text-faint text-sm">${total} ${f("records")}</span><span class="flex gap-2 items-center"><button class="btn btn-secondary btn-sm" ${page <= 0 ? "disabled" : ""} data-lp="${page - 1}" aria-label="${i18n.t('common.back')}">‹</button><span class="text-sm">${page + 1} / ${Math.max(1, Math.ceil(total / pageSize))}</span><button class="btn btn-secondary btn-sm" ${(page + 1) * pageSize >= total ? "disabled" : ""} data-lp="${page + 1}" aria-label="${i18n.t('common.next')}">›</button></span></div>`
        : `<div class="empty-state"><div>${f("no_log")}</div></div>`;
      el.querySelectorAll("[data-lp]").forEach((b) => b.addEventListener("click", () => { st.log.page = Number(b.dataset.lp); renderLog(); }));
    } catch (e) { el.innerHTML = `<div class="empty-state"><div>${serverErrorMessage(e)}</div></div>`; }
  }

  function ruleModal(r) {
    const opts = (arr, sel) => arr.map((x) => `<option value="${x.id}" ${x.id === sel ? "selected" : ""}>${escapeHtml(x.name)}</option>`).join("");
    const mode = r ? (r.auto_apply ? "auto" : r.coupon_code ? "coupon" : "offer") : "auto";
    const chip = (name, val, label, checked) => `<label class="dr-chip"><input type="radio" name="${name}" value="${val}" ${checked ? "checked" : ""}><span>${label}</span></label>`;
    ui.openModal(r ? f("edit_rule") : f("add_rule"), `
      <div class="dr-form">
        <div class="dr-step"><label class="dr-lbl" for="r-name">${f("c_name")}</label><input id="r-name" maxlength="80" value="${escapeHtml(r?.name || "")}" placeholder="${f("name_ph")}"></div>

        <div class="dr-step"><span class="dr-lbl">${f("c_type")}</span><div class="dr-chips" id="r-kind">${chip("r-kind", "PERCENT", f("k_percent"), (r?.kind || "PERCENT") === "PERCENT")}${chip("r-kind", "FIXED", f("k_fixed"), r?.kind === "FIXED")}${chip("r-kind", "BOGO", f("k_bogo"), r?.kind === "BOGO")}</div>
          <div class="dr-row mt-2" id="r-value-wrap"><label class="field" style="flex:1"><span id="r-value-label">${f("c_value")}</span><input id="r-value" type="number" min="0" step="0.01" value="${r ? r.value : ""}"></label></div>
          <div class="dr-row mt-2" id="r-bogo"><label class="field" style="flex:1"><span>${f("buy_qty")}</span><input id="r-buy" type="number" min="1" value="${r?.buy_qty || 1}"></label><label class="field" style="flex:1"><span>${f("get_qty")}</span><input id="r-get" type="number" min="1" value="${r?.get_qty || 1}"></label></div></div>

        <div class="dr-step"><span class="dr-lbl">${f("c_scope")}</span><div class="dr-chips" id="r-scope">${chip("r-scope", "ORDER", f("s_order"), (r?.scope || "ORDER") === "ORDER")}${chip("r-scope", "PRODUCT", f("s_product"), r?.scope === "PRODUCT")}${chip("r-scope", "CATEGORY", f("s_category"), r?.scope === "CATEGORY")}</div>
          <div class="field mt-2" id="r-target-wrap"><label for="r-target">${f("c_target")}</label><select id="r-target"></select></div></div>

        <div class="dr-step"><span class="dr-lbl">${f("how_applied")}</span><div class="dr-chips" id="r-mode">${chip("r-mode", "auto", f("mode_auto"), mode === "auto")}${chip("r-mode", "coupon", f("mode_coupon"), mode === "coupon")}${chip("r-mode", "offer", f("mode_offer"), mode === "offer")}</div>
          <div class="field mt-2 hidden" id="r-coupon-wrap"><label for="r-coupon">${f("coupon_code")}</label><input id="r-coupon" maxlength="30" value="${escapeHtml(r?.coupon_code || "")}" style="text-transform:uppercase" dir="ltr"></div></div>

        <div class="dr-step"><span class="dr-lbl">${f("limits_title")}</span>
          <div class="dr-row"><label class="field" style="flex:1"><span>${f("min_order")} <i>(${f("optional")})</i></span><input id="r-min" type="number" min="0" step="0.01" value="${r?.min_order_amount || 0}"></label>
          <label class="field" style="flex:1"><span>${f("max_uses")} <i>(${f("optional")})</i></span><input id="r-max" type="number" min="1" value="${r?.max_uses || ""}"></label></div></div>

        <div class="dr-step"><span class="dr-lbl">${f("days")}</span><p class="mk-hint" style="margin:0 0 8px">${f("days_hint")}</p>
          <div class="dr-chips">${DAYS.map((d) => `<label class="dr-chip"><input type="checkbox" data-day="${d}" ${r?.days_of_week?.includes(d) ? "checked" : ""}><span>${f("day_" + d)}</span></label>`).join("")}</div></div>

        <div class="dr-step"><span class="dr-lbl">${f("time_from")} / ${f("time_to")} <i>(${f("optional")})</i></span>
          <div class="dr-row"><label class="field" style="flex:1"><span>${f("time_from")}</span><input id="r-start" type="time" value="${r?.start_time ? String(r.start_time).slice(0, 5) : ""}"></label><label class="field" style="flex:1"><span>${f("time_to")}</span><input id="r-end" type="time" value="${r?.end_time ? String(r.end_time).slice(0, 5) : ""}"></label></div></div>

        <div class="dr-step"><span class="dr-lbl">${f("valid_from")} / ${f("valid_to")} <i>(${f("optional")})</i></span>
          <div class="dr-row"><label class="field" style="flex:1"><span>${f("valid_from")}</span><input id="r-vfrom" type="date" value="${r?.starts_at ? r.starts_at.slice(0, 10) : ""}"></label><label class="field" style="flex:1"><span>${f("valid_to")}</span><input id="r-vto" type="date" value="${r?.ends_at ? r.ends_at.slice(0, 10) : ""}"></label></div></div>

        ${st.branches.length > 1 ? `<div class="dr-step"><label class="dr-lbl" for="r-branch">${f("branch")}</label><select id="r-branch"><option value="">${f("all_branches")}</option>${opts(st.branches, r?.branch_id)}</select></div>` : ""}
        <p class="mk-hint">${f("rule_hint")}</p>
        <button class="btn btn-primary btn-block mt-2" id="r-save">${i18n.t("common.save")}</button>
      </div>`);
    const mb = modalBody(), $ = (s) => mb.querySelector(s);
    // kind/scope/mode eski sürümde <select id="..."> idi; şimdi radyo çipleri aynı id'yi taşıyan bir sarmalayıcıdadır — .value okuyucu köprü:
    for (const name of ["r-kind", "r-scope", "r-mode"]) Object.defineProperty(mb.querySelector(`#${name}`), "value", { get() { return mb.querySelector(`input[name="${name}"]:checked`)?.value; }, set(v) { const el = mb.querySelector(`input[name="${name}"][value="${v}"]`); if (el) el.checked = true; } });
    mb.querySelectorAll('input[name="r-kind"], input[name="r-scope"], input[name="r-mode"]').forEach((el) => el.addEventListener("change", () => { if (el.name === "r-scope") $("#r-target").innerHTML = ""; sync(); }));
    const sync = () => {
      const kind = $("#r-kind").value, scope = $("#r-scope").value, mode = $("#r-mode").value;
      $("#r-bogo").classList.toggle("hidden", kind !== "BOGO");
      $("#r-value-wrap").classList.toggle("hidden", kind === "BOGO");
      $("#r-value-label").textContent = kind === "PERCENT" ? f("c_value_pct") : f("c_value_fixed");
      if (kind === "BOGO" && scope === "ORDER") $("#r-scope").value = "PRODUCT";
      const sc = $("#r-scope").value;
      $("#r-target-wrap").classList.toggle("hidden", sc === "ORDER");
      const cur = $("#r-target").value;
      $("#r-target").innerHTML = opts(sc === "PRODUCT" ? st.items : st.cats, cur || (sc === "PRODUCT" ? r?.target_menu_item_id : r?.target_category_id));
      $("#r-coupon-wrap").classList.toggle("hidden", mode !== "coupon");
    };
    sync();
    $("#r-save").addEventListener("click", async (ev) => {
      const kind = $("#r-kind").value, scope = $("#r-scope").value, mode = $("#r-mode").value, name = $("#r-name").value.trim();
      const value = kind === "BOGO" ? 0 : Number($("#r-value").value);
      if (!name) return ui.toastError(f("name_required"));
      if (kind !== "BOGO" && !(value > 0)) return ui.toastError(f("value_invalid"));
      if (kind === "PERCENT" && value > 100) return ui.toastError(f("percent_max"));
      if (scope !== "ORDER" && !$("#r-target").value) return ui.toastError(f("target_required"));
      if (mode === "coupon" && !$("#r-coupon").value.trim()) return ui.toastError(f("coupon_required"));
      const s = $("#r-start").value, e = $("#r-end").value;
      if ((s && !e) || (!s && e)) return ui.toastError(f("time_both"));
      const days = Array.from(mb.querySelectorAll("[data-day]:checked")).map((x) => Number(x.dataset.day));
      const payload = { id: r?.id, name, kind, scope, value,
        target_menu_item_id: scope === "PRODUCT" ? $("#r-target").value : null, target_category_id: scope === "CATEGORY" ? $("#r-target").value : null,
        buy_qty: kind === "BOGO" ? Number($("#r-buy").value) : null, get_qty: kind === "BOGO" ? Number($("#r-get").value) : null,
        min_order_amount: Number($("#r-min").value || 0), max_uses: $("#r-max").value ? Number($("#r-max").value) : null,
        auto_apply: mode === "auto", coupon_code: mode === "coupon" ? $("#r-coupon").value.trim().toUpperCase() : null,
        days_of_week: days.length && days.length < 7 ? days : null, start_time: s || null, end_time: e || null,
        starts_at: $("#r-vfrom").value ? zonedTimeToIso($("#r-vfrom").value, "00:00", st.tz) : null, ends_at: $("#r-vto").value ? zonedTimeToIso($("#r-vto").value, "23:59", st.tz) : null,
        branch_id: $("#r-branch")?.value || null, ...(r ? {} : { created_by: staff.id }) };
      ev.currentTarget.disabled = true;
      try { await saveDiscountRule(staff.restaurant_id, payload); ui.toastSuccess(f("saved")); ui.closeModal(); load(); }
      catch (err) { ev.currentTarget.disabled = false; ui.toastError(/duplicate|unique/i.test(err.message) ? f("coupon_duplicate") : serverErrorMessage(err)); }
    });
  }

  return { load };
}
