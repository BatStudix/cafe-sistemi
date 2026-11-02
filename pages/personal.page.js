import { fetchUpsellStaff } from "../src/services/upsell.js";
import { signIn, getSession, getCurrentStaff, signOut } from "../src/services/auth.js";
import { friendlyAuthError } from "../src/utils/authErrors.js";
import { supabase } from "../src/supabase/client.js";
import { fetchBranchTables, fetchVisibleSalons, fetchSalons, openTableSession, getOpenSessionForTable, closeTableSession } from "../src/services/tables.js";
import { fetchBillableOrdersForTable, submitOrder, updateOrderStatus, cancelOrder, fetchTaxRate, fetchPendingCoursesForOrders, fireOrderCourse, setKitchenTicketStatus } from "../src/services/orders.js";
import { searchCustomersByPhone, findOrCreateCustomer, attachCustomerToOrder, getCustomerLoyalty, redeemLoyaltyPoints, cancelLoyaltyRedemption } from "../src/services/customers.js";
import { setManualDiscount, applyCoupon, listApplicableDiscounts, applyDiscountRule, removeDiscount } from "../src/services/discounts.js";
import { serverErrorMessage } from "../src/utils/serverErrors.js";
import { createDeliveryPanel } from "../src/features/delivery/deliveryPanel.js";
import { createNotificationCenter } from "../src/features/notifications/notificationCenter.js";
import { createConnectionMonitor, mountConnectionBadge, isNetworkError } from "../src/features/connection/connectionMonitor.js";
import { createOfflineQueue } from "../src/services/offlineQueue.js";
import { buildReceipt, buildKitchenTicket } from "../src/features/printing/receiptModel.js";
import { printDocument, fetchPrinters, fetchTemplate } from "../src/features/printing/printService.js";
import { fetchPublicMenu } from "../src/services/menu.js";
import { fetchStatsForRange } from "../src/services/analytics.js";
import { logAuditEvent } from "../src/services/analytics.js";
import { fetchPendingRequests, resolveRequest } from "../src/services/requests.js";
import { touchLastSeen } from "../src/services/staff.js";
import { subscribeTables, subscribeCustomerRequests, subscribeOrders, subscribeToTable } from "../src/services/realtime.js";
import { toast, toastError, toastSuccess } from "../src/utils/toast.js";
import { formatCurrency, formatTime, timeAgoMinutes, escapeHtml } from "../src/utils/format.js";
import { humanizeCode } from "../src/utils/humanize.js";
import { i18n, cycleLocale } from "../src/i18n/i18n.js";
import { initA11y } from "../src/utils/a11y.js";
import { initThemeToggle, toggleTheme } from "../src/utils/theme.js";
import { initMobileNav } from "../src/utils/mobileNav.js";
import { usernameToAuthEmailCandidates, resolveRestaurantSlug } from "../src/utils/staffAuth.js";
import { isPushSupported, isPushEnabled, isIosNonStandalone, enablePushNotifications, disablePushNotifications } from "../src/services/pushSubscriptions.js";
import { isPageAllowed } from "../src/utils/pageAccess.js";
import { confirmDialog, promptDialog } from "../src/utils/dialogs.js";

resolveRestaurantSlug(); // ?r=<slug> varsa bu cihaza kalıcı olarak kaydeder

// Kullanıcı adıyla giriş: önce bu restorana özel e-postayı, o başarısız
// olursa eski (restoran öncesi) genel formatı dener — bkz. staffAuth.js.
async function signInWithIdentifier(identifier, password) {
  if (identifier.includes("@")) return signIn(identifier, password);
  const candidates = usernameToAuthEmailCandidates(identifier, resolveRestaurantSlug());
  let lastErr;
  for (const email of candidates) {
    try { return await signIn(email, password); } catch (err) { lastErr = err; }
  }
  throw lastErr;
}

initThemeToggle({ floating: false });
initMobileNav();
await i18n.init();
initA11y();
document.getElementById("a-theme-toggle-btn").addEventListener("click", toggleTheme);
document.getElementById("a-lang-toggle-btn").addEventListener("click", cycleLocale);

let staff = null, conn = null, connBadge = null, orderQueue = null;
const VIEWS = ["garson", "mutfak", "kasa", "yonetici", "teslimat"];
const ALL_VIEWS = [...VIEWS, "ayarlar"]; // "ayarlar" yetki kısıtlamasına tabi değil, herkese açık
const VIEW_PAGE_KEY = { garson: "GARSON", mutfak: "MUTFAK", kasa: "KASA", yonetici: "YONETICI", teslimat: "TESLIMAT" };
let allowedViews = [];
let activeView = null;

function switchView(view) {
  if (view !== "ayarlar" && !allowedViews.includes(view)) return;
  activeView = view;
  ALL_VIEWS.forEach((v) => {
    document.getElementById(`view-${v}`).classList.toggle("hidden", v !== view);
    document.getElementById(`nav-${v}`)?.classList.toggle("active", v === view);
  });
  if (history.replaceState) history.replaceState(null, "", `#${view}`);
}

document.querySelectorAll(".sidebar [data-view]").forEach((el) => el.addEventListener("click", () => switchView(el.dataset.view)));

/* ============================================================
   GARSON (Masalar)
   ============================================================ */
let g_tables = [], g_visibleSalons = [], g_menuCache = null, g_activeSalonTabId, g_openTableId = null, g_cartHasItems = false;
const closeTableModal = () => { g_openTableId = null; g_cartHasItems = false; document.getElementById("table-modal-overlay").classList.add("hidden"); };
const STATUS_LABELS = { AVAILABLE: "tables.available", OCCUPIED: "tables.occupied", WAITING_FOR_WAITER: "tables.waiting_for_waiter", WAITING_FOR_PAYMENT: "tables.waiting_for_payment", CLEANING: "tables.cleaning" };

async function g_loadTables() {
  const [allTables, salons] = await Promise.all([
    fetchBranchTables(staff.branch_id),
    fetchVisibleSalons(staff.branch_id, staff.id),
  ]);
  g_visibleSalons = salons;
  const visibleSalonIds = new Set(salons.map((s) => s.id));
  g_tables = allTables.filter((t) => !t.salon_id || visibleSalonIds.has(t.salon_id));
  g_renderTables();
}

function g_renderTables() {
  const unassigned = g_tables.filter((t) => !t.salon_id);
  const tabs = g_visibleSalons.map((s) => ({ id: s.id, name: s.name, count: g_tables.filter((t) => t.salon_id === s.id).length }));
  if (unassigned.length) tabs.push({ id: null, name: i18n.t("pages.tables.unassigned"), count: unassigned.length });

  if (g_activeSalonTabId === undefined || !tabs.some((t) => t.id === g_activeSalonTabId)) {
    g_activeSalonTabId = tabs.length ? tabs[0].id : undefined;
  }

  if (!tabs.length) {
    document.getElementById("g-salon-tabs").innerHTML = "";
    document.getElementById("g-table-grid").innerHTML = `<div class="empty-state"><div class="icon">🍽️</div><div>${i18n.t("pages.tables.no_salons_yet")}</div></div>`;
    return;
  }

  document.getElementById("g-salon-tabs").innerHTML = tabs.map((t) => `
    <button class="salon-tab ${t.id === g_activeSalonTabId ? "active" : ""}" data-g-salon-tab="${t.id ?? ""}">
      ${escapeHtml(t.name)} <span class="salon-tab-count">${t.count}</span>
    </button>`).join("");
  document.querySelectorAll("[data-g-salon-tab]").forEach((btn) => btn.addEventListener("click", () => {
    g_activeSalonTabId = btn.dataset.gSalonTab || null;
    g_renderTables();
  }));

  const activeTables = g_activeSalonTabId === null ? unassigned : g_tables.filter((t) => t.salon_id === g_activeSalonTabId);
  document.getElementById("g-table-grid").innerHTML = activeTables.map((t) => `
    <div class="table-tile ${t.status}" data-table-id="${t.id}">
      <div class="t-label">${escapeHtml(t.label)}</div>
      <div class="t-cap">${t.capacity} ${i18n.t("pages.tables.capacity_suffix")} · ${t.area || ""}</div>
      <div class="badge badge-neutral mt-2">${i18n.t(STATUS_LABELS[t.status])}</div>
    </div>`).join("") || `<div class="text-muted text-sm">${i18n.t("pages.tables.no_tables_in_salon")}</div>`;
  document.querySelectorAll("#g-table-grid .table-tile").forEach((tile) => tile.addEventListener("click", () => g_openTableModal(tile.dataset.tableId)));
}

// Aynı ürün farklı zamanlarda ayrı ayrı sipariş edilmiş olsa bile (ör. yarım saat arayla iki kere çay),
// ekranda tek satırda toplanır ("3x cay") — sipariş numaraları ("#21 #22 #23") garson/kasiyer için anlamsız,
// müşteriye ne kadar ürün verildiği önemli. keyExtra ile (ör. duruma göre) ayrı gruplanabilir.
function mergeDisplayItems(items, keyExtra = () => "") {
  const groups = new Map();
  for (const it of items) {
    const mods = (it.order_item_modifiers || []).map((m) => m.label).sort().join("+");
    const key = `${it.menu_items?.name || it.item_name}||${it.unit_price}||${mods}||${keyExtra(it)}`;
    if (!groups.has(key)) groups.set(key, { ...it, quantity: 0 });
    groups.get(key).quantity += it.quantity;
  }
  return [...groups.values()];
}

