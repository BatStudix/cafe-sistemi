// Raporlar paneli: dönem filtresi + şube + 9 rapor; CSV dışa aktarma ve yazdır/PDF.
// Tüm sayılar sunucu RPC'lerinden gelir (migration 0042); bu modül SADECE gösterir. Bilinmeyen değer "—" ile gösterilir, asla 0'a çevrilmez.
import { i18n } from "../../i18n/i18n.js";
import { supabase } from "../../supabase/client.js";
import { escapeHtml, formatCurrency, formatDate, formatTime } from "../../utils/format.js";
import { serverErrorMessage } from "../../utils/serverErrors.js";
import { presetRange, todayInTz } from "../../utils/dateRange.js";
import { toCsv, downloadCsv } from "../../utils/csv.js";
import { humanizeCode } from "../../utils/humanize.js";
import { logAuditEvent } from "../../services/analytics.js";
import * as R from "../../services/reports.js";
import { fetchBranchComparison } from "../../services/ops.js";

const f = (k) => i18n.t(`fin.${k}`);
const PRESETS = ["today", "yesterday", "this_week", "this_month", "this_year", "custom"];
const TABS = ["overview", "orders", "products", "categories", "payments", "tables", "staff", "inventory", "expenses", "branches"];
const PAGE = 50;

// type: money | num | pct | text | date | datetime | i18n:<prefix> (değer bir çeviri anahtarına eşlenir)
const COLUMNS = {
  orders: [["order_number", "order_no", "text"], ["created_at", "date", "datetime"], ["order_type", "type", "enum:ot_"], ["status", "status", "i18n:orders."], ["table_label", "table", "text"], ["subtotal", "subtotal", "money"], ["discount_total", "discount", "money"], ["total", "total", "money"], ["paid_total", "paid", "money"]],
  products: [["name", "product", "text"], ["category", "category", "text"], ["units", "units", "num"], ["revenue_net", "net_revenue", "money"], ["cost", "cost", "money"], ["gross_profit", "gross_profit", "money"], ["margin_pct", "margin", "pct"], ["share_pct", "popularity", "pct"], ["rank", "rank", "num"], ["prev_units", "prev_units", "num"], ["trend_pct", "trend", "pct"], ["quadrant", "class", "i18n:fin.quad_"]],
  categories: [["category", "category", "text"], ["units", "units", "num"], ["revenue_net", "net_revenue", "money"], ["cost", "cost", "money"], ["gross_profit", "gross_profit", "money"], ["margin_pct", "margin", "pct"], ["share_pct", "share", "pct"]],
  payments: [["method_display", "method", "text"], ["payments", "count", "num"], ["amount", "amount", "money"], ["refunded", "refunded", "money"]],
  tables: [["label", "table", "text"], ["area", "area", "text"], ["orders", "orders", "num"], ["revenue_net", "net_revenue", "money"], ["sessions", "sessions", "num"], ["avg_sitting_minutes", "avg_sitting", "num"], ["turnover_per_day", "turnover", "num"], ["revenue_per_session", "rev_per_session", "money"], ["peak_hour", "peak_hour", "hour"]],
  staff: [["full_name", "employee", "text"], ["role", "role", "enum:role_"], ["orders_handled", "orders_handled", "num"], ["sales_net", "sales", "money"], ["avg_service_minutes", "avg_service", "num"], ["discounts_count", "discounts_n", "num"], ["discounts_amount", "discounts_amt", "money"], ["cancelled_orders", "cancelled_orders", "num"], ["cancelled_items", "cancelled_items", "num"], ["voids", "voids", "num"]],
  inventory: [["name", "item", "text"], ["unit", "unit", "text"], ["current_stock", "stock", "num"], ["min_stock", "min_stock", "num"], ["status", "status", "i18n:fin.inv_"], ["purchased_qty", "purchased", "num"], ["sold_qty", "sold", "num"], ["wasted_qty", "wasted", "num"], ["waste_value", "waste_value", "money"]],
  branches: [["branch_name", "branch", "text"], ["orders", "orders", "num"], ["gross", "k_gross", "money"], ["net_sales", "net_revenue", "money"], ["avg_order", "avg", "money"], ["best_product", "best_product", "text"], ["best_product_units", "units", "num"], ["gross_profit", "gross_profit", "money"]],
  expenses: [["category", "category", "i18n:fin.exp_"], ["entries", "entries", "num"], ["total", "total", "money"], ["share_pct", "share", "pct"], ["counts_as_operating", "operating", "bool"]],
};
const FETCH = { branches: (rid, b, r) => fetchBranchComparison(rid, r), orders: null, products: R.fetchProductsReport, categories: R.fetchCategoriesReport, payments: R.fetchPaymentsReport, tables: R.fetchTablesReport, staff: R.fetchStaffReport, inventory: R.fetchInventoryReport, expenses: R.fetchExpensesReport };

