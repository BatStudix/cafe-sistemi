// Herkese açık restoran sayfası: online sipariş (paket/gel-al/teslimat) + rezervasyon. Giriş gerekmez (anon).
// Güvenlik: fiyat/KDV/modifikatör kuralları SUNUCUDA (create_online_order); burada gösterilen tutarlar tahmindir.
import { i18n, cycleLocale } from "../../i18n/i18n.js";
import { initA11y } from "../../utils/a11y.js";
import { escapeHtml, formatCurrency } from "../../utils/format.js";
import { serverErrorMessage } from "../../utils/serverErrors.js";
import { createCart, validateModifiers } from "../../utils/cart.js";
import { toastError, toastSuccess } from "../../utils/toast.js";
import { zonedTimeToIso } from "../../utils/dateRange.js";
import { fetchPublicMenu } from "../../services/menu.js";
import * as P from "../../services/publicOrdering.js";

const t = (k) => i18n.t(`pub.${k}`);
const TYPE_ICON = { DELIVERY: "🛵", PICKUP: "🛍️", TAKEAWAY: "🥡" };

function parseSlug() {
  const m = window.location.pathname.match(/\/restaurant\/([a-z0-9-]+)/i);
  return (m && m[1]) || window.location.hash.replace("#", "") || new URLSearchParams(window.location.search).get("slug") || "";
}