async function g_openTableModal(tableId) {
  const table = g_tables.find((t) => t.id === tableId);
  g_openTableId = tableId;
  document.getElementById("modal-table-title").textContent = table.label;
  if (!document.getElementById("table-modal-overlay").classList.contains("hidden")) {
    // Zaten açık ekranın canlı (realtime) yenilenmesi: yükleniyor yazısıyla titretmez, sadece içeriği günceller.
  } else {
    document.getElementById("modal-body").innerHTML = `<div class="empty-state">${i18n.t("common.loading")}</div>`;
  }
  document.getElementById("table-modal-overlay").classList.remove("hidden");

  // Üç bağımsız istek AYNI ANDA (öncesi: menü sırayla, sonra siparişler bekleniyordu — masa açılışı yavaştı).
  // Menü ilk açılıştan sonra 60 sn önbelleklenir (bkz. fetchPublicMenu → cached()); ilk açılış hariç ağ isteği yapmaz.
  // "Önceki siparişler" hesaba dahil (billable) tüm siparişleri gösterir: SERVED de dahil, ödenene kadar
  // listeden kaybolmamalı — yoksa garson/kasiyer o siparişin varlığını unutabilir.
  const [orders, session] = await Promise.all([fetchBillableOrdersForTable(tableId), getOpenSessionForTable(tableId), g_menuCache ? null : fetchPublicMenu(staff.restaurant_id).then((m) => { g_menuCache = m; })]);

  // Kursları TEK sorguda al (öncesi: sipariş başına 2 istek — 5 siparişli bir masada 10 ekstra ağ gidiş-dönüşü).
  const pendingMap = orders.length ? await fetchPendingCoursesForOrders(orders.map((o) => o.id)).catch(() => ({})) : {};

  // Ürünler sipariş numarasına göre değil, ürün+durum bazında BİRLEŞTİRİLİR: yarım saat arayla iki kere
  // çay isteyen masa "#21 #22 #23" diye ayrı kartlar yerine tek satırda "3x cay" görür.
  const mergedRows = mergeDisplayItems(orders.flatMap((o) => o.order_items.map((it) => ({ ...it, _status: o.status }))), (it) => it._status);
  const rowsHtml = mergedRows.map((it) => `
    <div class="flex justify-between mt-1">
      <span>${it.quantity}x ${escapeHtml(it.menu_items?.name || it.item_name)}</span>
      <span class="badge badge-info">${i18n.t("orders." + it._status.toLowerCase())}</span>
    </div>`).join("");

  // Servise hazır olan siparişleri TEK düğmeyle hepsini birden servis edildi işaretler; ayrı ayrı sipariş
  // kartı/numarası göstermeden, hangi ürünlerin mutfağa gönderilmeyi beklediğini de kurs bazında tek düğmede toplar.
  const readyOrderIds = [...new Set(orders.filter((o) => o.status === "READY").map((o) => o.id))];
  const courseToOrders = {};
  orders.forEach((o) => (pendingMap[o.id] || []).forEach((c) => (courseToOrders[c] ||= new Set()).add(o.id)));
  const actionsHtml = `
    ${readyOrderIds.length ? `<button class="btn btn-sm btn-secondary mark-served-all" data-orders="${readyOrderIds.join(",")}">${i18n.t("pages.waiter.mark_served")}</button>` : ""}
    ${Object.entries(courseToOrders).map(([c, ids]) => `<button class="btn btn-sm btn-primary fire-course-all" data-orders="${[...ids].join(",")}" data-course="${c}">🔥 ${i18n.t("flow.fire_course")}: ${escapeHtml(i18n.t("flow.course_" + c))}</button>`).join("")}
  `;
  const ordersHtml = orders.length ? `
    <div class="card mt-2">
      ${rowsHtml}
      ${readyOrderIds.length || Object.keys(courseToOrders).length ? `<div class="flex gap-2 mt-2">${actionsHtml}</div>` : ""}
    </div>` : `<div class="empty-state"><div class="icon">🍽️</div><div>${i18n.t("pages.waiter.no_active_orders")}</div></div>`;

  document.getElementById("modal-body").innerHTML = `
    <div class="flex gap-2 mb-2">
      ${!session ? `<button class="btn btn-ghost btn-sm" id="open-session-btn" title="${i18n.t("pages.waiter.open_table_hint")}">👥 ${i18n.t("pages.waiter.open_table")}</button>` : `<button class="btn btn-secondary btn-sm" id="close-session-btn">${i18n.t("pages.waiter.close_table")}</button>`}
    </div>
    <div id="new-order-form" class="mt-1"></div>
    <div class="card-title mt-4">${i18n.t("pages.waiter.previous_orders_title")}</div>
    <div id="orders-container" class="mt-1">${ordersHtml}</div>
  `;
  // Masaya dokununca ÜSTTE doğrudan ürün seçim ekranı açılır (garson "Masayı Aç"a basmak ZORUNDA değil —
  // sipariş gönderilince masa otomatik açılır, bkz. g_renderNewOrderForm). Az önce eklenenler hemen altında,
  // daha önce kaydedilmiş/mutfağa gönderilmiş siparişler ise en altta "Önceki siparişler" başlığı altındadır.
  g_renderNewOrderForm(tableId, session);

  document.getElementById("open-session-btn")?.addEventListener("click", async () => {
    const t = g_tables.find((x) => x.id === tableId);
    await openTableSession(tableId, staff.id);
    logAuditEvent({ restaurantId: staff.restaurant_id, userId: staff.user_id, action: "TABLE_OPENED", entity: "tables", entityId: tableId, metadata: { label: t?.label } });
    toastSuccess(i18n.t("pages.waiter.table_opened"));
    await g_loadTables();
    g_openTableModal(tableId);
  });
  document.getElementById("close-session-btn")?.addEventListener("click", async () => {
    const t = g_tables.find((x) => x.id === tableId);
    const unpaid = await fetchBillableOrdersForTable(tableId).catch(() => []);   // ödenmemiş sipariş varken masa kazayla kapatılıp hesap kaybolmasın
    if (unpaid.length) return toastError(i18n.t("pages.waiter.close_blocked_unpaid"));
    await closeTableSession(session.id, tableId);
    logAuditEvent({ restaurantId: staff.restaurant_id, userId: staff.user_id, action: "TABLE_CLOSED", entity: "tables", entityId: tableId, metadata: { label: t?.label } });
    toastSuccess(i18n.t("pages.waiter.table_closed"));
    closeTableModal();
    await g_loadTables();
  });
  // Tek düğme birden fazla siparişi birden servis edildi işaretler (ürünler ekranda sipariş numarasına göre
  // değil, ürün bazında birleştirildiği için — bkz. mergedRows).
  document.querySelectorAll(".mark-served-all").forEach((btn) => btn.addEventListener("click", async () => {
    const orderIds = btn.dataset.orders.split(",").filter(Boolean);
    btn.disabled = true;
    for (const orderId of orderIds) {
      try {
        await updateOrderStatus(orderId, "SERVED", staff.id);
        logAuditEvent({ restaurantId: staff.restaurant_id, userId: staff.user_id, action: "ORDER_SERVED", entity: "orders", entityId: orderId, metadata: {} });
      } catch (err) {
        toastError(serverErrorMessage(err));
      }
    }
    toastSuccess(i18n.t("pages.waiter.served_marked"));
    g_openTableModal(tableId);
  }));
  document.querySelectorAll(".fire-course-all").forEach((btn) => btn.addEventListener("click", async () => {
    const orderIds = btn.dataset.orders.split(",").filter(Boolean);
    const course = Number(btn.dataset.course);
    btn.disabled = true;
    let total = 0;
    for (const orderId of orderIds) {
      try {
        total += await fireOrderCourse(orderId, staff.branch_id, course);
        logAuditEvent({ restaurantId: staff.restaurant_id, userId: staff.user_id, action: "COURSE_FIRED", entity: "orders", entityId: orderId, metadata: { course } });
      } catch (err) {
        toastError(serverErrorMessage(err));
      }
    }
    toastSuccess(total > 0 ? i18n.t("flow.course_fired") : i18n.t("flow.nothing_to_fire"));
    g_openTableModal(tableId);
  }));
}

