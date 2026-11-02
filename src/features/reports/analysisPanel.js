// "Yoğunluk & Analiz": dönem + hafta günü + SAAT aralığı seçilir; ısı haritası, saatlik grafik, en çok sipariş edilenler.
// Tüm sayılar sunucudan (report_insights, migration 0069). Bu modül yalnızca seçer ve gösterir; teknik terim yok.
import { i18n } from "../../i18n/i18n.js";
import { supabase } from "../../supabase/client.js";
import { escapeHtml, formatCurrency } from "../../utils/format.js";
import { serverErrorMessage } from "../../utils/serverErrors.js";
import { toCsv, downloadCsv } from "../../utils/csv.js";
import { fetchInsights } from "../../services/reports.js";
import { PERIODS, METRICS, ALL_DAYS, HOUR_PRESETS, periodRange, toggleDay, daysForServer, allDaysSelected, normalizeHours, hourLabel, hourSpan, isFullDay, buildGrid, heatLevel, hourlyValues, busiest, shareOf } from "./analysisModel.js";

const t = (k) => i18n.t(`ana.${k}`);
const DAY_KEYS = ALL_DAYS.map((d) => `d${d}`);

export function createAnalysisPanel({ root, staff }) {
  const st = { tz: "Europe/Istanbul", currency: "TRY", branches: [], branch: staff.branch_id || "", period: "last30", custom: {}, days: [], hFrom: 0, hTo: 23, metric: "orders", category: null, data: null, ready: false, req: 0 };
  const money = (v) => (v == null ? "—" : formatCurrency(v, st.currency));
  const dayName = (d) => t(`d${d}`);
  const fmtVal = (v) => (st.metric === "sales" ? money(v) : String(Math.round(v)));

  async function init() {
    const [{ data: rest }, { data: br }] = await Promise.all([
      supabase.from("restaurants").select("timezone, default_currency").eq("id", staff.restaurant_id).maybeSingle(),
      supabase.from("branches").select("id, name").eq("restaurant_id", staff.restaurant_id).order("name"),
    ]);
    st.tz = rest?.timezone || st.tz; st.currency = rest?.default_currency || st.currency; st.branches = br || [];
    st.ready = true;
  }

  const chip = (attr, val, label, pressed) => `<button type="button" class="an-chip" ${attr}="${val}" aria-pressed="${pressed}">${label}</button>`;
  const hourOptions = (sel) => Array.from({ length: 24 }, (_, h) => `<option value="${h}" ${h === sel ? "selected" : ""}>${hourLabel(h)}</option>`).join("");

  function shell() {
    const r = periodRange(st.period, st.tz, st.custom);
    root.innerHTML = `<div class="an">
      <div class="flex justify-between items-center" style="flex-wrap:wrap;gap:10px"><div><h2 class="mk-h" style="font-size:22px;margin:0">${t("title")}</h2><p class="mk-sub" style="margin:4px 0 0">${t("sub")}</p></div>
        <div class="flex gap-2"><button type="button" class="mk-btn" id="an-reset">${t("reset")}</button><button type="button" class="mk-btn" id="an-csv">⬇ ${t("export")}</button></div></div>
      <div class="mk-card an-filters">
        ${!staff.branch_id && st.branches.length > 1 ? `<div class="an-step"><h3>${t("branch")}</h3><select id="an-branch" class="an-select"><option value="">${t("all_branches")}</option>${st.branches.map((b) => `<option value="${b.id}" ${b.id === st.branch ? "selected" : ""}>${escapeHtml(b.name)}</option>`).join("")}</select></div>` : ""}
        <div class="an-step"><h3>${t("s1")}</h3><div class="an-chips" id="an-periods">${PERIODS.map((p) => chip("data-period", p, t(`p_${p}`), st.period === p)).join("")}</div>
          <div class="an-custom ${st.period === "custom" ? "" : "hidden"}" id="an-custom"><label>${t("from_date")}<input type="date" id="an-from" value="${r.from}"></label><label>${t("to_date")}<input type="date" id="an-to" value="${r.to}"></label></div></div>
        <div class="an-step"><h3>${t("s2")}</h3><div class="an-chips" id="an-days">${chip("data-alldays", "1", t("days_all"), allDaysSelected(st.days))}${ALL_DAYS.map((d) => chip("data-day", d, dayName(d), !allDaysSelected(st.days) && st.days.includes(d))).join("")}</div></div>
        <div class="an-step"><h3>${t("s3")}</h3>
          <div class="an-hours"><label>${t("h_from")}<select id="an-hfrom" class="an-select">${hourOptions(st.hFrom)}</select></label><label>${t("h_to")}<select id="an-hto" class="an-select">${hourOptions(st.hTo)}</select></label></div>
          <div class="an-chips" id="an-hpresets">${Object.entries(HOUR_PRESETS).map(([k, [a, b]]) => chip("data-hpreset", k, `${t(`h_${k}`)}`, st.hFrom === a && st.hTo === b)).join("")}</div>
          <p class="mk-hint">${t("h_hint")}</p></div>
        <div class="an-step"><h3>${t("s4")}</h3><div class="an-chips" id="an-metrics" role="group">${METRICS.map((m) => chip("data-metric", m, t(`m_${m}`), st.metric === m)).join("")}</div><p class="mk-hint">${t("m_visits_hint")}</p></div>
      </div>
      <div id="an-out" aria-live="polite"></div></div>`;
    wire();
  }

  function syncFilters() {
    const r = periodRange(st.period, st.tz, st.custom), $ = (s) => root.querySelector(s);
    root.querySelectorAll("[data-period]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.period === st.period)));
    $("#an-custom").classList.toggle("hidden", st.period !== "custom"); $("#an-from").value = r.from; $("#an-to").value = r.to;
    $("[data-alldays]").setAttribute("aria-pressed", String(allDaysSelected(st.days)));
    root.querySelectorAll("[data-day]").forEach((b) => b.setAttribute("aria-pressed", String(!allDaysSelected(st.days) && st.days.includes(Number(b.dataset.day)))));
    $("#an-hfrom").value = st.hFrom; $("#an-hto").value = st.hTo;
    root.querySelectorAll("[data-hpreset]").forEach((b) => { const [a, z] = HOUR_PRESETS[b.dataset.hpreset]; b.setAttribute("aria-pressed", String(st.hFrom === a && st.hTo === z)); });
    root.querySelectorAll("[data-metric]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.metric === st.metric)));
  }

  let timer = null;
  const refresh = () => { syncFilters(); clearTimeout(timer); timer = setTimeout(loadResults, 250); };
  function wire() {
    const $ = (s) => root.querySelector(s);
    $("#an-periods").addEventListener("click", (e) => { const b = e.target.closest("[data-period]"); if (!b) return; st.period = b.dataset.period; refresh(); });
    $("#an-from").addEventListener("change", (e) => { st.custom.from = e.target.value; st.custom.to ||= e.target.value; refresh(); });
    $("#an-to").addEventListener("change", (e) => { st.custom.to = e.target.value; st.custom.from ||= e.target.value; refresh(); });
    $("#an-days").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; st.days = b.dataset.alldays ? [] : toggleDay(st.days, Number(b.dataset.day)); if (st.days.length === 7) st.days = []; refresh(); });
    const hours = () => { [st.hFrom, st.hTo] = normalizeHours($("#an-hfrom").value, $("#an-hto").value); refresh(); };
    $("#an-hfrom").addEventListener("change", hours); $("#an-hto").addEventListener("change", hours);
    $("#an-hpresets").addEventListener("click", (e) => { const b = e.target.closest("[data-hpreset]"); if (!b) return; [st.hFrom, st.hTo] = HOUR_PRESETS[b.dataset.hpreset]; refresh(); });
    $("#an-metrics").addEventListener("click", (e) => { const b = e.target.closest("[data-metric]"); if (!b) return; st.metric = b.dataset.metric; syncFilters(); if (st.data) renderResults(); });
    $("#an-branch")?.addEventListener("change", (e) => { st.branch = e.target.value; refresh(); });
    $("#an-reset").addEventListener("click", () => { Object.assign(st, { period: "last30", custom: {}, days: [], hFrom: 0, hTo: 23, category: null, metric: "orders" }); refresh(); });
    $("#an-csv").addEventListener("click", exportCsv);
  }

  async function loadResults() {
    const my = ++st.req, out = root.querySelector("#an-out");
    out.innerHTML = `<div class="mk-card"><div class="empty-state">${t("loading")}</div></div>`;
    try {
      const data = await fetchInsights(staff.restaurant_id, st.branch || null, periodRange(st.period, st.tz, st.custom), { days: daysForServer(st.days), hourFrom: st.hFrom, hourTo: st.hTo, category: st.category });
      if (my !== st.req) return;                                   // eski cevap: daha yeni bir seçim var
      st.data = data; renderResults();
    } catch (e) { if (my === st.req) out.innerHTML = `<div class="mk-card"><div class="empty-state">${escapeHtml(serverErrorMessage(e))}</div></div>`; }
  }

  // ---- gösterim ----
  const scopeText = () => {
    const r = periodRange(st.period, st.tz, st.custom);
    const days = allDaysSelected(st.days) ? t("scope_all_days") : st.days.map(dayName).join(" · ");
    const hours = isFullDay(st.hFrom, st.hTo) ? t("scope_all_hours") : `${hourLabel(st.hFrom)}–${String(st.hTo).padStart(2, "0")}:59`;
    return [days, hours, st.period === "custom" ? `${r.from} → ${r.to}` : t(`p_${st.period}`)];
  };
  const kpi = (label, value) => `<div class="an-kpi"><span>${label}</span><b>${value}</b></div>`;
  const narrowed = () => !(allDaysSelected(st.days) && isFullDay(st.hFrom, st.hTo));           // hepsi seçiliyken tüm hücreleri çerçevelemeyiz (gürültü)
  const inWindow = (d, h) => narrowed() && (allDaysSelected(st.days) || st.days.includes(d)) && h >= st.hFrom && h <= st.hTo;

  function heatmap(d) {
    const { grid, max } = buildGrid(d.heatmap, st.metric);
    const head = Array.from({ length: 24 }, (_, h) => `<span class="an-hh">${h % 3 === 0 ? String(h).padStart(2, "0") : ""}</span>`).join("");
    const rows = ALL_DAYS.map((day) => `<div class="an-hr"><span class="an-dn">${escapeHtml(dayName(day))}</span>${Array.from({ length: 24 }, (_, h) => { const v = grid[day - 1][h];
      return `<button type="button" class="an-cell l${heatLevel(v, max)} ${inWindow(day, h) ? "win" : ""}" data-d="${day}" data-h="${h}" aria-label="${escapeHtml(`${dayName(day)} ${hourLabel(h)}: ${fmtVal(v)}`)}" title="${escapeHtml(`${dayName(day)} ${hourLabel(h)} — ${fmtVal(v)}`)}"></button>`; }).join("")}</div>`).join("");
    return `<div class="mk-card"><h3 class="mk-h">${t("heat_t")}</h3><p class="mk-sub" style="margin-bottom:10px">${t("heat_hint")}</p>
      <div class="an-heat-wrap"><div class="an-heat"><div class="an-hr an-hrow"><span class="an-dn"></span>${head}</div>${rows}</div></div>
      <div class="an-legend"><span>${t("less")}</span>${[0, 1, 2, 3, 4].map((l) => `<i class="an-cell l${l}"></i>`).join("")}<span>${t("more")}</span></div></div>`;
  }
  function hourlyChart(d) {
    const vals = hourlyValues(d.hourly, st.metric), max = Math.max(...vals, 1), W = 720, H = 150, bw = W / 24;
    return `<div class="mk-card"><h3 class="mk-h">${t("hourly_t")}</h3><p class="mk-sub" style="margin-bottom:10px">${t("hourly_hint")}</p>
      <svg viewBox="0 0 ${W} ${H + 20}" width="100%" role="group" aria-label="${escapeHtml(t("hourly_t"))}" class="an-bars">${vals.map((v, h) => { const bh = Math.round((v / max) * H), on = h >= st.hFrom && h <= st.hTo;
        return `<g class="an-bar ${on ? "on" : ""}" data-hbar="${h}" tabindex="0" role="button" aria-label="${escapeHtml(`${hourLabel(h)}: ${fmtVal(v)}`)}"><title>${escapeHtml(`${hourSpan(h)} — ${fmtVal(v)}`)}</title>
        <rect x="${h * bw}" y="0" width="${bw}" height="${H}" fill="transparent"/><rect x="${h * bw + 2}" y="${H - bh}" width="${bw - 4}" height="${Math.max(bh, v > 0 ? 2 : 0)}" rx="3"/>
        ${h % 2 === 0 ? `<text x="${h * bw + bw / 2}" y="${H + 14}" text-anchor="middle">${String(h).padStart(2, "0")}</text>` : ""}</g>`; }).join("")}</svg></div>`;
  }
  function weekChart(d) {
    const vals = d.weekday.map((w) => Number(w[{ sales: "net_sales", orders: "orders", visits: "visits" }[st.metric]]) || 0), max = Math.max(...vals, 1);
    return `<div class="mk-card"><h3 class="mk-h">${t("week_t")}</h3><div class="an-week">${ALL_DAYS.map((day, i) => `<div class="an-wrow"><span>${escapeHtml(dayName(day))}</span><div class="an-track"><div class="an-fill ${allDaysSelected(st.days) || st.days.includes(day) ? "" : "dim"}" style="width:${Math.round((vals[i] / max) * 100)}%"></div></div><b>${escapeHtml(fmtVal(vals[i]))}</b></div>`).join("")}</div></div>`;
  }
  function productsCard(d) {
    if (d.products_locked) return `<div class="mk-card"><h3 class="mk-h">${t("prod_t")}</h3><p class="mk-sub" style="margin:0">🔒 ${t("locked")}</p></div>`;
    const tot = d.products.reduce((s, p) => s + Number(p.units), 0), max = Math.max(...d.products.map((p) => Number(p.units)), 1);
    return `<div class="mk-card"><h3 class="mk-h">${t("prod_t")}</h3><p class="mk-sub" style="margin-bottom:10px">${t("prod_hint")}</p>
      <div class="an-chips" id="an-cats">${chip("data-cat", "", t("cat_all"), !st.category)}${(d.categories || []).map((c) => chip("data-cat", c.category_id, escapeHtml(c.name), st.category === c.category_id)).join("")}</div>
      ${d.products.length ? `<ol class="an-list">${d.products.map((p, i) => `<li><span class="an-rank">${i + 1}</span><div class="an-pmain"><div class="an-pname"><b>${escapeHtml(p.name)}</b><span>${escapeHtml(p.category || "")}</span></div><div class="an-track"><div class="an-fill" style="width:${Math.round((Number(p.units) / max) * 100)}%"></div></div></div>
        <div class="an-pnum"><b>${p.units} ${t("units")}</b><span>${shareOf(Number(p.units), tot)}% · ${money(p.net_sales)}</span></div></li>`).join("")}</ol>` : `<div class="empty-state">${t("prod_none")}</div>`}</div>`;
  }
  function categoriesCard(d) {
    if (d.products_locked || !d.categories?.length) return "";
    const tot = d.categories.reduce((s, c) => s + Number(c.net_sales), 0);
    return `<div class="mk-card"><h3 class="mk-h">${t("cats_t")}</h3><div class="an-week">${d.categories.map((c) => `<div class="an-wrow"><span>${escapeHtml(c.name)}</span><div class="an-track"><div class="an-fill" style="width:${shareOf(Number(c.net_sales), tot)}%"></div></div><b>${shareOf(Number(c.net_sales), tot)}% · ${money(c.net_sales)}</b></div>`).join("")}</div></div>`;
  }

  function renderResults() {
    const d = st.data, out = root.querySelector("#an-out"), w = d.window;
    const empty = !w.orders && !w.visits;
    const hourVals = hourlyValues(d.hourly, st.metric), weekVals = d.weekday.map((x) => Number(x[{ sales: "net_sales", orders: "orders", visits: "visits" }[st.metric]]) || 0);
    const ph = busiest(hourVals), pd = busiest(weekVals);
    out.innerHTML = `<div class="an-results">
      <div class="an-scope">${scopeText().map((x) => `<span class="an-tag">${escapeHtml(x)}</span>`).join("")}</div>
      <div class="an-kpis">${kpi(t("k_sales"), money(w.net_sales))}${kpi(t("k_orders"), w.orders)}${kpi(t("k_visits"), w.visits)}${kpi(t("k_items"), w.items ?? 0)}${kpi(t("k_avg"), money(w.avg_order))}</div>
      ${empty ? `<div class="mk-card"><div class="empty-state">${t("no_data")}</div></div>` : `
      <div class="an-peaks"><div class="an-peak"><span>${t("peak_hour")}</span><b>${ph == null ? "—" : hourSpan(ph)}</b></div><div class="an-peak"><span>${t("peak_day")}</span><b>${pd == null ? "—" : escapeHtml(dayName(pd + 1))}</b></div></div>
      ${heatmap(d)}${hourlyChart(d)}${weekChart(d)}${productsCard(d)}${categoriesCard(d)}`}</div>`;
    out.querySelectorAll(".an-cell[data-d]").forEach((c) => c.addEventListener("click", () => { st.days = [Number(c.dataset.d)]; st.hFrom = st.hTo = Number(c.dataset.h); refresh(); }));
    out.querySelectorAll("[data-hbar]").forEach((g) => { const pick = () => { st.hFrom = st.hTo = Number(g.dataset.hbar); refresh(); }; g.addEventListener("click", pick); g.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(); } }); });
    out.querySelector("#an-cats")?.addEventListener("click", (e) => { const b = e.target.closest("[data-cat]"); if (!b) return; st.category = b.dataset.cat || null; loadResults(); });
  }

  function exportCsv() {
    const d = st.data; if (!d) return;
    const r = periodRange(st.period, st.tz, st.custom);
    const hours = toCsv([{ key: "h", label: t("col_hour") }, { key: "o", label: t("col_orders") }, { key: "s", label: t("col_sales") }, { key: "v", label: t("col_visits") }], d.hourly.map((x) => ({ h: hourLabel(x.hour), o: x.orders, s: x.net_sales, v: x.visits })));
    const prods = d.products ? "\r\n\r\n" + toCsv([{ key: "n", label: t("col_product") }, { key: "u", label: t("col_units") }, { key: "s", label: t("col_sales") }], d.products.map((p) => ({ n: p.name, u: p.units, s: p.net_sales }))) : "";
    downloadCsv(`servio-analysis-${r.from}_${r.to}.csv`, hours + prods);
  }

  async function load() { if (!st.ready) await init(); shell(); await loadResults(); }
  return { load };
}
