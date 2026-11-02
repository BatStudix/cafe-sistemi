// Etkinlik günlüğü (denetim): kim / ne zaman / ne yaptı; filtre + sayfalama + CSV. Sadece can_manage_settings (yönetici) — sunucu zorlar.
import { i18n } from "../../i18n/i18n.js";
import { escapeHtml, formatDate, formatTime } from "../../utils/format.js";
import { serverErrorMessage } from "../../utils/serverErrors.js";
import { toCsv, downloadCsv } from "../../utils/csv.js";
import { fetchStaff } from "../../services/staff.js";
import { getAuditLog } from "../../services/ops.js";
import { humanizeCode, humanizeValue } from "../../utils/humanize.js";

const t = (k) => i18n.t(`act.${k}`);
const ENTITIES = ["menu_items", "menu_categories", "staff", "staff_permissions", "restaurants", "restaurant_settings", "branches", "tables", "discounts", "discount_rules", "payment_methods", "payments", "inventory_items", "inventory_item_costs", "suppliers", "purchase_orders", "kitchen_stations", "reservations", "loyalty_settings", "loyalty_tiers", "customers", "printers", "receipt_templates", "orders", "reports", "session", "expenses", "reengagement_steps"];

const ROLE_KEY = { OWNER: "owner", ADMIN: "owner", MANAGER: "manager", WAITER: "waiter", CASHIER: "cashier", KITCHEN: "kitchen", KOMI: "komi" };
const roleText = (r) => (r === "DRIVER" ? i18n.t("del.driver_role") : i18n.t(`pages.staff.${ROLE_KEY[r] || "waiter"}`, humanizeCode(r)));
const ACTION_FILTERS = [["", "f_action_all"], ["LOGIN", "f_login"], ["payment", "f_payment"], ["order", "f_order"], ["table", "f_table"], [".insert", "f_insert"], [".update", "f_update"], [".delete", "f_delete"]];

// Ham eylem ("menu_items.update", "LOGIN", "PAYMENT_RECEIVED") → okunur cümle. Çeviri yoksa kod ASLA ham gösterilmez: insancıl metne çevrilir.
function describeAction(a) {
  const m = /^([a-z_]+)\.(insert|update|delete)$/.exec(a.action);
  if (m) return `${i18n.t(`act.op_${m[2]}`)} · ${i18n.t(`act.e_${m[1]}`, humanizeCode(m[1]))}`;
  return i18n.t(`act.a_${a.action.toLowerCase().replace(/\./g, "_")}`, humanizeCode(a.action));
}
const ICONS = {
  add: '<path d="M12 5v14M5 12h14"/>', edit: '<path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>', del: '<path d="M3 6h18M8 6V4h8v2m-9 0 1 14h8l1-14"/>',
  money: '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/>', order: '<path d="M6 3h12l1 4H5zM5 7v13h14V7M9 11h6"/>', table: '<path d="M4 9h16M6 9v10M18 9v10M3 9l2-4h14l2 4"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>', bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>', dot: '<circle cx="12" cy="12" r="3"/>',
};
function kindOf(a) {
  const x = String(a.action || "");
  if (/\.insert$/.test(x)) return "add"; if (/\.update$/.test(x)) return "edit"; if (/\.delete$/.test(x)) return "del";
  if (/PAYMENT|REFUND/.test(x)) return "money"; if (/ORDER|COURSE/.test(x)) return "order"; if (/TABLE/.test(x)) return "table";
  if (/LOGIN|LOGOUT|STAFF|PASSWORD/.test(x)) return "user"; if (/REQUEST/.test(x)) return "bell"; return "dot";
}
const icon = (k) => `<span class="ac-ico ac-${k}" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[k]}</svg></span>`;
/** metadata {alan:{old,new}} → ["Fiyat: 10 → 12", …] (alan adı çevrilir/insancıllaştırılır, true/false → Evet/Hayır, kimlikler gizlenir). */
function detailChips(md) {
  if (!md || typeof md !== "object") return [];
  const yn = { yes: t("yes"), no: t("no") }, out = [];
  for (const [k, v] of Object.entries(md)) {
    if (!(v && typeof v === "object" && "old" in v && "new" in v)) continue;
    const a = humanizeValue(v.old, yn), b = humanizeValue(v.new, yn); if (a === null || b === null) continue;
    out.push(`${i18n.t(`act.k_${k}`, humanizeCode(k))}: ${a} → ${b}`);
    if (out.length >= 4) break;
  }
  return out;
}
const summarize = (md) => detailChips(md).join(" · ");
const isoDay = (d) => d.toISOString().slice(0, 10);
const dayKey = (iso) => String(iso).slice(0, 10);