function g_renderNewOrderForm(tableId, session) {
  const form = document.getElementById("new-order-form");
  form.classList.remove("hidden");
  const cart = [];
  g_cartHasItems = false;
  const items = g_menuCache.items;
  const cats = g_menuCache.categories;
  const state = { cat: "", q: "" };
  form.innerHTML = `
    <div class="wp">
      <input type="search" id="wp-search" class="wp-search" placeholder="${i18n.t("pages.waiter.search_ph")}" aria-label="${i18n.t("pages.waiter.search_ph")}">
      <div class="wp-cats" id="wp-cats" role="tablist"></div>
      <div class="wp-grid" id="wp-grid"></div>
      <div id="wp-pick"></div>
      <div class="wp-cart" id="wp-cart-wrap"><div id="quick-cart"></div><div id="quick-upsell" class="mt-2"></div></div>
    </div>
    <button class="btn btn-primary btn-block mt-3 wp-save" id="quick-submit-btn">${i18n.t("common.save")}</button>
  `;
  const $cats = document.getElementById("wp-cats"), $grid = document.getElementById("wp-grid"), $pick = document.getElementById("wp-pick");

  function renderCats() {
    $cats.innerHTML = [{ id: "", name: i18n.t("fin.all") }, ...cats].map((c) => `<button type="button" class="wp-chip" data-cat="${c.id}" aria-pressed="${state.cat === c.id}">${escapeHtml(c.name)}</button>`).join("");
    $cats.querySelectorAll("[data-cat]").forEach((b) => b.addEventListener("click", () => { state.cat = b.dataset.cat; renderCats(); renderGrid(); }));
  }
  function renderGrid() {
    const q = state.q.trim().toLowerCase();
    const list = items.filter((i) => (!state.cat || i.category_id === state.cat) && (!q || i.name.toLowerCase().includes(q)));
    $grid.innerHTML = list.length ? list.map((i) => `<button type="button" class="wp-card" data-item="${i.id}">
        <span class="wp-name">${escapeHtml(i.name)}</span>
        <span class="wp-price">${i.discounted_price != null && i.discounted_price < i.price ? formatCurrency(i.discounted_price) : formatCurrency(i.price)}</span>
      </button>`).join("") : `<div class="empty-state" style="grid-column:1/-1"><div>${i18n.t("pages.waiter.no_products_found")}</div></div>`;
    $grid.querySelectorAll("[data-item]").forEach((b) => b.addEventListener("click", () => tapItem(b.dataset.item)));
  }
  renderCats(); renderGrid();
  document.getElementById("wp-search").addEventListener("input", (e) => { state.q = e.target.value; renderGrid(); });

  function addToCart(item, modifiers) {
    const modKey = modifiers.map((m) => m.optionValueId).sort().join(",");
    const existing = cart.find((c) => c.menuItemId === item.id && (c.modifiers || []).map((m) => m.optionValueId).sort().join(",") === modKey);
    if (existing) existing.quantity += 1;
    else cart.push({ menuItemId: item.id, name: item.name, unitPrice: item.price, quantity: 1, modifiers });
    renderQuickCart();
  }
  // Seçenek grubu (boya, ekstra…) olmayan bir ürüne dokununca DOĞRUDAN sepete eklenir; grubu olanlarda kısa bir seçim paneli açılır.
  function tapItem(itemId) {
    const item = items.find((i) => i.id === itemId);
    const groups = (item?.menu_item_options || []).filter((g) => (g.menu_item_option_values || []).some((v) => v.is_available !== false));
    if (!groups.length) return addToCart(item, []);
    $pick.innerHTML = `<div class="wp-picksheet"><div class="flex justify-between items-center"><b>${escapeHtml(item.name)}</b><button type="button" class="btn btn-ghost btn-sm" id="wp-pick-close" aria-label="${i18n.t("common.close")}">✕</button></div>
      ${groups.map((g) => `<div class="mt-2"><div class="text-sm" style="font-weight:600">${escapeHtml(g.name)} ${g.is_required ? `<span class="text-faint">(${i18n.t("pages.menu.required")})</span>` : ""}</div>
        ${(g.menu_item_option_values || []).filter((v) => v.is_available !== false).map((v) => `<label class="flex items-center gap-2 mt-1" style="cursor:pointer">
          <input type="${g.max_selections > 1 ? "checkbox" : "radio"}" name="wp-group-${g.id}" data-group="${g.id}" data-value="${v.id}" data-label="${escapeHtml(v.label)}">
          <span class="text-sm">${escapeHtml(v.label)}${v.price_delta ? ` (+${formatCurrency(v.price_delta)})` : ""}</span></label>`).join("")}</div>`).join("")}
      <button type="button" class="btn btn-primary btn-block mt-3" id="wp-pick-add">${i18n.t("pages.waiter.add")}</button></div>`;
    document.getElementById("wp-pick-close").addEventListener("click", () => { $pick.innerHTML = ""; });
    document.getElementById("wp-pick-add").addEventListener("click", () => {
      const modifiers = [];
      for (const g of groups) {
        const checked = Array.from($pick.querySelectorAll(`[data-group="${g.id}"]:checked`));
        if (checked.length < Math.max(g.min_selections || 0, g.is_required ? 1 : 0)) return toastError(`${escapeHtml(g.name)}: ${i18n.t("pages.menu.min_max_label")} ${g.min_selections}-${g.max_selections}`);
        if (checked.length > g.max_selections) return toastError(`${escapeHtml(g.name)}: ${i18n.t("flow.choose_up_to").replace("{n}", g.max_selections)}`);
        checked.forEach((el) => modifiers.push({ optionValueId: el.dataset.value, label: el.dataset.label, priceDelta: (g.menu_item_option_values.find((v) => v.id === el.dataset.value)?.price_delta) || 0 }));
      }
      addToCart(item, modifiers);
      $pick.innerHTML = "";
    });
  }

  function renderQuickCart() {
    document.getElementById("quick-cart").innerHTML = cart.map((c, idx) => `<div class="flex justify-between mt-1"><span>${c.quantity}x ${escapeHtml(c.name)}${c.modifiers?.length ? ` <span class="text-faint text-sm">(${c.modifiers.map((m) => escapeHtml(m.label)).join(", ")})</span>` : ""}</span><button class="btn btn-ghost btn-sm" data-idx="${idx}" aria-label="${i18n.t('common.delete')}">✕</button></div>`).join("");
    document.querySelectorAll("#quick-cart [data-idx]").forEach((b) => b.addEventListener("click", () => { cart.splice(Number(b.dataset.idx), 1); renderQuickCart(); }));
    g_cartHasItems = cart.length > 0;   // canlı (realtime) yenileme sırasında elindeki seçim silinmesin diye kontrol edilir
    loadQuickUpsell();
  }
  // Ek satış önerisi (gerçek siparişlerde birlikte sık alınanlar; AI değil). Öneriye dokununca doğrudan sepete eklenir.
  let upsellSeq = 0;
  async function loadQuickUpsell() {
    const box = document.getElementById("quick-upsell"); if (!box) return;
    const seq = ++upsellSeq;
    const list = await fetchUpsellStaff(staff.branch_id, [...new Set(cart.map((c) => c.menuItemId))], 3);
    if (seq !== upsellSeq || !document.body.contains(box)) return;
    const shown = list.filter((x) => g_menuCache.items.some((i) => i.id === x.id));
    box.innerHTML = shown.length ? `<div class="text-sm text-muted">${escapeHtml(i18n.t("upsell.title"))}</div><div class="flex gap-2 mt-1" style="flex-wrap:wrap">${shown.map((x) => `<button type="button" class="btn btn-ghost btn-sm" data-upsell="${x.id}">+ ${escapeHtml(x.name)} · ${formatCurrency(x.price)}</button>`).join("")}</div>` : "";
    box.querySelectorAll("[data-upsell]").forEach((b) => b.addEventListener("click", () => tapItem(b.dataset.upsell)));
  }
  // Aynı formdan gelen tekrar gönderimler (çift tıklama / ağ tekrarı) aynı siparişi döndürür.
  const clientRequestId = crypto.randomUUID();
  document.getElementById("quick-submit-btn").addEventListener("click", async (ev) => {
    if (!cart.length) return toastError(i18n.t("pages.waiter.add_product_first"));
    const btn = ev.currentTarget;
    btn.disabled = true;
    try {
      if (!session) {                                   // "Masayı Aç"a basılmamışsa: sipariş göndermek masayı da açar (yedek düğme her zaman kullanılabilir kalır)
        await openTableSession(tableId, staff.id);
        logAuditEvent({ restaurantId: staff.restaurant_id, userId: staff.user_id, action: "TABLE_OPENED", entity: "tables", entityId: tableId, metadata: { label: g_tables.find((x) => x.id === tableId)?.label } });
      }
      const order = await submitOrder({ branchId: staff.branch_id, tableId, source: "WAITER", cartItems: cart, clientRequestId });
      logAuditEvent({ restaurantId: staff.restaurant_id, userId: staff.user_id, action: "ORDER_CREATED", entity: "orders", entityId: order.id, metadata: { itemCount: cart.length } });
      // Sepetteki HİÇBİR ürün mutfak gerektirmiyorsa (çay/su gibi) sipariş zaten anında "servis edildi"dir —
      // yanıltıcı olmasın diye "mutfağa gönderildi" değil, doğru mesaj gösterilir.
      const noneNeedKitchen = cart.every((c) => items.find((i) => i.id === c.menuItemId)?.requires_kitchen === false);
      toastSuccess(i18n.t(noneNeedKitchen ? "pages.waiter.order_served_directly" : "pages.waiter.order_sent"));
      closeTableModal();
      await g_loadTables();
    } catch (err) {
      // Ağ yok: sipariş KAYBOLMAZ — aynı clientRequestId ile kalıcı kuyruğa alınır, bağlantı gelince gönderilir (çift sipariş olmaz).
      if (isNetworkError(err)) {
        orderQueue.enqueue("order", { branchId: staff.branch_id, tableId, source: "WAITER", cartItems: cart, clientRequestId });
        connBadge.paint(); conn.check();
        toastSuccess(i18n.t("conn.order_queued"));
        closeTableModal();
        return;
      }
      btn.disabled = false;
      toastError(serverErrorMessage(err));
    }
  });
}

document.getElementById("close-modal-btn").addEventListener("click", () => closeTableModal());
document.getElementById("g-refresh-btn").addEventListener("click", g_loadTables);

const REQUEST_TYPE_ICON = { CALL_WAITER: "🔔", REQUEST_BILL: "🧾", CUSTOMER_SERVICE: "💬" };
function requestTypeKey(type) {
  return type === "CALL_WAITER" ? "notif_call_waiter" : type === "REQUEST_BILL" ? "notif_request_bill" : "notif_customer_service";
}
function requestNotificationMessage(row) {
  const t = g_tables.find((x) => x.id === row.table_id);
  const label = `${i18n.t("pages.waiter.table_prefix")} ${t?.label || "?"}`;
  return `${label} ${i18n.t(`pages.waiter.${requestTypeKey(row.type)}`)}`;
}

async function g_loadRequests() {
  const requests = await fetchPendingRequests(staff.branch_id);
  const badge = document.getElementById("req-count-badge");
  if (requests.length) { badge.textContent = requests.length; badge.classList.remove("hidden"); }
  else badge.classList.add("hidden");

  document.getElementById("requests-list").innerHTML = requests.length ? requests.map((r) => `
    <div class="request-item">
      <div><b>${escapeHtml(r.tables?.label || "")}</b> — ${REQUEST_TYPE_ICON[r.type] || ""} ${i18n.t(`pages.waiter.${requestTypeKey(r.type)}`)}
        <span class="text-faint text-sm">(${timeAgoMinutes(r.created_at)} ${i18n.t("pages.kitchen.minutes_ago")})</span></div>
      <button class="btn btn-primary btn-sm resolve-req" data-req="${r.id}">${i18n.t("pages.waiter.done")}</button>
    </div>`).join("") : `<div class="empty-state"><div class="icon">✓</div><div>${i18n.t("pages.waiter.no_pending_requests")}</div></div>`;

  document.querySelectorAll(".resolve-req").forEach((btn) => btn.addEventListener("click", async () => {
    await resolveRequest(btn.dataset.req, staff.id);
    logAuditEvent({ restaurantId: staff.restaurant_id, userId: staff.user_id, action: "CUSTOMER_REQUEST_RESOLVED", entity: "customer_requests", entityId: btn.dataset.req, metadata: {} });
    g_loadRequests();
  }));
}

document.getElementById("requests-bell-btn").addEventListener("click", (e) => {
  e.stopPropagation();
  document.getElementById("requests-popup").classList.toggle("hidden");
});
document.addEventListener("click", (e) => {
  const popup = document.getElementById("requests-popup");
  if (!popup.classList.contains("hidden") && !popup.contains(e.target) && e.target.id !== "requests-bell-btn") {
    popup.classList.add("hidden");
  }
});

async function refreshPushToggleLabel() {
  const label = document.getElementById("a-push-toggle-label");
  if (!isPushSupported()) { label.textContent = i18n.t("pages.waiter.push_unsupported"); return; }
  label.textContent = (await isPushEnabled()) ? i18n.t("pages.waiter.push_enabled") : i18n.t("pages.waiter.enable_push");
}
document.getElementById("a-push-toggle-btn").addEventListener("click", async () => {
  if (!isPushSupported()) { toastError(i18n.t("pages.waiter.push_unsupported")); return; }
  if (isIosNonStandalone()) { toastError(i18n.t("pages.waiter.push_ios_hint")); return; }
  try {
    if (await isPushEnabled()) {
      await disablePushNotifications(staff.id);
      toastSuccess(i18n.t("pages.waiter.push_disabled"));
    } else {
      await enablePushNotifications(staff);
      toastSuccess(i18n.t("pages.waiter.push_enabled_success"));
    }
  } catch (err) {
    toastError(err.message);
  }
  refreshPushToggleLabel();
});