export function createReportsPanel({ root, staff, ui, currency = "TRY" }) {
  const st = { currency, preset: "today", custom: {}, branch: "", tab: "overview", page: 0, tz: "Europe/Istanbul", branches: [], data: null, ready: false };
  const money = (v) => (v == null ? "—" : formatCurrency(v, st.currency));
  const range = () => presetRange(st.preset, st.tz, st.custom);
  const body = () => document.getElementById("rep-content");

  async function init() {
    const [{ data: rest }, { data: br }] = await Promise.all([
      supabase.from("restaurants").select("timezone, default_currency").eq("id", staff.restaurant_id).maybeSingle(),
      supabase.from("branches").select("id, name").eq("restaurant_id", staff.restaurant_id).order("name"),
    ]);
    st.tz = rest?.timezone || st.tz; st.currency = rest?.default_currency || currency; st.branches = br || [];
    if (staff.branch_id) st.branch = staff.branch_id;
    st.ready = true;
  }

  function shell() {
    const r = range();
    root.innerHTML = `<div class="rp">
      <div class="flex justify-between items-center" style="flex-wrap:wrap;gap:10px"><div><h2 class="mk-h" style="font-size:22px;margin:0">${f("reports_title")}</h2><p class="mk-sub" style="margin:4px 0 0">${f("rp_sub")}</p></div>
        <div class="flex gap-2"><button type="button" class="mk-btn" id="rep-csv">⬇ ${f("export_csv")}</button><button type="button" class="mk-btn" id="rep-print">🖨 ${f("print_pdf")}</button></div></div>
      <div class="mk-card"><div class="an-chips" id="rep-presets" role="group" aria-label="${f("period")}">${PRESETS.map((p) => `<button type="button" class="an-chip" data-preset="${p}" aria-pressed="${st.preset === p}">${f("p_" + p)}</button>`).join("")}</div>
        <div class="an-custom ${st.preset === "custom" ? "" : "hidden"}" id="rep-custom"><label>${f("from")}<input type="date" id="rep-from" value="${r.from}"></label><label>${f("to")}<input type="date" id="rep-to" value="${r.to}"></label></div>
        <div class="flex items-center gap-3" style="flex-wrap:wrap;margin-top:12px">
          ${staff.branch_id || st.branches.length < 2 ? "" : `<label class="text-sm text-muted">${f("branch")} <select id="rep-branch" class="an-select"><option value="">${f("all_branches")}</option>${st.branches.map((b) => `<option value="${b.id}" ${st.branch === b.id ? "selected" : ""}>${escapeHtml(b.name)}</option>`).join("")}</select></label>`}
          <span class="an-tag">${formatDate(r.from)} – ${formatDate(r.to)}</span></div></div>
      <div class="rp-tabs" role="tablist">${TABS.filter((k) => k !== "branches" || (!staff.branch_id && st.branches.length > 1)).map((k) => `<button type="button" class="rp-tab" role="tab" aria-selected="${st.tab === k}" data-rep-tab="${k}">${f("tab_" + k)}</button>`).join("")}</div>
      <div id="rep-print-area"><div class="rep-print-head" style="display:none"><b>${f("reports_title")} — ${f("tab_" + st.tab)}</b><div>${formatDate(r.from)} – ${formatDate(r.to)}</div></div><div id="rep-content" aria-live="polite"></div></div></div>`;
    root.querySelector("#rep-presets").addEventListener("click", (e) => { const b = e.target.closest("[data-preset]"); if (!b) return; st.preset = b.dataset.preset; st.page = 0; load(); });
    root.querySelector("#rep-from")?.addEventListener("change", (e) => { st.custom.from = e.target.value; st.custom.to ||= e.target.value; st.page = 0; loadBody(); });
    root.querySelector("#rep-to")?.addEventListener("change", (e) => { st.custom.to = e.target.value; st.page = 0; loadBody(); });
    root.querySelector("#rep-branch")?.addEventListener("change", (e) => { st.branch = e.target.value; st.page = 0; loadBody(); });
    root.querySelectorAll("[data-rep-tab]").forEach((b) => b.addEventListener("click", () => { st.tab = b.dataset.repTab; st.page = 0; load(); }));
    root.querySelector("#rep-csv").addEventListener("click", exportCsv);
    root.querySelector("#rep-print").addEventListener("click", () => window.print());
    if (!document.getElementById("rep-print-css")) {
      document.head.insertAdjacentHTML("beforeend", `<style id="rep-print-css">@media print{body *{visibility:hidden}#rep-print-area,#rep-print-area *{visibility:visible}#rep-print-area{position:absolute;inset:0;width:100%}.rep-print-head{display:block!important;margin-bottom:12px}.btn,.mk-btn{display:none!important}}</style>`);
    }
  }

  const empty = (m) => `<div class="empty-state"><div class="icon">📊</div><div>${m}</div></div>`;
  const cell = (val, type) => {
    if (val == null) return `<span class="text-faint" title="${f("unknown_hint")}">—</span>`;
    if (type === "money") return money(val);
    if (type === "pct") return `${Number(val)}%`;
    if (type === "num") return String(Number(Number(val).toFixed(2)));
    if (type === "hour") return `${String(val).padStart(2, "0")}:00`;
    if (type === "bool") return val ? "✓" : "—";
    if (type === "date") return formatDate(val);
    if (type === "datetime") return `${formatDate(val)} ${formatTime(val)}`;
    if (type.startsWith("enum:")) { const key = `fin.${type.slice(5)}${String(val).toLowerCase()}`; const t = i18n.t(key); return escapeHtml(t === key ? humanizeCode(val) : t); }   // ham kod (DINE_IN, WAITER…) ekranda görünmez
    if (type.startsWith("i18n:")) { const key = type.slice(5) + String(val).toLowerCase(); const t = i18n.t(key); return escapeHtml(t === key ? String(val) : t); }
    return escapeHtml(String(val));
  };
  const cols = (tab) => COLUMNS[tab].map(([key, label, type]) => ({ key, label: f("c_" + label), type }));

  function table(tab, rows) {
    const c = cols(tab);
    return `<div class="table-wrap"><table><thead><tr>${c.map((x) => `<th>${x.label}</th>`).join("")}</tr></thead><tbody>
      ${rows.map((r) => `<tr>${c.map((x) => `<td>${cell(r[x.key], x.type)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  }

  function bars(rows, xKey, yKey, label, fmtX) {
    const max = Math.max(...rows.map((r) => Number(r[yKey]) || 0), 1), w = 600, h = 130, bw = w / rows.length;
    return `<div class="mt-3"><div class="text-faint text-sm mb-1">${label}</div>
      <svg viewBox="0 0 ${w} ${h + 18}" width="100%" role="img" aria-label="${escapeHtml(label)}" style="max-height:200px">
      ${rows.map((r, i) => { const v = Number(r[yKey]) || 0, bh = Math.round((v / max) * h); return `<g><title>${escapeHtml(fmtX(r[xKey]))}: ${escapeHtml(yKey === "net_sales" ? money(v) : String(v))}</title>
        <rect x="${i * bw + 1}" y="${h - bh}" width="${Math.max(bw - 2, 1)}" height="${bh}" rx="2" fill="var(--brand)" opacity=".85"/>
        ${rows.length <= 31 || i % 4 === 0 ? `<text x="${i * bw + bw / 2}" y="${h + 13}" font-size="9" text-anchor="middle" fill="var(--text-faint)">${escapeHtml(fmtX(r[xKey]))}</text>` : ""}</g>`; }).join("")}</svg></div>`;
  }

  async function overview() {
    const r = range(), b = st.branch || null;
    const [s, daily, hourly] = await Promise.all([R.fetchSalesSummary(staff.restaurant_id, b, r), R.fetchDaily(staff.restaurant_id, b, r), R.fetchHourly(staff.restaurant_id, b, r)]);
    st.data = { summary: s, daily, hourly };
    const small = (label, value, hint) => `<div class="rp-small"><span>${label}</span><b>${value}</b>${hint ? `<small>${hint}</small>` : ""}</div>`;
    const line = (label, value, cls = "") => `<div class="rp-line ${cls}"><span>${label}</span><b>${value}</b></div>`;
    const showProfit = s.profit_visible, incomplete = showProfit && !s.cogs_complete;
    const note = (m) => `<p class="mk-hint" style="margin:8px 0 0">${m}</p>`;
    body().innerHTML = `<div class="rp-grid">
      <div class="mk-card rp-hero"><span class="rp-cap">${f("ov_net_title")}</span><div class="rp-big">${money(s.net_sales)}</div><p class="mk-sub" style="margin:0">${s.orders} ${f("orders_word")}</p>
        <div class="rp-smalls">${small(f("k_avg"), money(s.avg_order_value), f("ov_avg_hint"))}${small(f("k_discounts"), money(s.discounts))}${small(f("k_refunds"), money(s.refunds))}</div>
        <div class="rp-lines">${line(f("k_gross"), money(s.gross_revenue))}${line("− " + f("k_discounts"), money(s.discounts))}${line("− " + f("k_refunds"), money(s.refunds))}${line("= " + f("k_net"), money(s.net_sales), "total")}</div></div>
      ${showProfit ? `<div class="mk-card rp-hero"><span class="rp-cap">${f("ov_profit_title")}</span><div class="rp-big">${money(s.net_profit)}</div><p class="mk-sub" style="margin:0">${s.net_profit == null ? f("incomplete") : f("ov_profit_hint")}</p>
        <div class="rp-lines">${line(f("k_net"), money(s.net_sales))}${line("− " + f("k_cogs"), money(s.cogs) + (s.cogs_complete ? "" : ` (${f("incomplete")})`))}${line("= " + f("k_gross_profit"), money(s.gross_profit) + (s.gross_margin_pct != null ? ` · ${s.gross_margin_pct}%` : ""), "total")}${line("− " + f("k_opex"), money(s.operating_expenses))}${line("= " + f("k_net_profit"), money(s.net_profit), "total")}</div>
        ${s.supplier_expenses > 0 ? note(`${f("suppliers_separate")}: ${money(s.supplier_expenses)}`) : ""}
        ${incomplete ? `<div class="badge badge-warning" style="white-space:normal;margin-top:10px">${f("profit_incomplete").replace("{a}", s.lines_costed).replace("{b}", s.lines_total)}</div>` : ""}</div>` : ""}
      ${s.profit_locked ? `<div class="mk-card"><p class="mk-sub" style="margin:0">🔒 ${f("profit_locked")}</p></div>` : ""}
      <div class="mk-card" style="grid-column:1/-1">${bars(daily, "day", "net_sales", f("chart_daily"), (d) => String(d).slice(5, 10))}</div>
      <div class="mk-card" style="grid-column:1/-1">${bars(hourly, "hour", "orders", f("chart_hourly"), (h) => String(h))}</div>
      <details class="mk-card" style="grid-column:1/-1"><summary style="cursor:pointer;min-height:44px;display:flex;align-items:center;font-weight:600">${f("ov_how")}</summary><p class="mk-sub" style="margin:8px 0 0">${f("definitions")}</p></details></div>`;
  }

  async function listTab() {
    const r = range(), b = st.branch || null;
    let rows, total = null;
    if (st.tab === "orders") { rows = await R.fetchOrdersReport(staff.restaurant_id, b, r, st.page, PAGE); total = rows[0] ? Number(rows[0].total_count) : 0; }
    else rows = await FETCH[st.tab](staff.restaurant_id, b, r);
    if (st.tab === "payments") rows = rows.map((x) => ({ ...x, method_display: x.method_label || i18n.t(`fin.method_${String(x.method).toLowerCase()}`, x.method) }));
    st.data = { rows, total };
    const pages = total != null ? Math.max(1, Math.ceil(total / PAGE)) : 1;
    body().innerHTML = rows.length ? `${table(st.tab, rows)}${total != null ? `<div class="flex justify-between items-center mt-3"><span class="text-faint text-sm">${total} ${f("records")}</span><span class="flex gap-2 items-center"><button class="btn btn-secondary btn-sm" ${st.page <= 0 ? "disabled" : ""} data-rp="${st.page - 1}" aria-label="${i18n.t('common.back')}">‹</button><span class="text-sm">${st.page + 1} / ${pages}</span><button class="btn btn-secondary btn-sm" ${st.page + 1 >= pages ? "disabled" : ""} data-rp="${st.page + 1}" aria-label="${i18n.t('common.next')}">›</button></span></div>` : ""}` : empty(f("no_data"));
    body().querySelectorAll("[data-rp]").forEach((x) => x.addEventListener("click", () => { st.page = Number(x.dataset.rp); loadBody(); }));
  }

  async function loadBody() {
    body().innerHTML = `<div class="empty-state">${i18n.t("common.loading")}</div>`;
    try { await (st.tab === "overview" ? overview() : listTab()); }
    catch (e) { st.data = null; body().innerHTML = empty(serverErrorMessage(e)); }
  }

  async function load() { if (!st.ready) await init(); shell(); await loadBody(); }

  // CSV: ekrandaki filtreyle AYNI veri, ham sayılar (yerelleştirme/para simgesi yok). Dışa aktarma denetim kaydına yazılır.
  async function exportCsv() {
    if (!st.data) return ui.toastError(f("nothing_to_export"));
    const r = range();
    let csv, name;
    if (st.tab === "overview") {
      const s = st.data.summary;
      const pairs = Object.entries(s).filter(([, v]) => v !== null && typeof v !== "object").map(([k, v]) => ({ metric: k, value: v }));
      csv = toCsv([{ key: "metric", label: "metric" }, { key: "value", label: "value" }], pairs) + "\r\n\r\n" + toCsv([{ key: "day", label: "day" }, { key: "orders", label: "orders" }, { key: "gross", label: "gross" }, { key: "discounts", label: "discounts" }, { key: "net_sales", label: "net_sales" }], st.data.daily);
    } else {
      let rows = st.data.rows;
      if (st.tab === "orders" && st.data.total > rows.length) {                      // sayfalı rapor: dışa aktarımda TÜM satırlar (sayfa sayfa)
        rows = [];
        for (let p = 0; p * PAGE < st.data.total && p < 200; p++) rows.push(...(await R.fetchOrdersReport(staff.restaurant_id, st.branch || null, r, p, PAGE)));
      }
      csv = toCsv(cols(st.tab).map((c) => ({ key: c.key, label: c.key })), rows);
    }
    name = `servio-${st.tab}-${r.from}_${r.to}.csv`;
    downloadCsv(name, csv);
    logAuditEvent({ restaurantId: staff.restaurant_id, userId: staff.user_id, action: "REPORT_EXPORTED", entity: "reports", metadata: { report: st.tab, from: r.from, to: r.to, branch: st.branch || null } });
    ui.toastSuccess(f("exported"));
  }

  return { load };
}