export function createActivityPanel({ root, staff, ui }) {
  const st = { user: "", entity: "", action: "", from: "", to: "", page: 0, people: [], last: null };
  async function load() {
    if (!st.people.length) st.people = await fetchStaff(staff.restaurant_id).catch(() => []);
    root.innerHTML = `<div class="empty-state">${i18n.t("common.loading")}</div>`;
    try {
      st.last = await getAuditLog(staff.restaurant_id, { userId: st.user, entity: st.entity, action: st.action, from: st.from, to: st.to, page: st.page });
      render();
    } catch (e) { root.innerHTML = `<div class="empty-state"><div>${escapeHtml(serverErrorMessage(e))}</div></div>`; }
  }
  const setRange = (days) => { const to = new Date(); st.to = days === null ? "" : isoDay(to); st.from = days === null ? "" : isoDay(new Date(Date.now() - (days - 1) * 864e5)); st.page = 0; load(); };
  const activeRange = () => { const today = isoDay(new Date()); if (!st.from && !st.to) return "all"; if (st.to === today && st.from === today) return "1"; if (st.to === today && st.from === isoDay(new Date(Date.now() - 6 * 864e5))) return "7"; if (st.to === today && st.from === isoDay(new Date(Date.now() - 29 * 864e5))) return "30"; return "custom"; };

  function entryHtml(a) {
    const chips = detailChips(a.metadata);
    return `<li class="ac-row">${icon(kindOf(a))}<div class="ac-main"><div class="ac-line"><b>${escapeHtml(a.user_name || t("system"))}</b>${a.user_role ? `<span class="badge badge-neutral">${escapeHtml(roleText(a.user_role))}</span>` : ""}</div>
      <div class="ac-what">${escapeHtml(describeAction(a))}</div>${chips.length ? `<div class="ac-chips">${chips.map((c) => `<span class="ac-chip">${escapeHtml(c)}</span>`).join("")}</div>` : ""}</div>
      <time class="ac-time" datetime="${escapeHtml(a.created_at)}">${formatTime(a.created_at)}</time></li>`;
  }
  function render() {
    const { rows, total, page, pageSize } = st.last, r = activeRange();
    const groups = []; for (const a of rows) { const k = dayKey(a.created_at); (groups.at(-1)?.k === k ? groups.at(-1).items : (groups.push({ k, items: [] }), groups.at(-1).items)).push(a); }
    const chip = (id, label) => `<button type="button" class="ac-pill" data-range="${id}" aria-pressed="${r === id}">${label}</button>`;
    root.innerHTML = `<div class="ac">
      <div class="flex justify-between items-center" style="flex-wrap:wrap;gap:10px"><div><h2 class="mk-h" style="font-size:22px;margin:0">${t("title")}</h2><p class="mk-sub" style="margin:4px 0 0">${t("sub")}</p></div><button class="mk-btn" id="ac-csv">⬇ ${t("export")}</button></div>
      <div class="mk-card"><div class="ac-pills" role="group" aria-label="${t("filters")}">${chip("1", t("today"))}${chip("7", t("days7"))}${chip("30", t("days30"))}${chip("all", t("all_time"))}</div>
        <div class="ac-filters">
          <div class="field"><label for="ac-user">${t("who")}</label><select id="ac-user"><option value="">${t("everyone")}</option>${st.people.map((p) => `<option value="${p.user_id}" ${st.user === p.user_id ? "selected" : ""}>${escapeHtml(p.full_name || p.email || "—")}</option>`).join("")}</select></div>
          <div class="field"><label for="ac-entity">${t("what")}</label><select id="ac-entity"><option value="">${t("everything")}</option>${ENTITIES.map((e) => `<option value="${e}" ${st.entity === e ? "selected" : ""}>${escapeHtml(i18n.t(`act.e_${e}`, humanizeCode(e)))}</option>`).join("")}</select></div>
          <div class="field"><label for="ac-action">${t("action")}</label><select id="ac-action">${ACTION_FILTERS.map(([v, k]) => `<option value="${v}" ${st.action === v ? "selected" : ""}>${t(k)}</option>`).join("")}</select></div>
          <div class="field"><label for="ac-from">${t("from")}</label><input id="ac-from" type="date" value="${st.from}"></div><div class="field"><label for="ac-to">${t("to")}</label><input id="ac-to" type="date" value="${st.to}"></div></div></div>
      ${rows.length ? groups.map((g) => `<section class="ac-day"><h3 class="ac-dayh">${escapeHtml(formatDate(g.k))}</h3><ul class="ac-list">${g.items.map(entryHtml).join("")}</ul></section>`).join("")
        + `<div class="flex justify-between items-center"><span class="text-faint text-sm">${total} ${t("records")}</span><span class="flex gap-2 items-center"><button class="mk-btn" ${page <= 0 ? "disabled" : ""} data-ap="${page - 1}" aria-label="${i18n.t("common.back")}">‹</button><span class="text-sm">${page + 1} / ${Math.max(1, Math.ceil(total / pageSize))}</span><button class="mk-btn" ${(page + 1) * pageSize >= total ? "disabled" : ""} data-ap="${page + 1}" aria-label="${i18n.t("common.next")}">›</button></span></div>`
        : `<div class="mk-card empty-state"><div>${t("none")}</div></div>`}</div>`;
    const bind = (id, key) => root.querySelector(id).addEventListener("change", (e) => { st[key] = e.target.value; st.page = 0; load(); });
    bind("#ac-user", "user"); bind("#ac-entity", "entity"); bind("#ac-action", "action"); bind("#ac-from", "from"); bind("#ac-to", "to");
    root.querySelectorAll("[data-range]").forEach((b) => b.addEventListener("click", () => setRange(b.dataset.range === "all" ? null : Number(b.dataset.range))));
    root.querySelectorAll("[data-ap]").forEach((b) => b.addEventListener("click", () => { st.page = Number(b.dataset.ap); load(); }));
    root.querySelector("#ac-csv").addEventListener("click", () => downloadCsv(`servio-activity-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(
      [{ key: "created_at", label: t("when") }, { key: "user_name", label: t("who") }, { key: "what", label: t("what") }, { key: "summary", label: t("details") }], rows.map((x) => ({ ...x, what: describeAction(x), summary: summarize(x.metadata) })))));
  }
  return { load };
}