async function initGarson() {
  await g_loadTables();
  await g_loadRequests();
  await refreshPushToggleLabel();
  subscribeTables(staff.branch_id, g_loadTables);
  subscribeCustomerRequests(staff.branch_id, (payload) => {
    if (payload.eventType === "INSERT") toast(`🔔 ${requestNotificationMessage(payload.new)}`, "info");
    g_loadRequests();
  });
  subscribeOrders(staff.branch_id, (payload) => {
    if (payload.eventType === "UPDATE" && payload.new.status === "READY") toast(`#${payload.new.order_number} ${i18n.t("pages.waiter.order_ready")}`, "success");
    // Açık masa ekranı kendi masasıyla ilgili bir değişiklik görürse anında tazelenir (kapat/aç ya da F5 gerekmez).
    // Garson o an yeni sipariş sepeti dolduruyorsa dokunulmaz (elindeki seçim silinmesin).
    const tid = payload.new?.table_id ?? payload.old?.table_id;
    if (g_openTableId && tid === g_openTableId && !g_cartHasItems) g_openTableModal(g_openTableId);
  });
}

/* ============================================================
   MUTFAK
   ============================================================ */
let m_audioCtx;
function m_playBeep() {
  if (!document.getElementById("m-sound-toggle").checked) return;
  try {
    m_audioCtx = m_audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const osc = m_audioCtx.createOscillator();
    const gain = m_audioCtx.createGain();
    osc.connect(gain); gain.connect(m_audioCtx.destination);
    osc.frequency.value = 880; gain.gain.value = 0.15;
    osc.start(); osc.stop(m_audioCtx.currentTime + 0.18);
  } catch {}
}

async function m_fetchKitchenOrders() {
  const { data, error } = await supabase
    .from("kitchen_orders")
    .select("*, kitchen_stations(name), orders(order_number, table_id, notes, order_type, tables(label)), kitchen_order_items(*, order_items(quantity, notes, menu_items(name), order_item_modifiers(label)))")
    .eq("branch_id", staff.branch_id)
    .not("status", "in", "(COMPLETED,CANCELLED)")
    .order("created_at", { ascending: true });
  if (error) throw error;
  // İstasyona atanmış mutfak personeli sadece kendi istasyonunun (ve genel) fişlerini görür.
  return staff.role === "KITCHEN" && staff.station_id ? data.filter((ko) => !ko.station_id || ko.station_id === staff.station_id) : data;
}

function m_cardHtml(ko) {
  const mins = timeAgoMinutes(ko.created_at);
  const delayed = mins > 15;
  const itemsHtml = ko.kitchen_order_items.map((koi) => {
    const oi = koi.order_items;
    const modsHtml = oi.order_item_modifiers?.length
      ? `<div style="font-size:12px;padding-inline-start:12px;font-weight:600">＋ ${oi.order_item_modifiers.map((m) => escapeHtml(m.label)).join(", ")}</div>` : "";
    return `<div>${oi.quantity}x ${escapeHtml(oi.menu_items?.name || oi.item_name)}</div>${modsHtml}${oi.notes ? `<div class="kds-note">📝 ${escapeHtml(oi.notes)}</div>` : ""}`;
  }).join("");
  const notesHtml = ko.orders?.notes ? `<div class="kds-note">📝 ${escapeHtml(ko.orders.notes)}</div>` : "";

  let actionHtml = "";
  if (ko.status === "NEW") actionHtml = `<button class="btn btn-primary btn-sm w-full" data-m-action="start" data-id="${ko.id}">${i18n.t("pages.kitchen.start")}</button>`;
  else if (ko.status === "PREPARING") actionHtml = `<button class="btn btn-primary btn-sm w-full" data-m-action="ready" data-id="${ko.id}">${i18n.t("pages.kitchen.ready")}</button>`;
  else if (ko.status === "READY") actionHtml = `<button class="btn btn-secondary btn-sm w-full" data-m-action="complete" data-id="${ko.id}">${i18n.t("pages.kitchen.complete")}</button>`;

  return `<div class="kds-card ${delayed ? "delayed" : ""}" data-order-id="${ko.order_id}">
    <div class="kds-card-head">
      <span class="kds-order-num">#${ko.orders?.order_number}</span>
      <span class="kds-table">${escapeHtml(ko.orders?.tables?.label || (ko.orders?.order_type && ko.orders.order_type !== "DINE_IN" ? ko.orders.order_type : ""))}</span>
    </div>
    <div class="flex gap-2 mb-1">
      ${ko.course ? `<span class="badge badge-info">${escapeHtml(i18n.t("flow.course_" + ko.course))}</span>` : ""}
      ${ko.kitchen_stations?.name ? `<span class="badge badge-neutral">${escapeHtml(ko.kitchen_stations.name)}</span>` : ""}
    </div>
    <div class="kds-items">${itemsHtml}</div>
    ${notesHtml}
    <div class="kds-timer ${delayed ? "warn" : ""}">${mins} ${i18n.t("pages.kitchen.minutes_ago")}</div>
    <div class="kds-actions">${actionHtml}<button class="btn btn-ghost btn-sm" data-m-print="${ko.id}" aria-label="${i18n.t("set.print_ticket")}" title="${i18n.t("set.print_ticket")}">🖨</button></div>
  </div>`;
}

async function m_render() {
  const orders = await m_fetchKitchenOrders();
  const cols = { NEW: [], PREPARING: [], READY: [], COMPLETED: [] };
  orders.forEach((o) => cols[o.status]?.push(o));

  document.getElementById("m-col-new").innerHTML = cols.NEW.map(m_cardHtml).join("") || m_emptyMsg();
  document.getElementById("m-col-preparing").innerHTML = cols.PREPARING.map(m_cardHtml).join("") || m_emptyMsg();
  document.getElementById("m-col-ready").innerHTML = cols.READY.map(m_cardHtml).join("") || m_emptyMsg();
  document.getElementById("m-col-completed").innerHTML = m_emptyMsg(i18n.t("pages.kitchen.completed_hidden_note"));

  document.getElementById("m-count-new").textContent = cols.NEW.length;
  document.getElementById("m-count-preparing").textContent = cols.PREPARING.length;
  document.getElementById("m-count-ready").textContent = cols.READY.length;
  document.getElementById("m-count-completed").textContent = "—";

  document.querySelectorAll("[data-m-action]").forEach((btn) => btn.addEventListener("click", () => m_handleAction(btn.dataset.mAction, btn.dataset.id)));
  document.querySelectorAll("[data-m-print]").forEach((btn) => btn.addEventListener("click", () => m_printTicket(orders.find((o) => o.id === btn.dataset.mPrint))));
}
function m_emptyMsg(text) { return `<div class="empty-state"><div class="icon">🍽️</div><div>${text || i18n.t("pages.kitchen.no_orders")}</div></div>`; }

// Mutfak fişi yazdır: istasyona uygun yazıcı (yoksa tarayıcı yazdırma); şablon ayarlardan.
async function m_printTicket(ko) {
  try {
    const printers = await fetchPrinters(staff.branch_id).catch(() => []);
    const printer = printers.find((p) => p.station_id && p.station_id === ko.station_id) || printers.find((p) => ["KITCHEN", "BAR"].includes(p.kind)) || { driver: "BROWSER", paper_width: 80 };
    const template = await fetchTemplate(staff.restaurant_id, "KITCHEN_TICKET", printer.paper_width).catch(() => ({}));
    const labels = { general: i18n.t("set.l_general"), course: i18n.t("set.l_course"), table: i18n.t("set.l_table") };
    const model = buildKitchenTicket({ ticket: { station_name: ko.kitchen_stations?.name, course: ko.course, course_name: ko.course ? i18n.t(`flow.course_${ko.course}`) : null, created_at: ko.created_at,
      items: ko.kitchen_order_items.map((k) => ({ quantity: k.order_items.quantity, name: k.order_items.menu_items?.name || k.order_items.item_name, modifiers: (k.order_items.order_item_modifiers || []).map((m) => m.label), notes: k.order_items.notes })) },
      order: { order_number: ko.orders?.order_number, table_label: ko.orders?.tables?.label, notes: ko.orders?.notes, order_type: ko.orders?.order_type }, labels, template });
    const r = await printDocument({ model, printer, branchId: staff.branch_id });
    toastSuccess(r.status === "QUEUED" ? i18n.t("set.queued_no_driver") : i18n.t("set.printed"));
  } catch (e) { toastError(serverErrorMessage(e)); }
}

async function m_handleAction(action, kitchenOrderId) {
  if (conn && conn.state !== "ONLINE") return toastError(i18n.t("srverr.OFFLINE")); // mutfak durumu çevrimdışı kuyruğa alınmaz (çakışma riski)
  // Fiş durumu + sipariş durumu tek RPC'de (sunucuda yetki/geçiş doğrulaması, transaction).
  let result;
  try {
    result = await setKitchenTicketStatus(kitchenOrderId, action);
  } catch (err) {
    toastError(serverErrorMessage(err));
    m_render();
    return;
  }
  // Envanter düşümü sunucuda (tetikleyici): siparişin son fişi tamamlanınca reçeteden, tek sefer (bkz. migration 0040).

  const newStatus = { start: "PREPARING", ready: "READY", complete: "COMPLETED" }[action];
  logAuditEvent({ restaurantId: staff.restaurant_id, userId: staff.user_id, action: `KITCHEN_ORDER_${newStatus}`, entity: "kitchen_orders", entityId: kitchenOrderId, metadata: {} });
  m_render();
}

async function initMutfak() {
  await m_render();
  subscribeToTable("kitchen_orders", `branch_id=eq.${staff.branch_id}`, (payload) => {
    if (payload.eventType === "INSERT") m_playBeep();
    m_render();
  });
  setInterval(m_render, 30000);
}

/* ============================================================
   KASA
   ============================================================ */
let k_tables = [], k_salons = [], k_selectedTableId = null, k_activeSalonTabId, k_taxRate = 0;

async function k_loadTables() {
  const [allTables, allSalons] = await Promise.all([fetchBranchTables(staff.branch_id), fetchSalons(staff.branch_id)]);
  k_tables = allTables;
  k_salons = allSalons;
  k_renderTablesView();
}