export async function startPublicPage(root) {
  await i18n.init();
  initA11y();
  const slug = parseSlug().toLowerCase();
  const st = { slug, info: null, menu: null, branch: "", type: "", tab: "order", cart: null, cartReq: crypto.randomUUID(), cat: null, tracked: null, timer: null };
  const money = (v) => formatCurrency(v, st.info?.currency || "TRY");
  const $ = (s) => root.querySelector(s);
  const KEY = { order: `servio_pub_order_${slug}`, res: `servio_pub_res_${slug}` };
  const load = (k) => { try { return JSON.parse(localStorage.getItem(KEY[k]) || "null"); } catch { return null; } };
  const save = (k, v) => { try { v ? localStorage.setItem(KEY[k], JSON.stringify(v)) : localStorage.removeItem(KEY[k]); } catch { /* özel mod */ } };

  if (!slug) { root.innerHTML = `<div class="empty-state" style="margin:40px auto">${t("not_found")}</div>`; return; }
  root.innerHTML = `<div class="empty-state" style="margin:40px auto">${i18n.t("common.loading")}</div>`;
  try { st.info = await P.getPublicRestaurant(slug); } catch (e) { root.innerHTML = `<div class="empty-state" style="margin:40px auto">${serverErrorMessage(e)}</div>`; return; }
  if (!st.info || !Array.isArray(st.info.branches)) { root.innerHTML = `<div class="empty-state" style="margin:40px auto">${t("not_found")}</div>`; return; }
  st.cart = createCart(`servio_pub_cart_${slug}`);
  st.branch = st.info.branches.length === 1 ? st.info.branches[0].id : "";
  st.type = st.info.order_types[0] || "";
  st.tracked = load("order");
  document.title = `${st.info.name} · Servio`;

  const shell = () => {
    root.innerHTML = `
      <header style="display:flex;align-items:center;gap:12px;padding:12px 16px;border-bottom:1px solid var(--border)">
        ${st.info.logo_url ? `<img src="${escapeHtml(st.info.logo_url)}" alt="" width="40" height="40" style="border-radius:50%;object-fit:cover" data-hide-on-error>` : ""}
        <h1 style="font-size:20px;flex:1;margin:0">${escapeHtml(st.info.name)}</h1><button class="btn btn-ghost btn-sm" id="pub-lang" aria-label="${t("language")}">🌐 ${i18n.locale.toUpperCase()}</button></header>
      <nav class="salon-tabs" style="padding:0 16px;margin:0" role="tablist">${[st.info.online_ordering ? "order" : null, st.info.reservations ? "reserve" : null].filter(Boolean).map((k) => `<button class="salon-tab ${st.tab === k ? "active" : ""}" role="tab" aria-selected="${st.tab === k}" data-pt="${k}">${t("tab_" + k)}</button>`).join("")}</nav>
      <main id="pub-main" style="padding:16px;max-width:820px;margin:0 auto;padding-bottom:110px"></main>
      <button class="btn btn-primary hidden" id="pub-cart-btn" style="position:fixed;inset-inline:16px;bottom:16px;z-index:30;justify-content:space-between;display:flex" type="button"><span id="pub-cart-label"></span><span id="pub-cart-total"></span></button>
      <div class="modal-overlay hidden" id="pub-overlay" role="dialog" aria-modal="true"><div class="modal" style="max-width:560px;max-height:90vh;overflow:auto" id="pub-modal"></div></div>`;
    root.querySelectorAll("img[data-hide-on-error]").forEach((i) => i.addEventListener("error", () => i.remove(), { once: true }));
    $("#pub-lang").addEventListener("click", async () => { await cycleLocale(); shell(); draw(); });
    root.querySelectorAll("[data-pt]").forEach((b) => b.addEventListener("click", () => { st.tab = b.dataset.pt; shell(); draw(); }));
    $("#pub-overlay").addEventListener("click", (e) => { if (e.target.id === "pub-overlay") closeModal(); });
    $("#pub-cart-btn").addEventListener("click", openCart);
  };
  const openModal = (html) => { $("#pub-modal").onchange = null; $("#pub-modal").innerHTML = html; $("#pub-overlay").classList.remove("hidden"); };
  const closeModal = () => $("#pub-overlay").classList.add("hidden");
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeModal(); });

  const cartBtn = () => {
    const b = $("#pub-cart-btn"); if (!b) return;
    const n = st.cart.count();
    b.classList.toggle("hidden", !(n && st.tab === "order" && !st.tracked));
    $("#pub-cart-label").textContent = `${t("cart")} · ${n}`; $("#pub-cart-total").textContent = money(st.cart.subtotal());
  };

  async function draw() {
    if (st.tab === "order" && !st.info.online_ordering && st.info.reservations) st.tab = "reserve";
    if (st.tab === "reserve" && !st.info.reservations) st.tab = "order";
    if (!st.info.online_ordering && !st.info.reservations) { $("#pub-main").innerHTML = `<div class="empty-state">${t("closed")}</div>`; return; }
    if (st.tab === "reserve") return drawReserve();
    if (st.tracked) return drawTracking();
    await drawOrder();
  }

  /* ------------------------------- SİPARİŞ ------------------------------- */
  async function drawOrder() {
    const main = $("#pub-main");
    if (!st.menu) { main.innerHTML = `<div class="empty-state">${i18n.t("common.loading")}</div>`; try { st.menu = await fetchPublicMenu(st.info.id); } catch (e) { main.innerHTML = `<div class="empty-state">${serverErrorMessage(e)}</div>`; return; } }
    const items = st.menu.items.filter((i) => !st.branch || !i.branch_id || i.branch_id === st.branch);
    const cats = st.menu.categories.filter((c) => items.some((i) => i.category_id === c.id));
    st.cat = cats.some((c) => c.id === st.cat) ? st.cat : cats[0]?.id;
    main.innerHTML = `
      <div class="card"><div class="flex gap-2" style="flex-wrap:wrap">
        ${st.info.branches.length > 1 ? `<div class="field" style="flex:1;min-width:180px"><label for="pub-branch">${t("branch")}</label><select id="pub-branch"><option value="">${t("choose_branch")}</option>${st.info.branches.map((b) => `<option value="${b.id}" ${b.id === st.branch ? "selected" : ""}>${escapeHtml(b.name)}${b.address ? ` — ${escapeHtml(b.address)}` : ""}</option>`).join("")}</select></div>` : ""}
        <div class="field" style="flex:1;min-width:220px"><label>${t("order_type")}</label><div class="flex gap-2">${st.info.order_types.map((k) => `<button type="button" class="btn ${st.type === k ? "btn-primary" : "btn-secondary"} btn-sm" data-type="${k}">${TYPE_ICON[k]} ${t("type_" + k.toLowerCase())}</button>`).join("")}</div></div></div>
        ${st.info.min_order > 0 ? `<div class="text-faint text-sm mt-1">${t("min_order")}: ${money(st.info.min_order)}</div>` : ""}</div>
      ${!st.branch ? `<div class="empty-state mt-3">${t("choose_branch_first")}</div>` : `
      <div class="flex gap-2 mt-3" style="overflow-x:auto" role="tablist">${cats.map((c) => `<button class="btn ${c.id === st.cat ? "btn-primary" : "btn-secondary"} btn-sm" data-cat="${c.id}" style="white-space:nowrap">${escapeHtml(c.name)}</button>`).join("")}</div>
      <div id="pub-items" class="mt-2">${items.filter((i) => i.category_id === st.cat).map((i) => `<div class="card mt-2" style="cursor:pointer" tabindex="0" role="button" data-item="${i.id}"><div class="flex justify-between"><div><b>${escapeHtml(i.name)}</b>${i.description ? `<div class="text-faint text-sm">${escapeHtml(i.description)}</div>` : ""}</div><b>${money(unit(i))}</b></div></div>`).join("") || `<div class="empty-state">${t("no_items")}</div>`}</div>`}`;
    $("#pub-branch")?.addEventListener("change", (e) => { st.branch = e.target.value; draw(); });
    main.querySelectorAll("[data-type]").forEach((b) => b.addEventListener("click", () => { st.type = b.dataset.type; draw(); }));
    main.querySelectorAll("[data-cat]").forEach((b) => b.addEventListener("click", () => { st.cat = b.dataset.cat; draw(); }));
    main.querySelectorAll("[data-item]").forEach((c) => { const open = () => itemSheet(items.find((i) => i.id === c.dataset.item)); c.addEventListener("click", open); c.addEventListener("keydown", (e) => { if (e.key === "Enter") open(); }); });
    cartBtn();
  }
  const unit = (i) => (i.discounted_price != null && i.discounted_price < i.price ? Number(i.discounted_price) : Number(i.price));

  function itemSheet(item) {
    const groups = (item.menu_item_options || []).slice().sort((a, b) => a.sort_order - b.sort_order);
    openModal(`<div class="modal-header"><h3>${escapeHtml(item.name)}</h3><button class="btn btn-ghost btn-sm" id="m-close" aria-label="${i18n.t("common.close")}">✕</button></div>
      ${item.description ? `<p class="text-muted">${escapeHtml(item.description)}</p>` : ""}${item.allergens?.length ? `<p class="text-faint text-sm">⚠ ${escapeHtml(item.allergens.join(", "))}</p>` : ""}
      ${groups.map((g) => { const vals = (g.menu_item_option_values || []).filter((v) => v.is_available !== false).sort((a, b) => a.sort_order - b.sort_order); if (!vals.length) return ""; const min = Math.max(g.min_selections || 0, g.is_required ? 1 : 0);
        return `<fieldset data-group="${g.id}" style="border:0;padding:0;margin:14px 0 0"><legend><b>${escapeHtml(g.name)}</b> <span class="text-faint text-sm">${min ? t("required") : t("optional")}${g.max_selections > 1 ? ` · ${t("max")} ${g.max_selections}` : ""}</span></legend>
        ${vals.map((v) => `<label class="flex items-center gap-2" style="padding:6px 0"><input type="${g.max_selections > 1 ? "checkbox" : "radio"}" name="g-${g.id}" value="${v.id}" data-label="${escapeHtml(v.label)}" data-delta="${Number(v.price_delta || 0)}"><span style="flex:1">${escapeHtml(v.label)}</span>${Number(v.price_delta) ? `<span>${Number(v.price_delta) > 0 ? "+" : ""}${money(v.price_delta)}</span>` : ""}</label>`).join("")}</fieldset>`; }).join("")}
      <div class="field mt-3"><label for="m-note">${t("item_note")}</label><input id="m-note" maxlength="200"></div>
      <div class="flex gap-2 mt-3" style="align-items:center"><button class="btn btn-secondary btn-sm" id="q-minus" aria-label="−">−</button><b id="q-val">1</b><button class="btn btn-secondary btn-sm" id="q-plus" aria-label="+">+</button><button class="btn btn-primary" id="m-add" style="flex:1;display:flex;justify-content:space-between"><span>${t("add")}</span><span id="m-total"></span></button></div>`);
    let qty = 1;
    const sel = () => [...$("#pub-modal").querySelectorAll("input[data-label]:checked")].map((x) => ({ optionValueId: x.value, label: x.dataset.label, priceDelta: Number(x.dataset.delta) }));
    const refresh = () => { $("#q-val").textContent = qty; $("#m-total").textContent = money(Math.max(0, unit(item) + sel().reduce((s, m) => s + m.priceDelta, 0)) * qty); };
    $("#pub-modal").onchange = refresh; refresh(); // openModal her açılışta sıfırlar: eski sheet dinleyicisi sepet formunda çalışmaz
    $("#m-close").addEventListener("click", closeModal);
    $("#q-minus").addEventListener("click", () => { qty = Math.max(1, qty - 1); refresh(); }); $("#q-plus").addEventListener("click", () => { qty = Math.min(99, qty + 1); refresh(); });
    $("#m-add").addEventListener("click", () => {
      const mods = sel(), chk = validateModifiers(item.menu_item_options, mods.map((m) => m.optionValueId));
      if (!chk.ok) { toastError(`${chk.group.name}: ${i18n.t(chk.reason === "required" ? "srverr.MODIFIER_REQUIRED" : "srverr.MODIFIER_MAX_EXCEEDED")}`); return; }
      st.cart.add({ menuItemId: item.id, name: item.name, unitPrice: unit(item), quantity: qty, note: $("#m-note").value, modifiers: mods }); st.cartReq = crypto.randomUUID(); closeModal(); cartBtn(); toastSuccess(`${item.name} ✓`);
    });
  }

  function openCart() {
    if (!st.cart.count()) return;
    const type = st.type, minMet = !(st.info.min_order > 0) || st.cart.subtotal() >= st.info.min_order;
    openModal(`<div class="modal-header"><h3>${t("your_order")}</h3><button class="btn btn-ghost btn-sm" id="m-close" aria-label="${i18n.t("common.close")}">✕</button></div>
      ${st.cart.lines.map((l) => `<div class="flex justify-between mt-2"><div><div>${l.quantity}× ${escapeHtml(l.name)}</div>${l.modifiers.length ? `<div class="text-faint text-sm">${l.modifiers.map((m) => escapeHtml(m.label)).join(", ")}</div>` : ""}${l.note ? `<div class="text-faint text-sm">📝 ${escapeHtml(l.note)}</div>` : ""}<button class="btn btn-ghost btn-sm" data-rm="${l.key}">${t("remove")}</button></div><b>${money(st.cart.lineTotal(l))}</b></div>`).join("")}
      <div class="flex justify-between mt-3"><b>${t("total")}</b><b>${money(st.cart.subtotal())}</b></div><div class="text-faint text-sm">${t("tax_note")}</div>
      <hr class="mt-3"><h4 class="mt-2">${TYPE_ICON[type]} ${t("type_" + type.toLowerCase())}</h4>
      <div class="field mt-2"><label for="c-name">${t("name")}</label><input id="c-name" maxlength="120" autocomplete="name" required></div>
      <div class="field mt-2"><label for="c-phone">${t("phone")}</label><input id="c-phone" type="tel" maxlength="40" autocomplete="tel" required></div>
      ${type === "DELIVERY" ? `<div class="field mt-2"><label for="c-addr">${t("address")}</label><textarea id="c-addr" maxlength="300" required></textarea></div><div class="field mt-2"><label for="c-dnotes">${t("delivery_notes")}</label><input id="c-dnotes" maxlength="300"></div>` : ""}
      ${type === "PICKUP" ? `<div class="field mt-2"><label for="c-pick">${t("pickup_time")}</label><input id="c-pick" type="time" required><div class="text-faint text-sm">${t("lead").replace("{n}", st.info.pickup_lead_minutes)}</div></div>` : ""}
      <div class="field mt-2"><label for="c-notes">${t("order_note")}</label><input id="c-notes" maxlength="300"></div>
      <p class="text-faint text-sm mt-2">${t("payment_note")}</p>
      ${minMet ? "" : `<div class="badge badge-warning">${t("min_order")}: ${money(st.info.min_order)}</div>`}
      <button class="btn btn-primary btn-block mt-3" id="c-place" ${minMet ? "" : "disabled"}>${t("place")}</button>`);
    $("#m-close").addEventListener("click", closeModal);
    $("#pub-modal").querySelectorAll("[data-rm]").forEach((b) => b.addEventListener("click", () => { st.cart.remove(b.dataset.rm); st.cartReq = crypto.randomUUID(); cartBtn(); st.cart.count() ? openCart() : closeModal(); }));
    $("#c-place").addEventListener("click", async (ev) => {
      const name = $("#c-name").value.trim(), phone = $("#c-phone").value.trim();
      if (!name || phone.replace(/\D/g, "").length < 7) return toastError(t("contact_required"));
      const customer = { name, phone };
      if (type === "DELIVERY") { customer.address = $("#c-addr").value.trim(); customer.delivery_notes = $("#c-dnotes").value.trim(); if (!customer.address) return toastError(t("address_required")); }
      if (type === "PICKUP") {
        const tm = $("#c-pick").value; if (!tm) return toastError(t("pickup_required"));
        const today = new Intl.DateTimeFormat("en-CA").format(new Date()); let iso = new Date(`${today}T${tm}:00`).toISOString();
        if (new Date(iso) < new Date(Date.now() + 5 * 60000)) iso = new Date(new Date(iso).getTime() + 86400000).toISOString(); // geçmişse yarın
        customer.pickup_at = iso;
      }
      const btn = ev.currentTarget; btn.disabled = true; btn.textContent = t("placing");
      try {
        const res = await P.createOnlineOrder({ slug, branchId: st.branch, orderType: type, cartItems: st.cart.lines, customer, notes: $("#c-notes").value, clientRequestId: st.cartReq });
        st.tracked = { id: res.id, token: res.access_token, number: res.order_number }; save("order", st.tracked); st.cart.clear(); st.cartReq = crypto.randomUUID();
        closeModal(); toastSuccess(t("placed")); draw(); cartBtn();
      } catch (e) { btn.disabled = false; btn.textContent = t("place"); toastError(serverErrorMessage(e)); } // sepet korunur
    });
  }

  async function drawTracking() {
    clearInterval(st.timer);
    const main = $("#pub-main"), paint = (o) => {
      const steps = o.order_type === "DELIVERY" ? ["RECEIVED", "CONFIRMED", "PREPARING", "READY", "OUT_FOR_DELIVERY", "DELIVERED"] : ["RECEIVED", "CONFIRMED", "PREPARING", "READY", "PICKED_UP"];
      const cur = o.status === "CANCELLED" || o.delivery_status === "CANCELLED" ? "CANCELLED" : (o.delivery_status || "RECEIVED"), idx = steps.indexOf(cur);
      main.innerHTML = `<div class="card"><h2>${t("order_no")} #${o.order_number}</h2>
        ${cur === "CANCELLED" ? `<div class="badge badge-danger">${t("st_cancelled")}</div>` : `<ol style="list-style:none;padding:0;margin:12px 0">${steps.map((s, i) => `<li style="padding:6px 0;${i <= idx ? "font-weight:700" : "opacity:.45"}">${i <= idx ? "●" : "○"} ${t("st_" + s.toLowerCase())}</li>`).join("")}</ol>`}
        ${o.pickup_at ? `<div>⏰ ${t("pickup_time")}: <b>${new Date(o.pickup_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</b></div>` : ""}
        <div class="mt-2">${o.items.map((i) => `<div>${i.quantity}× ${escapeHtml(i.name)}${i.modifiers.length ? ` <span class="text-faint text-sm">(${i.modifiers.map(escapeHtml).join(", ")})</span>` : ""}</div>`).join("")}</div>
        <div class="mt-2"><b>${t("total")}: ${money(o.total)}</b> · <span class="text-faint">${t("pay_on_receipt")}</span></div>
        <button class="btn btn-primary mt-3" id="t-new">${t("new_order")}</button></div>`;
      $("#t-new").addEventListener("click", () => { clearInterval(st.timer); st.tracked = null; save("order", null); draw(); });
      if (["DELIVERED", "PICKED_UP", "CANCELLED"].includes(cur)) clearInterval(st.timer);
    };
    const poll = async () => { try { const o = await P.getOnlineOrderStatus(st.tracked.id, st.tracked.token); if (!o) { st.tracked = null; save("order", null); clearInterval(st.timer); return draw(); } paint(o); } catch { /* geçici ağ hatası: son görünüm kalır */ } };
    main.innerHTML = `<div class="empty-state">${i18n.t("common.loading")}</div>`; await poll();
    st.timer = setInterval(() => { if (!document.hidden && st.tracked) poll(); }, 10000);
    cartBtn();
  }

  /* ------------------------------ REZERVASYON ------------------------------ */
  async function drawReserve() {
    const main = $("#pub-main"), r = load("res");
    if (r) {
      let cur = null; try { cur = await P.getPublicReservation(r.id, r.token); } catch { /* ağ */ }
      if (cur) {
        main.innerHTML = `<div class="card"><h2>${t("res_yours")}</h2><div class="mt-2"><b>${escapeHtml(cur.customer_name)}</b> · ${cur.guests} ${t("guests")}</div><div>📅 ${new Date(cur.reserved_at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}</div><div class="mt-2"><span class="badge badge-info">${t("rs_" + cur.status.toLowerCase())}</span></div><p class="text-faint text-sm mt-2">${t("res_pending_note")}</p>
          <div class="flex gap-2 mt-3">${["PENDING", "CONFIRMED"].includes(cur.status) ? `<button class="btn btn-danger" id="rs-cancel">${t("res_cancel")}</button>` : ""}<button class="btn btn-secondary" id="rs-new">${t("res_new")}</button></div></div>`;
        $("#rs-new").addEventListener("click", () => { save("res", null); drawReserve(); });
        $("#rs-cancel")?.addEventListener("click", async () => { try { await P.cancelPublicReservation(r.id, r.token); toastSuccess(t("res_cancelled")); drawReserve(); } catch (e) { toastError(serverErrorMessage(e)); } });
        return;
      }
      save("res", null);
    }
    const tomorrow = new Intl.DateTimeFormat("en-CA").format(new Date(Date.now() + 86400000));
    main.innerHTML = `<div class="card"><h2>${t("tab_reserve")}</h2>
      ${st.info.branches.length > 1 ? `<div class="field mt-2"><label for="r-branch">${t("branch")}</label><select id="r-branch">${st.info.branches.map((b) => `<option value="${b.id}">${escapeHtml(b.name)}</option>`).join("")}</select></div>` : ""}
      <div class="flex gap-2 mt-2" style="flex-wrap:wrap"><div class="field" style="flex:1"><label for="r-date">${t("date")}</label><input id="r-date" type="date" min="${tomorrow.slice(0, 8)}01" value="${tomorrow}"></div><div class="field" style="flex:1"><label for="r-time">${t("time")}</label><input id="r-time" type="time" value="19:00"></div><div class="field" style="flex:1"><label for="r-guests">${t("guests")}</label><input id="r-guests" type="number" min="1" max="20" value="2"></div></div>
      <div class="field mt-2"><label for="r-name">${t("name")}</label><input id="r-name" maxlength="120" autocomplete="name"></div><div class="field mt-2"><label for="r-phone">${t("phone")}</label><input id="r-phone" type="tel" maxlength="40" autocomplete="tel"></div>
      <div class="field mt-2"><label for="r-notes">${t("res_notes")}</label><input id="r-notes" maxlength="300"></div><button class="btn btn-primary btn-block mt-3" id="r-go">${t("res_book")}</button></div>`;
    $("#r-go").addEventListener("click", async (ev) => {
      const name = $("#r-name").value.trim(), phone = $("#r-phone").value.trim();
      if (!name || phone.replace(/\D/g, "").length < 7) return toastError(t("contact_required"));
      const branchId = $("#r-branch")?.value || st.info.branches[0]?.id, at = new Date(`${$("#r-date").value}T${$("#r-time").value}:00`).toISOString();
      ev.currentTarget.disabled = true;
      try { const res = await P.createPublicReservation({ slug, branchId, name, phone, guests: $("#r-guests").value, at, notes: $("#r-notes").value }); save("res", { id: res.id, token: res.access_token }); toastSuccess(t("res_sent")); drawReserve(); }
      catch (e) { ev.currentTarget.disabled = false; toastError(serverErrorMessage(e)); }
    });
  }

  shell(); await draw(); cartBtn();
}