function k_renderTablesView() {
  const unassigned = k_tables.filter((t) => !t.salon_id);
  const tabs = k_salons.map((s) => ({ id: s.id, name: s.name, count: k_tables.filter((t) => t.salon_id === s.id).length }));
  if (unassigned.length) tabs.push({ id: null, name: i18n.t("pages.tables.unassigned"), count: unassigned.length });

  if (k_activeSalonTabId === undefined || !tabs.some((t) => t.id === k_activeSalonTabId)) {
    k_activeSalonTabId = tabs.length ? tabs[0].id : undefined;
  }

  if (!tabs.length) {
    document.getElementById("k-salon-tabs").innerHTML = "";
    document.getElementById("k-salons-container").innerHTML = `<div class="empty-state"><div class="icon">🍽️</div><div>${i18n.t("pages.tables.no_salons_yet")}</div></div>`;
    return;
  }

  document.getElementById("k-salon-tabs").innerHTML = tabs.map((t) => `
    <button class="salon-tab ${t.id === k_activeSalonTabId ? "active" : ""}" data-k-salon-tab="${t.id ?? ""}">
      ${escapeHtml(t.name)} <span class="salon-tab-count">${t.count}</span>
    </button>`).join("");
  document.querySelectorAll("[data-k-salon-tab]").forEach((btn) => btn.addEventListener("click", () => {
    k_activeSalonTabId = btn.dataset.kSalonTab || null;
    k_renderTablesView();
  }));

  const activeTables = k_activeSalonTabId === null ? unassigned : k_tables.filter((t) => t.salon_id === k_activeSalonTabId);
  document.getElementById("k-salons-container").innerHTML = `
    <div class="table-grid-cashier">
      ${activeTables.map((t) => `
        <div class="table-tile-cashier ${t.status} ${t.id === k_selectedTableId ? "selected" : ""}" data-k-id="${t.id}">
          <div class="t-label">${escapeHtml(t.label)}</div>
          <div class="t-cap">${t.capacity} ${i18n.t("pages.tables.capacity_suffix")}</div>
          <span class="badge badge-neutral">${i18n.t("tables." + t.status.toLowerCase())}</span>
        </div>`).join("") || `<div class="text-muted text-sm">${i18n.t("pages.tables.no_tables_in_salon")}</div>`}
    </div>`;
  document.querySelectorAll("[data-k-id]").forEach((tile) => tile.addEventListener("click", () => { k_selectedTableId = tile.dataset.kId; k_renderTablesView(); k_renderBill(); }));
}

// Bir "tahsilat" eylemini bir veya birden fazla siparişe ORANTILI olarak
// dağıtır (payments satırları + varsa split_group_id) — tam ödeme, eşit
// bölme ve ürüne göre bölmenin hepsi bu ortak fonksiyonu kullanır. Sadece
// PAID/PARTIALLY_PAID durumunu otomatik yöneten veritabanı tetikleyicisi
// (recompute_order_payment_status, bkz. migration 0033) siparişin durumunu
// değiştirir — burada asla elle status yazılmaz.
// Aynı eylemin ağ hatasıyla tekrarında AYNI idempotency anahtarı kullanılır; sunucu
// (payments unique index) ikinci kaydı reddeder → çift tahsilat olmaz. Başarıda anahtar silinir.
let k_otherMethods = [];
const k_payKeys = new Map();
const k_fullPayGroups = new Map();
async function k_chargeOrders(targetOrders, amount, method, cashPart, cardPart, splitGroupId, paymentMethodId = null) {
  if (conn && conn.state !== "ONLINE") throw new Error("OFFLINE"); // ödeme çevrimdışı GÜVENLİ DEĞİL: kuyruğa alınmaz
  const targetSum = targetOrders.reduce((s, o) => s + Number(o.remaining_balance ?? o.total), 0);
  for (const order of targetOrders) {
    const owed = Number(order.remaining_balance ?? order.total);
    const share = targetSum > 0 ? owed / targetSum : 1 / targetOrders.length;
    const orderCash = cashPart != null ? Math.round(cashPart * share * 100) / 100 : null;
    const orderCard = cardPart != null ? Math.round(cardPart * share * 100) / 100 : null;
    const orderAmount = Math.round(amount * share * 100) / 100;
    const sig = `${order.id}|${orderAmount}|${method}|${splitGroupId || ""}|${order.paid_total ?? 0}`;
    const key = k_payKeys.get(sig) || crypto.randomUUID();
    k_payKeys.set(sig, key);
    const { error } = await supabase.from("payments").insert({
      order_id: order.id, restaurant_id: staff.restaurant_id, branch_id: staff.branch_id,
      amount: orderAmount, method, status: "PAID", idempotency_key: key, payment_method_id: paymentMethodId,
      cash_received: orderCash, card_amount: orderCard, processed_by: staff.id, split_group_id: splitGroupId || null,
    });
    if (error && !/duplicate key|unique constraint/i.test(error.message)) throw error; // duplicate = zaten kaydedilmiş
    k_payKeys.delete(sig);
  }
}

// Masanın tüm siparişleri PAID olunca oturumu kapatır (kısmi ödemede masa
// açık kalır — daha fazla tahsilat gelecek demektir).
async function k_closeSessionIfFullyPaid(tableId) {
  const remaining = await fetchBillableOrdersForTable(tableId);
  const stillOwing = remaining.some((o) => Number(o.remaining_balance ?? o.total) > 0.01);
  if (!stillOwing) {
    const session = await getOpenSessionForTable(tableId);
    if (session) await closeTableSession(session.id, tableId);
  }
}

async function k_renderBill() {
  const card = document.getElementById("k-bill-card");
  if (!k_selectedTableId) { card.innerHTML = `<div class="empty-state"><div class="icon">🧾</div><div>${i18n.t("pages.cashier.select_table_to_pay")}</div></div>`; return; }
  const table = k_tables.find((t) => t.id === k_selectedTableId);
  const orders = await fetchBillableOrdersForTable(k_selectedTableId);
  k_otherMethods = (await supabase.from("payment_methods").select("id, name").eq("restaurant_id", staff.restaurant_id).eq("is_active", true).order("name")).data || [];

  if (!orders.length) {
    const table0 = k_tables.find((t) => t.id === k_selectedTableId);
    const session0 = await getOpenSessionForTable(k_selectedTableId);
    card.innerHTML = `<div class="empty-state"><div class="icon">✓</div><div>${i18n.t("pages.cashier.no_orders_here")}</div>
      ${session0 ? `<button class="btn btn-secondary btn-sm mt-3" id="k-close-only-btn">${i18n.t("pages.cashier.close_table_only")}</button>` : ""}</div>`;
    document.getElementById("k-close-only-btn")?.addEventListener("click", async () => {
      try { await closeTableSession(session0.id, k_selectedTableId); logAuditEvent({ restaurantId: staff.restaurant_id, userId: staff.user_id, action: "TABLE_CLOSED", entity: "tables", entityId: k_selectedTableId, metadata: { label: table0?.label } }); toastSuccess(i18n.t("pages.waiter.table_closed")); await k_loadTables(); await k_renderBill(); }
      catch (e) { toastError(serverErrorMessage(e)); }
    });
    return;
  }

  // Tüm tutarlar SUNUCUDAN gelir (alt toplam, KDV, indirim, ödenen, kalan) — modifikatör bedelleri ve
  // indirimler dahil. İstemci sadece gösterir; ödeme tutarı da sunucudaki kalan bakiyeden alınır.
  const lineGross = (it) => (Number(it.unit_price) + (it.order_item_modifiers || []).reduce((s, m) => s + Number(m.price_delta || 0), 0)) * it.quantity;
  const flatItems = orders.flatMap((o) => o.order_items.map((it) => ({ ...it, orderId: o.id })));
  const sumOf = (arr, fn) => arr.reduce((s, x) => s + Number(fn(x) || 0), 0);
  // Hesapta ürünler sipariş bazında değil, ürün bazında BİRLEŞTİRİLİR (ör. yarım saat arayla iki kere çay
  // ısmarlanmışsa hesapta "3x cay" tek satır görünür, "1x cay" diye üç ayrı satır değil). flatItems (bölüşüm/
  // fiş için) olduğu gibi kalır, sadece görünen liste birleştirilir.
  const mergedBillItems = mergeDisplayItems(flatItems);
  const itemsHtml = mergedBillItems.map((it) => `<div class="bill-row"><span>${it.quantity}x ${escapeHtml(it.menu_items?.name || it.item_name)}${it.order_item_modifiers?.length ? `<span class="text-faint text-sm"> (${it.order_item_modifiers.map((m) => escapeHtml(m.label)).join(", ")})</span>` : ""}</span><span>${formatCurrency(lineGross(it))}</span></div>`).join("");
  const subtotal = sumOf(orders, (o) => o.subtotal), tax = sumOf(orders, (o) => o.tax_total), grossTotal = sumOf(orders, (o) => o.total);
  const alreadyPaid = sumOf(orders, (o) => o.paid_total);
  const allDiscounts = orders.flatMap((o) => (o.discounts || []).map((d) => ({ ...d, orderId: o.id })));
  const manualTotal = sumOf(allDiscounts.filter((d) => d.source === "MANUAL"), (d) => d.amount);
  const discountTotal = sumOf(orders, (o) => o.discount_total);
  const discountLinesHtml = allDiscounts.filter((d) => d.source !== "MANUAL").map((d) => `<div class="bill-row" style="color:var(--success)"><span>🏷 ${escapeHtml(d.name)}</span><span>−${formatCurrency(d.amount)} <button type="button" class="btn btn-ghost btn-sm" data-remove-discount="${d.id}" aria-label="${i18n.t("common.delete")}">✕</button></span></div>`).join("");
  const largestOrder = orders.slice().sort((a, b) => Number(b.remaining_balance ?? b.total) - Number(a.remaining_balance ?? a.total))[0];

  card.innerHTML = `
    <div class="card-title">${escapeHtml(table.label)}</div>
    <div class="mt-2">${itemsHtml}</div>
    <div class="bill-row mt-2"><span>${i18n.t("pages.cashier.subtotal")}</span><span id="k-subtotal-val">${formatCurrency(subtotal)}</span></div>
    <div class="bill-row"><span>${i18n.t("pages.cashier.tax")}</span><span>${formatCurrency(tax)}</span></div>
    ${discountLinesHtml}
    ${manualTotal > 0 ? `<div class="bill-row" style="color:var(--success)"><span>${i18n.t("fin.cash_manual_discount")}</span><span>−${formatCurrency(manualTotal)}</span></div>` : ""}
    <div class="bill-row" style="font-weight:700;font-size:16px"><span>${i18n.t("menu.total")}</span><span id="k-total-val">${formatCurrency(grossTotal - discountTotal)}</span></div>
    ${alreadyPaid > 0 ? `<div class="bill-row" style="color:var(--success)"><span>${i18n.t("pages.cashier.already_paid")}</span><span>${formatCurrency(alreadyPaid)}</span></div>` : ""}
    <div class="bill-row" style="font-weight:700;color:${alreadyPaid > 0 ? "var(--danger)" : "inherit"}"><span>${i18n.t("pages.cashier.remaining_balance")}</span><span id="k-remaining-val">${formatCurrency(currentRemaining())}</span></div>

    <details class="mt-3"><summary class="text-sm" style="cursor:pointer">🏷 ${i18n.t("fin.cash_discount_lines")}</summary>
      <div class="flex gap-2 mt-2" style="align-items:flex-end"><div class="field" style="flex:1"><label for="k-discount-input">${i18n.t("fin.cash_manual_discount")}</label><input type="number" id="k-discount-input" min="0" step="0.01" value="${manualTotal}"></div>
        <div class="field" style="flex:1"><label for="k-discount-reason">${i18n.t("fin.cash_discount_reason_ph")}</label><input id="k-discount-reason" maxlength="120"></div>
        <button type="button" class="btn btn-secondary btn-sm" id="k-discount-apply">${i18n.t("fin.cash_apply")}</button></div>
      <div class="flex gap-2 mt-2" style="align-items:flex-end"><div class="field" style="flex:1"><label for="k-coupon-input">${i18n.t("fin.cash_coupon")}</label><input id="k-coupon-input" maxlength="30" placeholder="${i18n.t("fin.cash_coupon_ph")}" style="text-transform:uppercase"></div>
        <button type="button" class="btn btn-secondary btn-sm" id="k-coupon-apply">${i18n.t("fin.cash_apply")}</button></div>
      <div class="flex gap-2 mt-2 hidden" id="k-offer-row" style="align-items:flex-end"><div class="field" style="flex:1"><label for="k-offer-select">${i18n.t("fin.cash_offer")}</label><select id="k-offer-select"></select></div>
        <button type="button" class="btn btn-secondary btn-sm" id="k-offer-apply">${i18n.t("fin.cash_apply")}</button></div>
      <p class="text-faint text-sm mt-1">${i18n.t("fin.cash_coupon_hint")}</p></details>

    <details class="mt-2" id="k-crm"><summary class="text-sm" style="cursor:pointer">👤 <span id="k-crm-title">${i18n.t("crm.cash_customer")}</span></summary>
      <div id="k-crm-body" class="mt-2 text-sm">${i18n.t("common.loading")}</div></details>

    <div class="field mt-3"><label>${i18n.t("pages.cashier.split_mode")}</label>
      <select id="k-split-mode">
        <option value="FULL">${i18n.t("pages.cashier.split_full")}</option>
        <option value="EQUAL">${i18n.t("pages.cashier.split_equal")}</option>
        <option value="BY_ITEM">${i18n.t("pages.cashier.split_by_item")}</option>
      </select>
    </div>

    <div id="k-full-panel">
      <div class="field mt-2"><label>${i18n.t("pages.cashier.payment_method")}</label>
        <select id="k-method-select"><option value="CASH">${i18n.t("pages.cashier.cash")}</option><option value="CARD">${i18n.t("pages.cashier.card")}</option><option value="MIXED">${i18n.t("pages.cashier.mixed")}</option>${k_otherMethods.map((m) => `<option value="OTHER:${m.id}">${escapeHtml(m.name)}</option>`).join("")}</select>
      </div>
      <div id="k-mixed-fields" class="hidden grid grid-cols-2 gap-2 mt-2">
        <div class="field"><label>${i18n.t("pages.cashier.cash_part")}</label><input type="number" id="k-cash-part" class="split-input"></div>
        <div class="field"><label>${i18n.t("pages.cashier.card_part")}</label><input type="number" id="k-card-part" class="split-input"></div>
      </div>
      <button class="btn btn-secondary btn-block mt-3" id="k-pay-btn">${i18n.t("pages.cashier.take_payment")}</button>
      <p class="text-faint text-sm mt-1" style="margin-bottom:0">${i18n.t("pages.cashier.take_payment_hint")}</p>
      <button class="btn btn-primary btn-block mt-2" id="k-pay-close-btn">${i18n.t("pages.cashier.take_payment_and_close")}</button>
    </div>

    <div id="k-equal-panel" class="hidden">
      <div class="field mt-2"><label>${i18n.t("pages.cashier.party_count")}</label><input type="number" id="k-party-count" min="2" value="2"></div>
      <button type="button" class="btn btn-secondary btn-block mt-2" id="k-equal-split-btn">${i18n.t("pages.cashier.calculate_split")}</button>
      <div id="k-equal-shares" class="mt-2"></div>
    </div>

    <div id="k-by-item-panel" class="hidden">
      <p class="text-faint text-sm mt-1">${i18n.t("pages.cashier.by_item_hint")}</p>
      <div id="k-item-assign-list" class="mt-2">
        ${flatItems.map((it, idx) => `
          <div class="flex justify-between items-center mt-1">
            <span class="text-sm">${it.quantity}x ${escapeHtml(it.menu_items?.name || it.item_name)}</span>
            <input type="number" min="1" class="split-input" id="k-item-party-${idx}" placeholder="${i18n.t("pages.cashier.party_number")}">
          </div>`).join("")}
      </div>
      <button type="button" class="btn btn-primary btn-block mt-3" id="k-by-item-charge-btn">${i18n.t("pages.cashier.charge_assigned_parties")}</button>
    </div>

    <button class="btn btn-secondary mt-3 btn-block" id="k-print-receipt">🖨 ${i18n.t("set.print_receipt")}</button>
    <button class="btn btn-danger mt-2 btn-block" id="k-cancel-order-btn">${i18n.t("pages.cashier.cancel")}</button>
  `;

  // Bakiye SUNUCUDAKİ remaining_balance'tan hesaplanır (generated column: toplam − indirim − ödenen).
  function currentRemaining() { return Math.max(0, Math.round(sumOf(orders, (o) => o.remaining_balance ?? o.total) * 100) / 100); }

  const discountAction = async (fn) => {
    try { await fn(); toastSuccess(i18n.t("fin.cash_discount_applied")); await k_loadTables(); await k_renderBill(); }
    catch (err) { toastError(serverErrorMessage(err)); }
  };
  // Manuel indirim: kalan borca orantılı dağıtılır (yuvarlama farkı son siparişe), sunucu yetki/tavan kontrolü yapar ve kaydeder (kim/neden).
  document.getElementById("k-discount-apply").addEventListener("click", () => discountAction(async () => {
    const amount = Number(document.getElementById("k-discount-input").value || 0), reason = document.getElementById("k-discount-reason").value;
    const bases = orders.map((o) => Math.max(0, Number(o.total) - (Number(o.discount_total) - (o.discounts || []).filter((d) => d.source === "MANUAL").reduce((s, d) => s + Number(d.amount), 0)) - Number(o.paid_total || 0)));
    const baseSum = bases.reduce((s, x) => s + x, 0);
    let left = Math.round(amount * 100) / 100;
    for (let i = 0; i < orders.length; i++) {
      const share = i === orders.length - 1 ? left : Math.round(amount * (baseSum > 0 ? bases[i] / baseSum : 1 / orders.length) * 100) / 100;
      left = Math.round((left - share) * 100) / 100;
      await setManualDiscount(orders[i].id, Math.max(0, share), reason);
    }
  }));
  document.getElementById("k-coupon-apply").addEventListener("click", () => {
    const code = document.getElementById("k-coupon-input").value.trim();
    if (code) discountAction(() => applyCoupon(largestOrder.id, code));
  });
  listApplicableDiscounts(largestOrder.id).then((offers) => {
    if (!offers?.length) return;
    document.getElementById("k-offer-select").innerHTML = `<option value="">${i18n.t("fin.cash_pick_offer")}</option>` + offers.map((o) => `<option value="${o.rule_id}">${escapeHtml(o.name)}</option>`).join("");
    document.getElementById("k-offer-row").classList.remove("hidden");
  }).catch(() => {});
  document.getElementById("k-offer-apply").addEventListener("click", () => {
    const id = document.getElementById("k-offer-select").value;
    if (id) discountAction(() => applyDiscountRule(largestOrder.id, id));
  });
  card.querySelectorAll("[data-remove-discount]").forEach((btn) => btn.addEventListener("click", async () => {
    try { await removeDiscount(btn.dataset.removeDiscount); toastSuccess(i18n.t("fin.cash_discount_removed")); await k_loadTables(); await k_renderBill(); }
    catch (err) { toastError(serverErrorMessage(err)); }
  }));

  // ---- Müşteri (opsiyonel) + sadakat: misafir siparişi her zaman mümkün; müşteri sadece puan/CRM için bağlanır ----
  (async function renderCrm() {
    const box = document.getElementById("k-crm-body"), target = orders.find((o) => o.customer_id) || largestOrder;
    const withCustomer = orders.find((o) => o.customer_id);
    const err = (e) => toastError(serverErrorMessage(e));
    const reload = async () => { await k_renderBill(); };
    if (!withCustomer) {
      box.innerHTML = `<div class="flex gap-2" style="align-items:flex-end"><div class="field" style="flex:1"><label for="k-cust-q">${i18n.t("crm.cash_search")}</label><input id="k-cust-q" type="tel" placeholder="${i18n.t("crm.cash_search_ph")}"></div><button class="btn btn-secondary btn-sm" id="k-cust-new">${i18n.t("crm.cash_new")}</button></div><div id="k-cust-results" class="mt-1"></div><div class="text-faint">${i18n.t("crm.cash_optional")}</div>`;
      let timer; document.getElementById("k-cust-q").addEventListener("input", (e) => { clearTimeout(timer); timer = setTimeout(async () => {
        const rows = await searchCustomersByPhone(staff.restaurant_id, e.target.value).catch(() => []);
        document.getElementById("k-cust-results").innerHTML = rows.map((c) => `<button class="btn btn-ghost btn-sm" data-cc="${c.id}">${escapeHtml(c.full_name || "—")} · ${escapeHtml(c.phone || "")} · ${c.loyalty_points} pts</button>`).join("");
        document.querySelectorAll("[data-cc]").forEach((b) => b.addEventListener("click", async () => { try { await Promise.all(orders.map((o) => attachCustomerToOrder(o.id, b.dataset.cc))); await reload(); } catch (x) { err(x); } }));
      }, 300); });
      document.getElementById("k-cust-new").addEventListener("click", async () => {
        const phone = await promptDialog(i18n.t("crm.cash_phone_prompt"), { inputType: "tel" }); if (!phone) return;
        const name = await promptDialog(i18n.t("crm.cash_name_prompt"), { inputType: "text" });
        try { const id = await findOrCreateCustomer(staff.restaurant_id, { phone, name: name || null }); await Promise.all(orders.map((o) => attachCustomerToOrder(o.id, id))); await reload(); } catch (x) { err(x); }
      });
      return;
    }
    try {
      const loy = await getCustomerLoyalty(withCustomer.customer_id);
      const redeemed = allDiscounts.some((d) => d.source === "LOYALTY");
      document.getElementById("k-crm-title").textContent = `${i18n.t("crm.cash_customer")} ✓ · ${loy.points} pts${loy.tier ? " · " + loy.tier : ""}`;
      box.innerHTML = `<div>${i18n.t("crm.points")}: <b>${loy.points}</b>${loy.tier ? ` · ${escapeHtml(loy.tier)}` : ""}</div>
        ${loy.active && loy.redeemable_blocks > 0 && !redeemed ? `<div class="flex gap-2 mt-1" style="align-items:flex-end"><div class="field"><label for="k-redeem-n">${i18n.t("crm.cash_redeem")} (${loy.redeem_points} = ${formatCurrency(loy.redeem_value)})</label><input id="k-redeem-n" type="number" min="1" max="${loy.redeemable_blocks}" value="1" style="width:80px"></div><button class="btn btn-secondary btn-sm" id="k-redeem">${i18n.t("fin.cash_apply")}</button></div>` : ""}
        ${redeemed ? `<button class="btn btn-ghost btn-sm mt-1" id="k-redeem-cancel">${i18n.t("crm.cash_redeem_cancel")}</button>` : ""}
        <button class="btn btn-ghost btn-sm mt-1" id="k-cust-detach">${i18n.t("crm.cash_detach")}</button>`;
      document.getElementById("k-redeem")?.addEventListener("click", async () => { try { await redeemLoyaltyPoints(largestOrder.id, Number(document.getElementById("k-redeem-n").value)); toastSuccess(i18n.t("fin.cash_discount_applied")); await k_loadTables(); await reload(); } catch (x) { err(x); } });
      document.getElementById("k-redeem-cancel")?.addEventListener("click", async () => { const o = orders.find((x) => (x.discounts || []).some((d) => d.source === "LOYALTY")); try { await cancelLoyaltyRedemption(o.id); await k_loadTables(); await reload(); } catch (x) { err(x); } });
      document.getElementById("k-cust-detach").addEventListener("click", async () => { try { await Promise.all(orders.map((o) => attachCustomerToOrder(o.id, null))); await reload(); } catch (x) { err(x); } });
    } catch (x) { box.textContent = serverErrorMessage(x); }
  })();

  // Fiş yazdır: tutarlar SUNUCU siparişinden (yeniden hesaplanmaz); yazıcı/şablon ayarlardan; sürücü yoksa iş kuyruğa alınır ve açıkça söylenir.
  document.getElementById("k-print-receipt").addEventListener("click", async () => {
    try {
      const { data: rest } = await supabase.from("restaurants").select("name, address, phone").eq("id", staff.restaurant_id).single();
      const pays = (await supabase.from("payments").select("amount, method, payment_methods(name)").in("order_id", orders.map((o) => o.id)).eq("status", "PAID")).data || [];
      const printers = await fetchPrinters(staff.branch_id).catch(() => []);
      const printer = printers.find((x) => ["CASHIER", "RECEIPT"].includes(x.kind)) || { driver: "BROWSER", paper_width: 80 };
      const template = await fetchTemplate(staff.restaurant_id, "RECEIPT", printer.paper_width).catch(() => ({}));
      const order = { order_number: orders.map((o) => o.order_number).join(", "), table_label: table.label, created_at: orders.map((o) => o.created_at).sort()[0], subtotal, tax_total: tax, total: grossTotal, discount_total: discountTotal, paid_total: alreadyPaid };
      const labels = { order: i18n.t("set.l_order"), table: i18n.t("set.l_table"), subtotal: i18n.t("set.l_subtotal"), tax: i18n.t("set.l_tax"), discount: i18n.t("set.l_discount"), total: i18n.t("set.l_total"), paid: i18n.t("set.l_paid"), remaining: i18n.t("set.l_remaining") };
      const model = buildReceipt({ restaurant: rest, order, items: flatItems, discounts: allDiscounts, payments: pays.map((x) => ({ amount: x.amount, label: x.payment_methods?.name || x.method })), template, labels });
      const r = await printDocument({ model, printer, branchId: staff.branch_id });
      toastSuccess(r.status === "QUEUED" ? i18n.t("set.queued_no_driver") : i18n.t("set.printed"));
    } catch (e) { toastError(serverErrorMessage(e)); }
  });

  document.getElementById("k-split-mode").addEventListener("change", (e) => {
    document.getElementById("k-full-panel").classList.toggle("hidden", e.target.value !== "FULL");
    document.getElementById("k-equal-panel").classList.toggle("hidden", e.target.value !== "EQUAL");
    document.getElementById("k-by-item-panel").classList.toggle("hidden", e.target.value !== "BY_ITEM");
  });

  document.getElementById("k-method-select").addEventListener("change", (e) => {
    document.getElementById("k-mixed-fields").classList.toggle("hidden", e.target.value !== "MIXED");
  });

  // Bir tahsilattan (tam/eşit pay/ürün grubu) sonra ortak temizlik. tableId parametre olarak alınır
  // (k_selectedTableId'yi kullanmadan ÖNCE sıfırlarsak "öde ve kapat" masayı hiç bulamaz — bu yüzden
  // artık çağıran taraf id'yi sıfırlamadan önce buraya geçiriyor).
  async function afterCharge(tableId, closeAfter = false) {
    if (closeAfter) await k_closeSessionIfFullyPaid(tableId);
    k_selectedTableId = null;
    await k_loadTables();
    await k_renderBill();
    k_loadPaymentHistory();
  }

  // ---- Tam ödeme: "sadece öde" masayı açık bırakır (garson sonra kapatabilir), "öde ve kapat" ikisini birden yapar ----
  async function takeFullPayment(closeAfter) {
    const remaining = currentRemaining();
    if (remaining <= 0) return toastError(i18n.t("pages.cashier.nothing_to_pay"));
    const [method, paymentMethodId] = document.getElementById("k-method-select").value.split(":");
    const cashPart = method === "MIXED" ? Number(document.getElementById("k-cash-part").value || 0) : (method === "CASH" ? remaining : null);
    const cardPart = method === "MIXED" ? Number(document.getElementById("k-card-part").value || 0) : (method === "CARD" ? remaining : null);
    if (method === "MIXED" && Math.round((cashPart + cardPart) * 100) !== Math.round(remaining * 100)) {
      return toastError(i18n.t("pages.cashier.amount_mismatch"));
    }
    try {
      // İndirimler bu noktadan önce sunucuda uygulanmıştır ("Uygula" düğmeleri); burada asla indirim yazılmaz.
      // Aynı ödeme denemesi (ağ hatası sonrası tekrar) aynı grup kimliğini → aynı idempotency anahtarını kullanır.
      const groupKey = `${k_selectedTableId}|${remaining}|${method}`;
      const groupId = k_fullPayGroups.get(groupKey) || crypto.randomUUID();
      k_fullPayGroups.set(groupKey, groupId);
      await k_chargeOrders(orders, remaining, method, cashPart, cardPart, groupId, paymentMethodId || null);
      k_fullPayGroups.delete(groupKey);
      logAuditEvent({ restaurantId: staff.restaurant_id, userId: staff.user_id, action: "PAYMENT_RECEIVED", entity: "payments", entityId: k_selectedTableId, metadata: { amount: remaining, method } });
      toastSuccess(`${i18n.t("pages.cashier.payment_received")} ✓`);
      await afterCharge(k_selectedTableId, closeAfter);
    } catch (err) {
      toastError(`${i18n.t("pages.cashier.payment_save_failed")}: ${serverErrorMessage(err)}`);
    }
  }
  document.getElementById("k-pay-btn").addEventListener("click", () => takeFullPayment(false));
  document.getElementById("k-pay-close-btn").addEventListener("click", () => takeFullPayment(true));

  // ---- Eşit bölme: kalan bakiyeyi N kişiye böler, her kişi kendi payını
  // ayrı ayrı öder (kısmi ödeme desteklenir — ör. 4 kişiden 2'si şimdi öder). ----
  document.getElementById("k-equal-split-btn").addEventListener("click", async () => {
    const partyCount = Math.max(2, Number(document.getElementById("k-party-count").value || 2));
    const splitGroupId = crypto.randomUUID();
    await supabase.from("bill_splits").insert({
      restaurant_id: staff.restaurant_id, branch_id: staff.branch_id, split_type: "EQUAL", party_count: partyCount, created_by: staff.id,
    });
    let paidShares = 0;
    const sharesEl = document.getElementById("k-equal-shares");
    const renderShares = () => {
      const remainingShares = partyCount - paidShares;
      const perShare = remainingShares > 0 ? Math.round((currentRemaining() / remainingShares) * 100) / 100 : 0;
      sharesEl.innerHTML = Array.from({ length: remainingShares }, (_, i) => `
        <div class="flex justify-between items-center mt-1">
          <span class="text-sm">${i18n.t("pages.cashier.person")} ${paidShares + i + 1} — ${formatCurrency(perShare)}</span>
          <button type="button" class="btn btn-secondary btn-sm" data-pay-share="${i}">${i18n.t("pages.cashier.pay")}</button>
        </div>`).join("") || `<div class="text-muted text-sm">${i18n.t("pages.cashier.all_shares_paid")}</div>`;
      sharesEl.querySelectorAll("[data-pay-share]").forEach((btn) => btn.addEventListener("click", async () => {
        try {
          await k_chargeOrders(orders, perShare, "CASH", perShare, null, splitGroupId);
          paidShares += 1;
          toastSuccess(i18n.t("pages.cashier.payment_received"));
          await k_closeSessionIfFullyPaid(k_selectedTableId);
          await k_loadTables();
          k_loadPaymentHistory();
          const fresh = await fetchBillableOrdersForTable(k_selectedTableId);
          if (!fresh.length) { k_selectedTableId = null; await k_renderBill(); return; }
          orders.length = 0; orders.push(...fresh);
          renderShares();
          document.getElementById("k-remaining-val").textContent = formatCurrency(currentRemaining());
        } catch (err) { toastError(serverErrorMessage(err)); }
      }));
    };
    renderShares();
  });

  // ---- Ürüne göre bölme: her ürün bir "misafir numarasına" atanır, sonra
  // her misafir için o ürünlerin toplamı (siparişler arası orantılı vergi
  // payıyla) tek seferde tahsil edilir. ----
  document.getElementById("k-by-item-charge-btn").addEventListener("click", async () => {
    const assignments = flatItems.map((it, idx) => ({
      it, party: Number(document.getElementById(`k-item-party-${idx}`).value || 0),
    })).filter((a) => a.party > 0);
    if (!assignments.length) return toastError(i18n.t("pages.cashier.assign_items_first"));
    const parties = [...new Set(assignments.map((a) => a.party))];
    const { data: split } = await supabase.from("bill_splits").insert({
      restaurant_id: staff.restaurant_id, branch_id: staff.branch_id, split_type: "BY_ITEM", party_count: parties.length, created_by: staff.id,
    }).select().single();

    try {
      for (const party of parties) {
        const partyItems = assignments.filter((a) => a.party === party).map((a) => a.it);
        await supabase.from("order_payment_allocations").insert(
          partyItems.map((it) => ({ bill_split_id: split.id, order_item_id: it.id, allocated_to_party: party }))
        );
        // Bu misafirin payı: seçtiği ürünlerin (o ürünün ait olduğu siparişin
        // vergi oranıyla orantılı) toplamı.
        const byOrder = new Map();
        for (const it of partyItems) {
          const line = lineGross(it);
          byOrder.set(it.orderId, (byOrder.get(it.orderId) || 0) + line);
        }
        const targetOrders = [];
        let partyTotal = 0;
        for (const [orderId, lineSum] of byOrder) {
          const order = orders.find((o) => o.id === orderId);
          const orderSubtotal = order.order_items.reduce((s, it) => s + lineGross(it), 0);
          const orderShareOfLine = orderSubtotal > 0 ? lineSum / orderSubtotal : 0;
          // Misafirin payı: siparişin İNDİRİM SONRASI tutarının, seçtiği kalemlerin brüt payı kadarı.
          const amountForOrder = Math.round(((Number(order.total) - Number(order.discount_total || 0)) * orderShareOfLine) * 100) / 100;
          partyTotal += amountForOrder;
          targetOrders.push({ ...order, total: amountForOrder, remaining_balance: amountForOrder });
        }
        await k_chargeOrders(targetOrders, partyTotal, "CASH", partyTotal, null, split.id);
      }
      logAuditEvent({ restaurantId: staff.restaurant_id, userId: staff.user_id, action: "PAYMENT_RECEIVED", entity: "orders", entityId: k_selectedTableId, metadata: { splitType: "BY_ITEM", parties: parties.length } });
      toastSuccess(i18n.t("pages.cashier.payment_received"));
      await afterCharge(k_selectedTableId);
    } catch (err) {
      toastError(`${i18n.t("pages.cashier.payment_save_failed")}: ${serverErrorMessage(err)}`);
    }
  });

  document.getElementById("k-cancel-order-btn").addEventListener("click", async () => {
    if (!(await confirmDialog(i18n.t("pages.cashier.cancel_confirm"), { danger: true }))) return;
    try {
      for (const o of orders) await cancelOrder(o.id, staff.id);
      logAuditEvent({ restaurantId: staff.restaurant_id, userId: staff.user_id, action: "ORDERS_CANCELLED", entity: "orders", entityId: k_selectedTableId, metadata: { count: orders.length } });
      toastSuccess(i18n.t("pages.cashier.orders_cancelled"));
    } catch (err) {
      toastError(serverErrorMessage(err));
    }
    k_renderBill();
  });
}

async function k_loadPaymentHistory() {
  const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
  const { data } = await supabase
    .from("payments")
    .select("*, orders(tables(label))")
    .eq("branch_id", staff.branch_id)
    .eq("status", "PAID")
    .gte("created_at", startOfDay.toISOString())
    .order("created_at", { ascending: false })
    .limit(30);
  document.getElementById("k-payments-history").innerHTML = (data || []).map((p) => `
    <tr><td>${escapeHtml(p.orders?.tables?.label || "-")}</td><td>${formatCurrency(p.amount)}</td><td>${i18n.t("fin.method_" + String(p.method).toLowerCase(), humanizeCode(p.method))}</td><td>${formatTime(p.created_at)}</td></tr>
  `).join("") || `<tr><td colspan="4" class="text-muted">${i18n.t("pages.cashier.no_payments_today")}</td></tr>`;
}

// Teslimat: personel tüm şube teslimatlarını, kurye SADECE kendine atananları görür (sunucu filtreler).
let teslimatPanel = null;
async function initTeslimat() {
  teslimatPanel ||= createDeliveryPanel({ root: document.getElementById("teslimat-root"), staff, ui: { toastSuccess, toastError, confirmDialog, promptDialog }, withSettings: false });
  await teslimatPanel.load();
}

async function initKasa() {
  k_taxRate = await fetchTaxRate(staff.restaurant_id);
  await k_loadTables();
  await k_loadPaymentHistory();
  subscribeTables(staff.branch_id, k_loadTables);
  // Hesap ekranı açıkken (başka bir kasiyer/garson aynı masaya dokunursa) canlı tazelenir.
  subscribeOrders(staff.branch_id, (payload) => {
    const tid = payload.new?.table_id ?? payload.old?.table_id;
    if (k_selectedTableId && tid === k_selectedTableId) k_renderBill();
  });
  subscribeToTable("payments", `branch_id=eq.${staff.branch_id}`, () => { if (k_selectedTableId) { k_renderBill(); k_loadPaymentHistory(); } });
}

/* ============================================================
   YÖNETİCİ (mini)
   ============================================================ */
async function initYonetici() {
  const stats = await fetchStatsForRange(staff.restaurant_id, staff.branch_id);
  document.getElementById("y-revenue").textContent = formatCurrency(stats.revenue);
  document.getElementById("y-orders").textContent = stats.orderCount;
  document.getElementById("y-avg").textContent = formatCurrency(stats.avgOrderValue);
  document.getElementById("y-pending").textContent = stats.pendingOrders;
  document.getElementById("y-occupied").textContent = stats.occupiedTables;
  document.getElementById("y-available").textContent = stats.availableTables;
}

/* ============================================================
   Kimlik doğrulama ve genel başlatma
   ============================================================ */
function showLoginScreen() {
  document.getElementById("p-login-overlay").classList.remove("hidden");
  document.getElementById("app-shell-root").classList.add("hidden");
}

async function staffDisplayName() {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return "";
  const { data: profile } = await supabase.from("profiles").select("full_name, email").eq("id", user.id).maybeSingle();
  return profile?.full_name || profile?.email?.split("@")[0] || "";
}

async function initApp(staffRecord) {
  staff = staffRecord;
  allowedViews = VIEWS.filter((v) => isPageAllowed(staff, VIEW_PAGE_KEY[v]));
  if (!allowedViews.length) {
    toastError(i18n.t("auth.page_blocked_title"));
    await signOut();
    showLoginScreen();
    return;
  }

  VIEWS.forEach((v) => {
    const navEl = document.getElementById(`nav-${v}`);
    navEl.classList.toggle("hidden", !allowedViews.includes(v));
  });

  document.getElementById("p-login-overlay").classList.add("hidden");
  document.getElementById("app-shell-root").classList.remove("hidden");
  document.getElementById("staff-name-label").textContent = `${staff.restaurants?.name || ""} · ${staff.branches?.name || ""}`;
  const name = await staffDisplayName();
  document.getElementById("sidebar-hello").textContent = name ? i18n.t("auth.hello_user").replace("{name}", name) : "";

  const hashView = window.location.hash.replace("#", "");
  switchView(allowedViews.includes(hashView) ? hashView : allowedViews[0]);

  // Bağlantı durumu + çevrimdışı sipariş kuyruğu + bildirim merkezi
  const NOTIF_VIEW = { TABLE_NEEDS_WAITER: "garson", BILL_REQUESTED: "kasa", TABLE_NEEDS_HELP: "garson", KITCHEN_NEW_ORDER: "mutfak", ORDER_READY: "garson", ONLINE_ORDER_NEW: "teslimat", DELIVERY_ASSIGNED: "teslimat", PAYMENT_COMPLETED: "kasa" };
  createNotificationCenter({ staff, mount: document.getElementById("nc-mount"), onNavigate: (n) => switchView(allowedViews.includes(NOTIF_VIEW[n.type]) ? NOTIF_VIEW[n.type] : activeView) });
  orderQueue = createOfflineQueue({ key: `servio_orderq_${staff.id}`, handlers: { order: (p) => submitOrder(p) }, onChange: () => connBadge?.paint(),
    onRejected: (_item, e) => toastError(`${i18n.t("conn.order_rejected")}: ${serverErrorMessage(e)}`) });
  conn = createConnectionMonitor({ ping: async () => { const { error } = await supabase.from("branches").select("id").limit(1); if (error && isNetworkError(error)) throw error; },
    onChange: async (state) => { connBadge?.paint(); if (state === "ONLINE" && orderQueue.pending()) { const r = await orderQueue.flush(); if (r.sent) toastSuccess(`${r.sent} ${i18n.t("conn.orders_sent")}`); g_loadTables?.(); } } });
  connBadge = mountConnectionBadge(document.body, conn, { labels: { ONLINE: i18n.t("conn.online"), RECONNECTING: i18n.t("conn.reconnecting"), OFFLINE: i18n.t("conn.offline"), pending: i18n.t("conn.pending") }, pending: () => orderQueue.pending() });
  if (orderQueue.pending()) conn.check();

  touchLastSeen(staff.id);
  setInterval(() => touchLastSeen(staff.id), 5 * 60 * 1000);

  if (allowedViews.includes("garson")) await initGarson();
  if (allowedViews.includes("mutfak")) await initMutfak();
  if (allowedViews.includes("kasa")) await initKasa();
  if (allowedViews.includes("yonetici")) await initYonetici();
  if (allowedViews.includes("teslimat")) await initTeslimat();
}

document.getElementById("a-logout-btn").addEventListener("click", async () => {
  await signOut();
  window.location.href = "map.html";
});

async function tryEnter() {
  const session = await getSession();
  if (!session) return showLoginScreen();
  const staffRecord = await getCurrentStaff();
  if (!staffRecord) {
    await signOut();
    showLoginScreen();
    return;
  }
  await initApp(staffRecord);
}

document.getElementById("p-login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = document.getElementById("p-login-btn");
  btn.disabled = true;
  btn.textContent = "...";
  try {
    const identifier = document.getElementById("p-username").value.trim();
    const enteredCode = document.getElementById("p-staff-code").value.trim();
    if (!/^\d{5}$/.test(enteredCode)) throw new Error(i18n.t("pages.staff.staff_code_invalid"));
    await signInWithIdentifier(identifier, document.getElementById("p-password").value);
    // Kullanıcı adı/şifre doğru olsa bile Personel ID eşleşmiyorsa oturumu
    // AÇMADAN kapat — böylece aynı kullanıcı adı/şifre başka bir restoranda
    // (test/kopya hesap) da geçerli olsa bile, yanlış hesaba asla girilemez.
    const staffRecord = await getCurrentStaff();
    if (!staffRecord || staffRecord.staff_code !== enteredCode) {
      await signOut();
      throw new Error(i18n.t("pages.staff.staff_code_mismatch"));
    }
    await tryEnter();
  } catch (err) {
    toastError(friendlyAuthError(err, i18n));
  } finally {
    btn.disabled = false;
    btn.textContent = i18n.t("common.login");
  }
});

await tryEnter();
