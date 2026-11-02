import { copyText } from "../src/utils/clipboard.js";
import { requireRole, signOut } from "../src/services/auth.js";
import { hasAdminPin, verifyAdminPin } from "../src/services/adminPin.js";
import { supabase } from "../src/supabase/client.js";
import { fetchBranchTables, createTable, updateTable, deleteTable, fetchSalons, createSalon, updateSalon, deleteSalon, reorderSalons, reorderTables, getOpenSessionForTable } from "../src/services/tables.js";
import { fetchOrdersForTable } from "../src/services/orders.js";
import { fetchAllMenuForManager, createCategory, updateCategory, deleteCategory, createMenuItem, updateMenuItem, deleteMenuItem, fetchMenuItemOptions, createMenuItemOption, deleteMenuItemOption, createMenuItemOptionValue, deleteMenuItemOptionValue, updateMenuItemOptionValue } from "../src/services/menu.js";
import { fetchStations, createStation, renameStation, deleteStation } from "../src/services/stations.js";
import { serverErrorMessage } from "../src/utils/serverErrors.js";
import { createInventoryPanel } from "../src/features/inventory/inventoryPanel.js";
import { createNotificationCenter } from "../src/features/notifications/notificationCenter.js";
import { createCommandCenter } from "../src/features/dashboard/commandCenter.js";
import { createActivityPanel } from "../src/features/audit/activityPanel.js";
import { createMarketingPanel } from "../src/features/marketing/marketingPanel.js";
import { createCommandPalette } from "../src/features/search/commandPalette.js";
import { loadFeatures } from "../src/services/features.js";
import { createFloorPlanPanel } from "../src/features/floor/floorPlanPanel.js";
import { createComingSoonPanel } from "../src/features/common/comingSoonPanel.js";
import { createOnlinePresencePanel } from "../src/features/common/onlinePresencePanel.js";
// NOT: Rezervasyonlar ve Teslimat panelleri yeniden tasarım sürecinde geçici olarak "yakında" ekranıyla değiştirildi (karar: kullanıcı ile).
// Alttaki gerçek paneller ve tüm veri/servis katmanı DOKUNULMADI — geri açmak için şu iki satırı eski importlarla ve
// make{...} altındaki [createComingSoonReservations, ...] / [createComingSoonDelivery, ...] çiftlerini eski fonksiyonlarla değiştirmek yeterli:
//   import { createReservationsPanel } from "../src/features/floor/reservationsPanel.js";
//   import { createDeliveryPanel } from "../src/features/delivery/deliveryPanel.js";
function createComingSoonWithOnline({ root, staff, ui, icon }) {
  const wip = document.createElement("div"), online = document.createElement("div");
  const panels = { load: async () => { root.innerHTML = ""; online.className = "mb-4"; root.append(online, wip); await createOnlinePresencePanel({ root: online, staff, ui, slug: staff.restaurants?.slug || "" }).load(); createComingSoonPanel({ root: wip, icon }).load(); } };
  return panels;
}
const createComingSoonReservations = ({ root, staff, ui }) => createComingSoonWithOnline({ root, staff, ui, icon: "📅" });
const createComingSoonDelivery = ({ root, staff, ui }) => createComingSoonWithOnline({ root, staff, ui, icon: "🛵" });
import { createCustomersPanel } from "../src/features/customers/customersPanel.js";
import { createReportsPanel } from "../src/features/finance/reportsPanel.js";
import { createAnalysisPanel } from "../src/features/reports/analysisPanel.js";
import { createExpensesPanel } from "../src/features/finance/expensesPanel.js";
import { createDiscountsPanel } from "../src/features/finance/discountsPanel.js";
import { fetchRecipe, saveRecipe, fetchMenuItemCosts } from "../src/services/recipes.js";
import { fetchInventoryOptions } from "../src/services/inventory.js";
import { fetchStaff, inviteStaffMember, setStaffActive, fetchStaffActivity, resetStaffPassword, touchLastSeen, updateStaffMember, fetchStaffPermissionCodes, setStaffPermission, isStaffCodeAvailable, generateStaffCode } from "../src/services/staff.js";
import { PAGE_KEYS } from "../src/utils/pageAccess.js";
import { fetchStatsForRange, fetchTopProducts, fetchDailySales, fetchPaymentMethodBreakdown } from "../src/services/analytics.js";
import { askManagerAssistant, AI_ENABLED } from "../src/services/ai.js";
if (!AI_ENABLED) document.querySelector('.nav-item[data-tab="ai"]')?.classList.add("hidden");   // AI kapalı: sekmeyi gizle
import { buildTableMenuUrl, buildStyledQrDataUrl, QR_ICON_PRESETS, QR_COLOR_PRESETS, safeFileName, triggerDownload } from "../src/utils/qrcode.js";
import { fileToResizedBase64 } from "../src/utils/image.js";
import { toastError, toastSuccess } from "../src/utils/toast.js";
import { formatCurrency, formatDate, formatTime, timeAgoMinutes, escapeHtml } from "../src/utils/format.js";
import { i18n, cycleLocale } from "../src/i18n/i18n.js";
import { initA11y } from "../src/utils/a11y.js";
import { initThemeToggle, toggleTheme } from "../src/utils/theme.js";
import { initMobileNav } from "../src/utils/mobileNav.js";
import { confirmDialog, promptDialog } from "../src/utils/dialogs.js";

initThemeToggle({ floating: false });
initMobileNav();
await i18n.init();
initA11y();
const staff = await requireRole(["MANAGER", "OWNER", "ADMIN"], "YONETICI");
if (!staff) throw new Error("unauthorized");

// ---- Yönetici Paneli Kilidi ----
// Gerçek bir güvenlik sınırı değildir (asıl koruma zaten role kontrolüdür) —
// aynı cihazda oturumu açık kalmış bir yöneticinin panelini, yanından geçen
// bir personelin yanlışlıkla açmasını engelleyen ek bir UI kilididir. Bir kez
// açıldıktan sonra bu sekme/oturum için tekrar sorulmaz (sessionStorage).
async function ensureAdminPinUnlocked() {
  const unlockKey = `admin_unlocked_${staff.restaurant_id}`;
  if (sessionStorage.getItem(unlockKey)) return;
  let required;
  try {
    required = await hasAdminPin(staff.restaurant_id);
  } catch {
    return; // kontrol başarısız olursa kilitle uğraşmadan devam et
  }
  if (!required) return;

  const overlay = document.getElementById("admin-pin-overlay");
  const input = document.getElementById("admin-pin-input");
  const errEl = document.getElementById("admin-pin-error");
  overlay.classList.remove("hidden");
  input.focus();

  await new Promise((resolve) => {
    async function attempt() {
      const pin = input.value.trim();
      errEl.textContent = "";
      if (!/^[0-9]{4}$/.test(pin)) { errEl.textContent = i18n.t("pages.admin_pin.invalid_format"); return; }
      try {
        const ok = await verifyAdminPin(staff.restaurant_id, pin);
        if (ok) {
          sessionStorage.setItem(unlockKey, "1");
          overlay.classList.add("hidden");
          resolve();
        } else {
          errEl.textContent = i18n.t("pages.admin_pin.wrong_pin");
          input.value = "";
          input.focus();
        }
      } catch (err) {
        errEl.textContent = serverErrorMessage(err);
      }
    }
    document.getElementById("admin-pin-submit").addEventListener("click", attempt);
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") attempt(); });
  });
}
await ensureAdminPinUnlocked();

document.getElementById("staff-name-label").textContent = `${staff.restaurants?.name || ""} · ${staff.branches?.name || ""}`;

// Personel cihazlarına (garson/kasa/mutfak/yönetici) bir kez açılacak link —
// ?r=<slug> sayesinde kullanıcı adları sadece bu restoranda benzersiz olmak
// zorunda kalır (bkz. src/utils/staffAuth.js). Personel rolleri hepsi
// personal.html'e gider (sekme hash'i ile) — Yönetici için login.html
// kullanılır (map.html üzerinden mudur.html'e yönlendirir).
const ROLE_LINK_HASH = { WAITER: "garson", KOMI: "garson", KITCHEN: "mutfak", CASHIER: "kasa" };
let selectedLinkRole = "WAITER";
function currentStaffLoginLink() {
  const slug = staff.restaurants?.slug || "";
  if (selectedLinkRole === "MANAGER") return `${window.location.origin}/pages/login.html?r=${slug}`;
  const hash = ROLE_LINK_HASH[selectedLinkRole] || "garson";
  return `${window.location.origin}/pages/personal.html?r=${slug}#${hash}`;
}
function renderStaffLoginLink() {
  document.getElementById("staff-login-link").value = currentStaffLoginLink();
}
document.querySelectorAll("[data-link-role]").forEach((btn) => btn.addEventListener("click", () => {
  selectedLinkRole = btn.dataset.linkRole;
  document.querySelectorAll("[data-link-role]").forEach((b) => {
    b.classList.toggle("btn-primary", b === btn);
    b.classList.toggle("btn-secondary", b !== btn);
  });
  renderStaffLoginLink();
}));
renderStaffLoginLink();
document.getElementById("copy-staff-login-link").addEventListener("click", async () => {
  try {
    await copyText(currentStaffLoginLink());
    toastSuccess(i18n.t("pages.qr.link_copied"));
  } catch (err) {
    toastError(err.message);
  }
});
document.getElementById("logout-btn").addEventListener("click", async () => { await signOut(); window.location.href = "map.html"; });
document.getElementById("settings-link").addEventListener("click", () => { window.location.href = "settings.html"; });
touchLastSeen(staff.id);
setInterval(() => touchLastSeen(staff.id), 5 * 60 * 1000);
document.getElementById("theme-toggle").addEventListener("click", toggleTheme);
document.getElementById("lang-toggle").addEventListener("click", cycleLocale);

// ---- Tabs ----
document.querySelectorAll(".nav-item[data-tab]").forEach((nav) => {
  nav.addEventListener("click", () => {
    document.querySelectorAll(".nav-item[data-tab]").forEach((n) => n.classList.remove("active"));
    nav.classList.add("active");
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    document.getElementById(`tab-${nav.dataset.tab}`).classList.add("active");
    document.getElementById("page-title").textContent = nav.textContent.trim();
    document.getElementById("date-range-controls").classList.toggle("hidden", nav.dataset.tab !== "dashboard");
    loadTabData(nav.dataset.tab);
  });
});

function openModal(title, bodyHtml) {
  document.getElementById("modal-title").textContent = title;
  document.getElementById("modal-body").innerHTML = bodyHtml;
  document.getElementById("modal-overlay").classList.remove("hidden");
}
function closeModal() { document.getElementById("modal-overlay").classList.add("hidden"); }
document.getElementById("modal-close").addEventListener("click", closeModal);
document.getElementById("modal-overlay").addEventListener("click", (e) => {
  if (e.target.id === "modal-overlay") closeModal();
});

// ---- Dashboard (Tarih Aralığı) ----
function isoDate(d) { return d.toISOString().slice(0, 10); }

function applyPresetRange(preset) {
  const today = new Date();
  let from = new Date(today), to = new Date(today);
  if (preset === "yesterday") { from.setDate(from.getDate() - 1); to.setDate(to.getDate() - 1); }
  else if (preset === "week") { from.setDate(from.getDate() - from.getDay()); }
  else if (preset === "month") { from.setDate(1); }
  document.getElementById("date-from").value = isoDate(from);
  document.getElementById("date-to").value = isoDate(to);
}

function getSelectedRange() {
  return {
    startDate: document.getElementById("date-from").value || isoDate(new Date()),
    endDate: document.getElementById("date-to").value || isoDate(new Date()),
  };
}

document.getElementById("date-range-select").addEventListener("change", (e) => {
  if (e.target.value === "custom") return;
  applyPresetRange(e.target.value);
  loadDashboard();
});
document.getElementById("date-from").addEventListener("change", () => {
  document.getElementById("date-range-select").value = "custom";
  loadDashboard();
});
document.getElementById("date-to").addEventListener("change", () => {
  document.getElementById("date-range-select").value = "custom";
  loadDashboard();
});
applyPresetRange("today");

// ---- Dashboard ----
async function loadDashboard() {
  const { startDate, endDate } = getSelectedRange();

  const stats = await fetchStatsForRange(staff.restaurant_id, staff.branch_id, startDate, endDate);
  document.getElementById("stat-revenue").textContent = formatCurrency(stats.revenue);
  document.getElementById("stat-orders").textContent = stats.orderCount;
  document.getElementById("stat-avg").textContent = formatCurrency(stats.avgOrderValue);
  document.getElementById("stat-pending").textContent = stats.pendingOrders;
  document.getElementById("stat-occupied").textContent = stats.occupiedTables;
  document.getElementById("stat-available").textContent = stats.availableTables;

  const sales = await fetchDailySales(staff.restaurant_id, staff.branch_id);
  const max = Math.max(1, ...sales.map((s) => Number(s.total_revenue)));
  document.getElementById("sales-chart").innerHTML = sales.length
    ? sales.map((s) => `<div style="flex:1;text-align:center"><div class="bar" style="height:${Math.max(4, (s.total_revenue / max) * 140)}px"></div><div class="bar-label">${formatDate(s.sales_date).slice(0,5)}</div></div>`).join("")
    : `<div class="text-muted">${i18n.t("pages.dashboard.no_data_yet")}</div>`;

  const top = await fetchTopProducts(staff.restaurant_id, staff.branch_id, startDate, endDate);
  document.getElementById("top-products").innerHTML = top.length
    ? top.map((t, i) => `<div class="flex justify-between mt-1"><span>${i + 1}. ${escapeHtml(t.name)}</span><b>${t.qty}</b></div>`).join("")
    : `<div class="text-muted">${i18n.t("pages.dashboard.no_data_yet")}</div>`;

  const methods = await fetchPaymentMethodBreakdown(staff.restaurant_id, staff.branch_id, startDate, endDate);
  const entries = Object.entries(methods);
  document.getElementById("payment-breakdown").innerHTML = entries.length
    ? entries.map(([m, amt]) => `<div class="flex justify-between mt-1"><span>${m}</span><b>${formatCurrency(amt)}</b></div>`).join("")
    : `<div class="text-muted">${i18n.t("pages.cashier.no_payments_today")}</div>`;
}

// ---- Tables & Salons ----
let salonsCache = [];
let tablesCache = [];
let activeSalonTabId = null; // null = "unassigned" sekmesi, undefined = henüz seçilmedi

// Verileri Supabase'ten çeker (masa/salon mutasyonlarından sonra çağrılır).
async function loadTables() {
  const [salons, tables] = await Promise.all([fetchSalons(staff.branch_id), fetchBranchTables(staff.branch_id)]);
  salonsCache = salons;
  tablesCache = tables;
  document.getElementById("table-legend").innerHTML = ["AVAILABLE", "OCCUPIED", "WAITING_FOR_WAITER", "WAITING_FOR_PAYMENT", "CLEANING"]
    .map((st) => `<span><i class="${st}"></i>${i18n.t("tables." + st.toLowerCase())}</span>`).join("");
  renderTablesView();
}

// Salon sekmesi değiştirmek veriyi DEĞİŞTİRMEZ — sadece hangi salonun
// gösterildiğini değiştirir. Bu yüzden ağdan tekrar çekmeye gerek yok;
// zaten bellekte olan salonsCache/tablesCache'ten anında render eder.
function renderTablesView() {
  const salons = salonsCache, tables = tablesCache;
  const unassigned = tables.filter((t) => !t.salon_id);
  const tabs = salons.map((s) => ({ id: s.id, salon: s, count: tables.filter((t) => t.salon_id === s.id).length }));
  if (unassigned.length) tabs.push({ id: null, salon: null, count: unassigned.length });

  if (activeSalonTabId === undefined || !tabs.some((t) => t.id === activeSalonTabId)) {
    activeSalonTabId = tabs.length ? tabs[0].id : undefined;
  }

  if (!tabs.length) {
    document.getElementById("salon-tabs").innerHTML = "";
    document.getElementById("salons-container").innerHTML = `<div class="empty-state"><div class="icon">🍽️</div><div>${i18n.t("pages.tables.no_salons_yet")}</div></div>`;
    return;
  }

  document.getElementById("salon-tabs").innerHTML = tabs.map((t) => `
    <button class="salon-tab ${t.id === activeSalonTabId ? "active" : ""}" data-salon-tab="${t.id ?? ""}">
      ${t.salon ? escapeHtml(t.salon.name) : i18n.t("pages.tables.unassigned")} <span class="salon-tab-count">${t.count}</span>
    </button>`).join("");
  document.querySelectorAll("[data-salon-tab]").forEach((btn) => btn.addEventListener("click", () => {
    activeSalonTabId = btn.dataset.salonTab || null;
    renderTablesView();
  }));

  const activeTables = activeSalonTabId === null ? unassigned : tables.filter((t) => t.salon_id === activeSalonTabId);

  document.getElementById("salons-container").innerHTML = `
    <div class="table-grid-admin">
      ${activeTables.map((t) => tableTileHtml(t)).join("") || `<div class="text-muted text-sm">${i18n.t("pages.tables.no_tables_in_salon")}</div>`}
    </div>`;

  wireTableTiles();
}

function tableTileHtml(t) {
  return `<div class="table-tile-admin ${t.status}" data-open-table="${t.id}" draggable="true">
    <button class="tile-menu-btn" data-menu-toggle="${t.id}" draggable="false">⋮</button>
    <div class="tile-menu hidden" id="tile-menu-${t.id}" draggable="false">
      <div class="tile-menu-item" data-edit-table="${t.id}">${i18n.t("pages.tables.edit_table")}</div>
      <div class="tile-menu-item" data-qr="${t.id}" data-token="${t.qr_token}">${i18n.t("pages.tables.show_qr")}</div>
      <div class="tile-menu-item danger" data-del-table="${t.id}">${i18n.t("common.delete")}</div>
    </div>
    <div class="t-label">${escapeHtml(t.label)}</div>
    <div class="t-cap">👥 ${t.capacity} ${i18n.t("pages.tables.capacity_suffix")}</div>
    <span class="badge badge-neutral">${i18n.t("tables." + t.status.toLowerCase())}</span>
  </div>`;
}

function closeAllTileMenus() {
  document.querySelectorAll(".tile-menu").forEach((m) => m.classList.add("hidden"));
}
document.addEventListener("click", closeAllTileMenus);

function wireTableTiles() {
  document.querySelectorAll("[data-menu-toggle]").forEach((btn) => btn.addEventListener("click", (e) => {
    e.stopPropagation();
    const menu = document.getElementById(`tile-menu-${btn.dataset.menuToggle}`);
    const isHidden = menu.classList.contains("hidden");
    closeAllTileMenus();
    if (isHidden) menu.classList.remove("hidden");
  }));
  document.querySelectorAll("[data-edit-table]").forEach((btn) => btn.addEventListener("click", (e) => {
    e.stopPropagation();
    closeAllTileMenus();
    openEditTableModal(btn.dataset.editTable);
  }));
  document.querySelectorAll("[data-qr]").forEach((btn) => btn.addEventListener("click", async (e) => {
    e.stopPropagation();
    const url = buildTableMenuUrl(staff.restaurants?.slug, btn.dataset.token);
    openModal(i18n.t("pages.tables.show_qr"), `<div class="qr-card"><img id="single-qr-img" width="240" height="240" alt="QR"><p class="text-sm text-muted mt-2">${url}</p>
      <button class="btn btn-secondary btn-sm mt-2" id="single-qr-print">${i18n.t("pages.tables.print")}</button></div>`);
    document.getElementById("single-qr-print")?.addEventListener("click", () => window.print());
    buildStyledQrDataUrl(url, currentQrStyle()).then((dataUrl) => {
      const img = document.getElementById("single-qr-img");
      if (img) img.src = dataUrl;
    });
  }));
  document.querySelectorAll("[data-del-table]").forEach((btn) => btn.addEventListener("click", async (e) => {
    e.stopPropagation();
    if (!(await confirmDialog(i18n.t("pages.tables.delete_table_confirm")))) return;
    await deleteTable(btn.dataset.delTable);
    toastSuccess(i18n.t("pages.tables.table_deleted"));
    loadTables();
  }));
  document.querySelectorAll("[data-open-table]").forEach((tile) => tile.addEventListener("click", () => {
    if (tile.dataset.justDragged) { delete tile.dataset.justDragged; return; }
    openTableOrdersModal(tile.dataset.openTable);
  }));
  wireTableDragDrop();
}

// ---- Masada müşteri ne aldı (sipariş görünümü) ----
async function openTableOrdersModal(tableId) {
  const t = tablesCache.find((x) => x.id === tableId);
  if (!t) return;
  openModal(t.label, `<div class="empty-state">${i18n.t("common.loading")}</div>`);

  const [session, orders] = await Promise.all([getOpenSessionForTable(tableId), fetchOrdersForTable(tableId)]);

  const ordersHtml = orders.length ? orders.map((o) => `
    <div class="card mt-2">
      <div class="flex justify-between"><b>#${o.order_number}</b><span class="badge badge-info">${i18n.t("orders." + o.status.toLowerCase())}</span></div>
      <div class="text-sm text-muted mt-1">${o.order_items.map((it) => `${it.quantity}x ${escapeHtml(it.menu_items?.name || it.item_name)}`).join(", ")}</div>
      <div class="text-sm mt-1"><b>${formatCurrency(o.total)}</b></div>
    </div>`).join("") : `<div class="empty-state"><div class="icon">🍽️</div><div>${i18n.t("pages.waiter.no_active_orders")}</div></div>`;

  document.getElementById("modal-body").innerHTML = `
    <div class="flex justify-between mb-2">
      <span class="badge badge-neutral">${i18n.t("tables." + t.status.toLowerCase())}</span>
      ${session ? `<span class="text-muted text-sm">👥 ${session.guest_count} · ${timeAgoMinutes(session.opened_at)}</span>` : ""}
    </div>
    <div id="table-orders-container">${ordersHtml}</div>
    <button class="btn btn-secondary btn-block mt-3" id="modal-edit-table-btn">✏️ ${i18n.t("pages.tables.edit_table")}</button>`;

  document.getElementById("modal-edit-table-btn").addEventListener("click", () => openEditTableModal(tableId));
}

// ---- Sürükle-bırak ile masa sıralama (aynı salon içinde) ----
function wireTableDragDrop() {
  document.querySelectorAll(".table-tile-admin").forEach((tile) => {
    tile.addEventListener("dragstart", () => {
      tile.classList.add("dragging");
    });
    tile.addEventListener("dragover", (e) => {
      e.preventDefault();
      const grid = tile.closest(".table-grid-admin");
      const dragging = grid?.querySelector(".dragging");
      if (!dragging || dragging === tile) return;
      const rect = tile.getBoundingClientRect();
      const before = (e.clientX - rect.left) < rect.width / 2;
      grid.insertBefore(dragging, before ? tile : tile.nextSibling);
    });
    tile.addEventListener("dragend", async () => {
      tile.classList.remove("dragging");
      tile.dataset.justDragged = "1";
      const grid = tile.closest(".table-grid-admin");
      const orderedIds = Array.from(grid.querySelectorAll(".table-tile-admin")).map((el) => el.dataset.openTable);
      try {
        await reorderTables(orderedIds);
        tablesCache.forEach((t) => {
          const idx = orderedIds.indexOf(t.id);
          if (idx !== -1) t.sort_order = idx + 1;
        });
      } catch (err) {
        toastError(err.message);
      }
    });
  });
}

// ---- Masa düzenleme ----
function openEditTableModal(tableId) {
  const t = tablesCache.find((x) => x.id === tableId);
  if (!t) return;
  openModal(i18n.t("pages.tables.edit_table"), `
    <div class="field"><label>${i18n.t("pages.tables.table_name")}</label><input id="edit-table-label" value="${escapeHtml(t.label)}"></div>
    <div class="field mt-2"><label>${i18n.t("pages.tables.select_salon")}</label>
      <select id="edit-table-salon">${salonsCache.map((s) => `<option value="${s.id}" ${s.id === t.salon_id ? "selected" : ""}>${escapeHtml(s.name)}</option>`).join("")}</select>
    </div>
    <div class="field mt-2"><label>${i18n.t("pages.tables.capacity")}</label><input id="edit-table-capacity" type="number" value="${t.capacity}"></div>
    <button class="btn btn-primary btn-block mt-3" id="save-edit-table-btn">${i18n.t("common.save")}</button>`);
  document.getElementById("save-edit-table-btn").addEventListener("click", async () => {
    const salonId = document.getElementById("edit-table-salon").value;
    const salonName = salonsCache.find((s) => s.id === salonId)?.name || "";
    try {
      await updateTable(tableId, {
        label: document.getElementById("edit-table-label").value.trim(),
        salon_id: salonId, area: salonName,
        capacity: Number(document.getElementById("edit-table-capacity").value || 2),
      });
      toastSuccess(i18n.t("pages.tables.table_updated")); closeModal(); loadTables();
    } catch (err) {
      toastError(err.message?.includes("tables_branch_salon_label_key") ? i18n.t("pages.tables.name_taken") : err.message);
    }
  });
}

// ---- Salon ekle/düzenle (garson görünürlüğü ile) ----
async function openSalonModal(existingSalon = null) {
  const allStaff = await fetchStaff(staff.restaurant_id);
  const waiters = allStaff.filter((s) => s.role === "WAITER" && s.is_active);
  const assignedIds = new Set((existingSalon?.salon_staff || []).map((ss) => ss.staff_id));
  const visibleToAll = existingSalon ? existingSalon.visible_to_all : true;

  openModal(existingSalon ? i18n.t("pages.tables.edit_salon") : i18n.t("pages.tables.add_salon"), `
    <div class="field"><label>${i18n.t("pages.tables.salon_name")}</label><input id="salon-name" value="${escapeHtml(existingSalon?.name || "")}" placeholder="${i18n.t("pages.tables.salon_placeholder")}"></div>
    <div class="field mt-3">
      <label class="flex items-center gap-2"><input type="radio" name="salon-vis" value="all" ${visibleToAll ? "checked" : ""}> ${i18n.t("pages.tables.visible_to_all")}</label>
      <label class="flex items-center gap-2 mt-1"><input type="radio" name="salon-vis" value="selected" ${!visibleToAll ? "checked" : ""}> ${i18n.t("pages.tables.visible_to_selected")}</label>
    </div>
    <div class="field mt-2 ${visibleToAll ? "hidden" : ""}" id="waiter-select-field">
      <label>${i18n.t("pages.tables.select_waiters")}</label>
      <div class="waiter-checklist">
        ${waiters.length ? waiters.map((w) => `<label class="flex items-center gap-2"><input type="checkbox" class="waiter-check" value="${w.id}" ${assignedIds.has(w.id) ? "checked" : ""}> ${escapeHtml(w.full_name || w.email || w.id.slice(0, 8))}</label>`).join("")
          : `<span class="text-muted text-sm">${i18n.t("pages.tables.no_waiters_yet")}</span>`}
      </div>
    </div>
    <button class="btn btn-primary btn-block mt-3" id="save-salon-btn">${i18n.t("common.save")}</button>`);

  document.querySelectorAll('input[name="salon-vis"]').forEach((r) => r.addEventListener("change", (e) => {
    document.getElementById("waiter-select-field").classList.toggle("hidden", e.target.value === "all");
  }));

  document.getElementById("save-salon-btn").addEventListener("click", async () => {
    const name = document.getElementById("salon-name").value.trim();
    if (!name) return;
    const isAll = document.querySelector('input[name="salon-vis"]:checked').value === "all";
    const staffIds = Array.from(document.querySelectorAll(".waiter-check:checked")).map((c) => c.value);
    try {
      if (existingSalon) {
        await updateSalon(existingSalon.id, { name, visibleToAll: isAll, staffIds });
        toastSuccess(i18n.t("pages.tables.salon_updated"));
      } else {
        await createSalon({ restaurantId: staff.restaurant_id, branchId: staff.branch_id, name, visibleToAll: isAll, staffIds });
        toastSuccess(i18n.t("pages.tables.salon_created"));
      }
      closeModal(); loadTables();
    } catch (err) {
      toastError(err.message === "SALON_LIMIT_REACHED" ? i18n.t("pages.tables.salon_limit_reached") : err.message);
    }
  });
}
document.getElementById("add-salon-btn").addEventListener("click", () => openSalonModal(null));

// ---- Bölgeleri Düzenle (rename/sil listesi) ----
document.getElementById("manage-salons-btn").addEventListener("click", () => {
  openModal(i18n.t("pages.tables.manage_salons_title"), `
    <div id="manage-salons-list">
      ${salonsCache.map((s) => `<div class="reorder-row">
        <span>${escapeHtml(s.name)} <span class="text-faint text-sm">(${s.visible_to_all ? i18n.t("pages.tables.visible_to_all") : (s.salon_staff || []).length + " 👤"})</span></span>
        <div class="flex gap-1">
          <button class="btn btn-sm btn-secondary" data-edit-salon="${s.id}">${i18n.t("common.edit")}</button>
          <button class="btn btn-sm btn-danger" data-del-salon="${s.id}">${i18n.t("common.delete")}</button>
        </div>
      </div>`).join("") || `<div class="text-muted text-sm">${i18n.t("pages.tables.no_salons_yet")}</div>`}
    </div>`);
  document.querySelectorAll("[data-edit-salon]").forEach((btn) => btn.addEventListener("click", () => {
    const s = salonsCache.find((x) => x.id === btn.dataset.editSalon);
    openSalonModal(s);
  }));
  document.querySelectorAll("[data-del-salon]").forEach((btn) => btn.addEventListener("click", async () => {
    if (!(await confirmDialog(i18n.t("pages.tables.delete_salon_confirm")))) return;
    await deleteSalon(btn.dataset.delSalon);
    toastSuccess(i18n.t("pages.tables.salon_deleted"));
    closeModal(); loadTables();
  }));
});

// ---- Bölgeleri Sırala ----
document.getElementById("reorder-salons-btn").addEventListener("click", () => {
  let order = salonsCache.map((s) => s.id);
  const renderList = () => {
    document.getElementById("reorder-list").innerHTML = order.map((id, idx) => {
      const s = salonsCache.find((x) => x.id === id);
      return `<div class="reorder-row">
        <span>${idx + 1}. ${escapeHtml(s.name)}</span>
        <div class="flex gap-1">
          <button class="btn btn-sm btn-secondary" data-move="${id}:up" ${idx === 0 ? "disabled" : ""} aria-label="${i18n.t('tables.move_up')}">↑</button>
          <button class="btn btn-sm btn-secondary" data-move="${id}:down" ${idx === order.length - 1 ? "disabled" : ""} aria-label="${i18n.t('tables.move_down')}">↓</button>
        </div>
      </div>`;
    }).join("");
    document.querySelectorAll("[data-move]").forEach((btn) => btn.addEventListener("click", () => {
      const [id, dir] = btn.dataset.move.split(":");
      const i = order.indexOf(id);
      const j = dir === "up" ? i - 1 : i + 1;
      if (j < 0 || j >= order.length) return;
      [order[i], order[j]] = [order[j], order[i]];
      renderList();
    }));
  };
  openModal(i18n.t("pages.tables.reorder_salons_title"), `
    <div id="reorder-list"></div>
    <button class="btn btn-primary btn-block mt-3" id="save-reorder-btn">${i18n.t("common.save")}</button>`);
  renderList();
  document.getElementById("save-reorder-btn").addEventListener("click", async () => {
    await reorderSalons(order);
    toastSuccess(i18n.t("pages.tables.salon_updated"));
    closeModal(); loadTables();
  });
});

// ---- Bölge Düzenini Sıfırla ----
document.getElementById("reset-order-btn").addEventListener("click", async () => {
  if (!(await confirmDialog(i18n.t("pages.tables.reset_order_confirm")))) return;
  const orderedByCreation = [...salonsCache].sort((a, b) => new Date(a.created_at) - new Date(b.created_at)).map((s) => s.id);
  await reorderSalons(orderedByCreation);
  toastSuccess(i18n.t("pages.tables.order_reset"));
  loadTables();
});

// Masa etiketi benzersizliği artık salon bazındadır (Migration 0009), bu
// yüzden her salon kendi içinde aynı önekle 1'den numaralandırılabilir.
function suggestNextNumber(salonId, prefix) {
  const p = (prefix || "Masa").trim().toLowerCase();
  let max = 0;
  tablesCache.forEach((t) => {
    if (t.salon_id !== salonId) return;
    const label = String(t.label).trim();
    if (!label.toLowerCase().startsWith(p)) return;
    const m = label.match(/(\d+)\s*$/);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  });
  return max + 1;
}

document.getElementById("add-table-btn").addEventListener("click", () => {
  if (!salonsCache.length) {
    openModal(i18n.t("pages.tables.add_table"), `<p class="text-muted text-sm">${i18n.t("pages.tables.create_salon_first")}</p>`);
    return;
  }
  const renderForm = () => {
    const salonId = document.getElementById("new-table-salon")?.value || (salonsCache.find((s) => s.id === activeSalonTabId)?.id) || salonsCache[0].id;
    const nextNum = suggestNextNumber(salonId, document.getElementById("new-table-label")?.value || i18n.t("pages.tables.table_prefix_default"));
    return `
    <div class="field"><label>${i18n.t("pages.tables.select_salon")}</label>
      <select id="new-table-salon">${salonsCache.map((s) => `<option value="${s.id}" ${s.id === salonId ? "selected" : ""}>${escapeHtml(s.name)}</option>`).join("")}</select>
    </div>
    <div class="field mt-2"><label>${i18n.t("pages.tables.table_name")} (${i18n.t("pages.tables.prefix_hint")})</label><input id="new-table-label" value="${i18n.t("pages.tables.table_prefix_default")}" placeholder="${i18n.t("pages.tables.table_prefix_default")}"></div>
    <div class="grid grid-cols-2 mt-2">
      <div class="field"><label>${i18n.t("pages.tables.quantity")}</label><input id="new-table-qty" type="number" min="1" value="1"></div>
      <div class="field"><label>${i18n.t("pages.tables.start_number")}</label><input id="new-table-start" type="number" value="${nextNum}" disabled style="opacity:.7"></div>
    </div>
    <div class="field mt-2"><label>${i18n.t("pages.tables.capacity")}</label><input id="new-table-capacity" type="number" value="2"></div>
    <p class="text-muted text-sm mt-2" id="bulk-preview"></p>
    <button class="btn btn-primary btn-block mt-3" id="save-table-btn">${i18n.t("common.save")}</button>`;
  };

  openModal(i18n.t("pages.tables.add_table"), renderForm());
  wireTableForm();

  function wireTableForm() {
    const updatePreview = () => {
      const qty = Math.max(1, Number(document.getElementById("new-table-qty").value || 1));
      const start = Number(document.getElementById("new-table-start").value || 1);
      const prefix = document.getElementById("new-table-label").value.trim() || i18n.t("pages.tables.table_prefix_default");
      const preview = document.getElementById("bulk-preview");
      if (qty <= 1) { preview.textContent = ""; return; }
      const labels = Array.from({ length: Math.min(qty, 5) }, (_, i) => `${prefix} ${start + i}`);
      preview.textContent = `${labels.join(", ")}${qty > 5 ? "…" : ""} (${qty} ${i18n.t("pages.tables.tables_word")})`;
    };
    const recomputeStart = () => {
      const salonId = document.getElementById("new-table-salon").value;
      document.getElementById("new-table-start").value = suggestNextNumber(salonId, document.getElementById("new-table-label").value);
    };
    document.getElementById("new-table-qty").addEventListener("input", updatePreview);
    document.getElementById("new-table-label").addEventListener("input", () => { recomputeStart(); updatePreview(); });
    document.getElementById("new-table-salon").addEventListener("change", () => { recomputeStart(); updatePreview(); });
    updatePreview();

    document.getElementById("save-table-btn").addEventListener("click", async () => {
      const btn = document.getElementById("save-table-btn");
      const salonId = document.getElementById("new-table-salon").value;
      const salonName = salonsCache.find((s) => s.id === salonId)?.name || "";
      const prefix = document.getElementById("new-table-label").value.trim() || i18n.t("pages.tables.table_prefix_default");
      const qty = Math.max(1, Number(document.getElementById("new-table-qty").value || 1));
      const start = Number(document.getElementById("new-table-start").value || 1);
      const capacity = Number(document.getElementById("new-table-capacity").value || 2);

      btn.disabled = true;
      try {
        const baseOrder = Math.max(0, ...tablesCache.filter((t) => t.salon_id === salonId).map((t) => t.sort_order || 0));
        for (let i = 0; i < qty; i++) {
          const label = qty === 1 ? prefix : `${prefix} ${start + i}`;
          await createTable({
            restaurant_id: staff.restaurant_id, branch_id: staff.branch_id,
            label, salon_id: salonId, area: salonName, capacity, sort_order: baseOrder + i + 1,
          });
        }
        toastSuccess(qty === 1 ? i18n.t("pages.tables.table_created") : `${qty} ${i18n.t("pages.tables.tables_created_plural")}`);
        closeModal(); loadTables();
      } catch (err) {
        if (err.message?.includes("tables_branch_salon_label_key")) toastError(i18n.t("pages.tables.name_taken"));
        else if (err.message?.includes("TABLE_LIMIT_REACHED")) toastError(i18n.t("pages.tables.table_limit_reached"));
        else toastError(err.message);
      } finally {
        btn.disabled = false;
      }
    });
  }
});

// ---- QR Kod ----
let qrSalonsCache = [], qrTablesCache = [];
let activeQrSalonTabId; // undefined = henüz seçilmedi, null = "salonsuz" sekmesi
let qrStyleCache = null; // { icon, color } — restaurant_settings.qr_style
let qrStyleLoaded = false;

function currentQrStyle() {
  const style = qrStyleCache || { icon: QR_ICON_PRESETS[0], color: QR_COLOR_PRESETS[0].hex };
  return { icon: style.icon, color: style.color || QR_COLOR_PRESETS[0].hex };
}

async function loadQrStyle() {
  if (qrStyleLoaded) return;
  const { data } = await supabase.from("restaurant_settings").select("qr_style").eq("restaurant_id", staff.restaurant_id).maybeSingle();
  qrStyleCache = data?.qr_style || null;
  qrStyleLoaded = true;
}

function renderQrStylePicker() {
  const style = currentQrStyle();
  document.getElementById("qr-icon-picker").innerHTML = QR_ICON_PRESETS.map((icon) => `
    <button type="button" class="qr-icon-btn ${icon === style.icon ? "selected" : ""}" data-qr-icon="${icon}">${icon}</button>
  `).join("");
  document.getElementById("qr-color-picker").innerHTML = QR_COLOR_PRESETS.map((c) => `
    <button type="button" class="qr-color-swatch ${c.hex === style.color ? "selected" : ""}" data-qr-color="${c.hex}" style="background:#${c.hex}" title="${i18n.t(`pages.qr.color_${c.id}`)}"></button>
  `).join("");

  document.querySelectorAll("[data-qr-icon]").forEach((btn) => btn.addEventListener("click", () => {
    qrStyleCache = { ...currentQrStyle(), icon: btn.dataset.qrIcon };
    renderQrStylePicker();
  }));
  document.querySelectorAll("[data-qr-color]").forEach((btn) => btn.addEventListener("click", () => {
    qrStyleCache = { ...currentQrStyle(), color: btn.dataset.qrColor };
    renderQrStylePicker();
  }));
}

document.getElementById("save-qr-style-btn").addEventListener("click", async () => {
  try {
    await supabase.from("restaurant_settings").update({ qr_style: currentQrStyle() }).eq("restaurant_id", staff.restaurant_id);
    toastSuccess(i18n.t("pages.qr.style_saved"));
    renderQrView();
  } catch (err) {
    toastError(err.message);
  }
});

async function loadQr() {
  await loadQrStyle();
  renderQrStylePicker();
  const [salons, tables] = await Promise.all([fetchSalons(staff.branch_id), fetchBranchTables(staff.branch_id)]);
  qrSalonsCache = salons;
  qrTablesCache = tables;
  renderQrView();
}

// Salon sekmesi değiştirmek veriyi DEĞİŞTİRMEZ — ağa gitmeden anında render eder.
function renderQrView() {
  const grid = document.getElementById("qr-grid");
  const tabsEl = document.getElementById("qr-salon-tabs");
  const salons = qrSalonsCache, tables = qrTablesCache;

  if (!tables.length) {
    tabsEl.innerHTML = "";
    grid.innerHTML = `<div class="text-muted">${i18n.t("pages.qr.no_tables_yet")}</div>`;
    return;
  }

  const unassigned = tables.filter((t) => !t.salon_id);
  const tabs = salons.map((s) => ({ id: s.id, name: s.name, count: tables.filter((t) => t.salon_id === s.id).length }));
  if (unassigned.length) tabs.push({ id: null, name: i18n.t("pages.tables.unassigned"), count: unassigned.length });

  if (activeQrSalonTabId === undefined || !tabs.some((t) => t.id === activeQrSalonTabId)) {
    activeQrSalonTabId = tabs.length ? tabs[0].id : undefined;
  }

  tabsEl.innerHTML = tabs.map((t) => `
    <button class="salon-tab ${t.id === activeQrSalonTabId ? "active" : ""}" data-qr-salon-tab="${t.id ?? ""}">
      ${escapeHtml(t.name)} <span class="salon-tab-count">${t.count}</span>
    </button>`).join("");
  tabsEl.querySelectorAll("[data-qr-salon-tab]").forEach((btn) => btn.addEventListener("click", () => {
    activeQrSalonTabId = btn.dataset.qrSalonTab || null;
    renderQrView();
  }));

  const activeTables = activeQrSalonTabId === null ? unassigned : tables.filter((t) => t.salon_id === activeQrSalonTabId);

  grid.innerHTML = activeTables.map((t) => {
    const url = buildTableMenuUrl(staff.restaurants?.slug, t.qr_token);
    return `<div class="card qr-card">
      <img width="240" height="240" alt="QR" data-qr-img="${t.id}">
      <div class="font-semibold mt-2">${escapeHtml(t.label)}</div>
      <p class="qr-link text-sm text-muted mt-2">${escapeHtml(url)}</p>
      <div class="flex gap-2 mt-2">
        <button class="btn btn-sm btn-secondary btn-block" data-copy-qr="${t.id}">${i18n.t("pages.qr.copy_link")}</button>
        <button class="btn btn-sm btn-secondary btn-block" data-download-qr="${t.id}">${i18n.t("pages.qr.download")}</button>
      </div>
    </div>`;
  }).join("") || `<div class="text-muted text-sm">${i18n.t("pages.tables.no_tables_in_salon")}</div>`;

  // Her masanın QR görseli birbirinden bağımsız oluşturulur (stil rozeti
  // dahil) — biri hata verirse diğerlerini etkilemez, sessizce boş kalmak
  // yerine görünür bir hata mesajıyla değiştirilir.
  const style = currentQrStyle();
  activeTables.forEach((t) => {
    const img = grid.querySelector(`[data-qr-img="${t.id}"]`);
    buildStyledQrDataUrl(buildTableMenuUrl(staff.restaurants?.slug, t.qr_token), style)
      .then((dataUrl) => { if (img) img.src = dataUrl; })
      .catch(() => {
        if (!img) return;
        const msg = document.createElement("div");
        msg.className = "text-sm";
        msg.style.color = "var(--danger)";
        msg.textContent = i18n.t("pages.qr.render_failed");
        img.replaceWith(msg);
      });
  });

  // Butonlar HEMEN bağlanır — bir masanın QR görseli yüklenemese bile
  // (ör. geçici ağ sorunu) kopyalama/indirme düğmeleri çalışmaya devam eder.
  grid.querySelectorAll("[data-copy-qr]").forEach((btn) => btn.addEventListener("click", async () => {
    try {
      const t = tables.find((x) => x.id === btn.dataset.copyQr);
      await copyText(buildTableMenuUrl(staff.restaurants?.slug, t.qr_token));
      toastSuccess(i18n.t("pages.qr.link_copied"));
    } catch (err) {
      toastError(err.message);
    }
  }));
  grid.querySelectorAll("[data-download-qr]").forEach((btn) => btn.addEventListener("click", async () => {
    try {
      const t = tables.find((x) => x.id === btn.dataset.downloadQr);
      const dataUrl = await buildStyledQrDataUrl(buildTableMenuUrl(staff.restaurants?.slug, t.qr_token), { ...currentQrStyle(), label: t.label });
      triggerDownload(dataUrl, `qr-${safeFileName(t.label)}.png`);
    } catch (err) {
      toastError(err.message);
    }
  }));
}

// ---- Menu ----
let menuData = { categories: [], items: [] };

// Hazır kategori önerileri — kullanıcı sıfırdan yazmak zorunda kalmasın diye.
// Menü açıldığı andaki dile göre çevrilir (bkz. i18n.t çağrıları aşağıda).
const CATEGORY_PRESET_KEYS = [
  "breakfast", "soups", "appetizers", "salads", "main_dishes", "grills",
  "burgers", "pizzas", "pastas", "seafood", "desserts", "hot_drinks", "cold_drinks", "coffees",
];
function categoryPresets() {
  return CATEGORY_PRESET_KEYS.map((k) => i18n.t(`pages.menu.category_preset_${k}`));
}

async function loadStations() {
  const stations = await fetchStations(staff.restaurant_id).catch(() => []);
  window.__stations = stations;
  document.getElementById("stations-list").innerHTML = stations.map((st) => `
    <div class="flex justify-between items-center mt-1">
      <span>${escapeHtml(st.name)}</span>
      <span class="flex gap-2"><button class="btn btn-ghost btn-sm" data-rename-station="${st.id}">${i18n.t("common.edit")}</button><button class="btn btn-ghost btn-sm" data-delete-station="${st.id}" aria-label="${i18n.t('common.delete')}">✕</button></span>
    </div>`).join("") || `<div class="text-faint text-sm">${i18n.t("flow.no_stations")}</div>`;
  document.querySelectorAll("[data-rename-station]").forEach((b) => b.addEventListener("click", async () => {
    const cur = stations.find((x) => x.id === b.dataset.renameStation);
    const name = await promptDialog(i18n.t("flow.station_name_prompt"), { inputType: "text", defaultValue: cur?.name });
    if (!name) return;
    try { await renameStation(cur.id, name); } catch (err) { toastError(serverErrorMessage(err)); }
    loadStations();
  }));
  document.querySelectorAll("[data-delete-station]").forEach((b) => b.addEventListener("click", async () => {
    if (!(await confirmDialog(i18n.t("flow.station_delete_confirm"), { danger: true }))) return;
    try { await deleteStation(b.dataset.deleteStation); } catch (err) { toastError(serverErrorMessage(err)); }
    loadStations();
  }));
}
document.getElementById("add-station-btn").addEventListener("click", async () => {
  const name = await promptDialog(i18n.t("flow.station_name_prompt"), { inputType: "text" });
  if (!name) return;
  try {
    const branchId = staff.branch_id || (await supabase.from("branches").select("id").eq("restaurant_id", staff.restaurant_id).order("created_at").limit(1).maybeSingle()).data?.id;
    if (!branchId) return toastError(i18n.t("flow.save_failed"));
    await createStation({ restaurantId: staff.restaurant_id, branchId, name });
  } catch (err) { toastError(serverErrorMessage(err)); }
  loadStations();
});

async function loadMenu() {
  loadStations();
  menuData = await fetchAllMenuForManager(staff.restaurant_id);

  const itemsByCategory = new Map(menuData.categories.map((c) => [c.id, []]));
  const uncategorized = [];
  menuData.items.forEach((it) => {
    if (itemsByCategory.has(it.category_id)) itemsByCategory.get(it.category_id).push(it);
    else uncategorized.push(it);
  });

  const itemRow = (it) => `<tr>
      <td>${escapeHtml(it.name)}</td>
      <td>${it.discounted_price != null ? `<span class="text-muted" style="text-decoration:line-through">${formatCurrency(it.price)}</span> <b style="color:var(--danger)">${formatCurrency(it.discounted_price)}</b>` : formatCurrency(it.price)}</td>
      <td><span class="badge ${it.is_available ? "badge-success" : "badge-neutral"}">${it.is_available ? i18n.t("pages.menu.active") : i18n.t("pages.menu.inactive")}</span></td>
      <td>${it.is_popular ? "🔥" : "-"}</td>
      <td class="flex gap-1">
      <button class="btn btn-sm btn-secondary" data-edit-item="${it.id}">${i18n.t("common.edit")}</button>
      <button class="btn btn-sm btn-secondary" data-toggle-item="${it.id}" data-avail="${it.is_available}">${it.is_available ? i18n.t("pages.menu.close_action") : i18n.t("pages.menu.open_action")}</button>
      <button class="btn btn-sm btn-danger" data-del-item="${it.id}">${i18n.t("common.delete")}</button></td>
    </tr>`;

  const catHeaderRow = (name, count, cat) => `<tr class="menu-cat-row">
      <td colspan="5"><div class="flex items-center justify-between">
        <span class="menu-cat-name">${escapeHtml(name)} <span class="text-muted text-sm">(${count} ${i18n.t("pages.menu.item_count_suffix")})</span></span>
        ${cat ? `<span class="flex gap-1">
          <button class="btn btn-sm btn-ghost" data-edit-cat="${cat.id}" title="${i18n.t("common.edit")}">✎</button>
          <button class="btn btn-sm btn-ghost" data-del-cat="${cat.id}" title="${i18n.t("pages.menu.delete_category")}">🗑</button>
        </span>` : ""}
      </div></td>
    </tr>`;

  let rows = "";
  menuData.categories.forEach((cat) => {
    const items = itemsByCategory.get(cat.id) || [];
    rows += catHeaderRow(cat.name, items.length, cat);
    rows += items.length ? items.map(itemRow).join("") : `<tr><td colspan="5" class="text-muted text-sm">${i18n.t("pages.menu.category_empty")}</td></tr>`;
  });
  if (uncategorized.length) {
    rows += catHeaderRow(i18n.t("pages.menu.uncategorized"), uncategorized.length, null);
    rows += uncategorized.map(itemRow).join("");
  }

  document.getElementById("menu-tbody").innerHTML = rows || `<tr><td colspan="5" class="text-muted">${i18n.t("pages.menu.no_items_yet")}</td></tr>`;

  document.querySelectorAll("[data-toggle-item]").forEach((btn) => btn.addEventListener("click", async () => {
    await updateMenuItem(btn.dataset.toggleItem, { is_available: btn.dataset.avail !== "true" });
    loadMenu();
  }));
  document.querySelectorAll("[data-edit-item]").forEach((btn) => btn.addEventListener("click", () => {
    const item = menuData.items.find((x) => x.id === btn.dataset.editItem);
    if (item) openItemModal(item);
  }));
  document.querySelectorAll("[data-del-item]").forEach((btn) => btn.addEventListener("click", async () => {
    if (!(await confirmDialog(i18n.t("pages.menu.delete_item_confirm")))) return;
    await deleteMenuItem(btn.dataset.delItem);
    toastSuccess(i18n.t("pages.menu.item_deleted")); loadMenu();
  }));
  document.querySelectorAll("[data-edit-cat]").forEach((btn) => btn.addEventListener("click", () => {
    const cat = menuData.categories.find((x) => x.id === btn.dataset.editCat);
    if (cat) openCategoryModal(cat);
  }));
  document.querySelectorAll("[data-del-cat]").forEach((btn) => btn.addEventListener("click", async () => {
    if (!(await confirmDialog(i18n.t("pages.menu.delete_category_confirm")))) return;
    try {
      await deleteCategory(btn.dataset.delCat);
      toastSuccess(i18n.t("pages.menu.category_deleted")); loadMenu();
    } catch (err) { toastError(err.message); }
  }));
}

// existing: düzenlenen kategori (yoksa yeni kategori modu).
function openCategoryModal(existing) {
  const isEdit = !!existing;
  openModal(isEdit ? i18n.t("pages.menu.edit_category") : i18n.t("pages.menu.new_category"), `
    <div class="field ${isEdit ? "hidden" : ""}"><label>${i18n.t("pages.menu.category_name")}</label>
      <select id="new-cat-preset">
        ${categoryPresets().map((p) => `<option value="${escapeHtml(p)}">${escapeHtml(p)}</option>`).join("")}
        <option value="__custom__">${i18n.t("pages.menu.category_custom")}</option>
      </select>
    </div>
    <div class="field mt-2 ${isEdit ? "" : "hidden"}" id="new-cat-custom-field"><label>${i18n.t("pages.menu.category_custom_name")}</label><input id="new-cat-name" value="${isEdit ? escapeHtml(existing.name) : ""}" placeholder="${i18n.t("pages.menu.category_custom_placeholder")}"></div>
    <div class="field mt-2">
      <label>${i18n.t("pages.menu.category_image")}</label>
      <input id="cat-image" type="file" accept="image/*">
      <img id="cat-image-preview" class="${existing?.image_url ? "" : "hidden"}" src="${existing?.image_url || ""}" style="width:100%;max-height:140px;object-fit:cover;border-radius:var(--radius-md);margin-top:8px">
    </div>
    <button class="btn btn-primary btn-block mt-3" id="save-cat-btn">${i18n.t("common.save")}</button>`);

  const presetSelect = document.getElementById("new-cat-preset");
  const customField = document.getElementById("new-cat-custom-field");
  presetSelect.addEventListener("change", () => {
    customField.classList.toggle("hidden", presetSelect.value !== "__custom__");
  });

  let catImageBase64 = existing?.image_url || null;
  document.getElementById("cat-image").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      catImageBase64 = await fileToResizedBase64(file);
      const preview = document.getElementById("cat-image-preview");
      preview.src = catImageBase64;
      preview.classList.remove("hidden");
    } catch (err) { toastError(err.message); }
  });

  document.getElementById("save-cat-btn").addEventListener("click", async () => {
    const name = isEdit
      ? document.getElementById("new-cat-name").value
      : (presetSelect.value === "__custom__" ? document.getElementById("new-cat-name").value : presetSelect.value);
    if (!name || !name.trim()) return toastError(i18n.t("pages.menu.category_name_required"));
    try {
      if (isEdit) {
        await updateCategory(existing.id, { name: name.trim(), image_url: catImageBase64 });
        toastSuccess(i18n.t("pages.menu.category_updated"));
      } else {
        await createCategory({ restaurant_id: staff.restaurant_id, branch_id: staff.branch_id, name: name.trim(), image_url: catImageBase64 });
        toastSuccess(i18n.t("pages.menu.category_added"));
      }
      closeModal(); loadMenu();
    } catch (err) { toastError(err.message); }
  });
}
document.getElementById("add-category-btn").addEventListener("click", () => openCategoryModal(null));

// existing: düzenlenen ürün (yoksa yeni ürün modu).
function openItemModal(existing) {
  const isEdit = !!existing;
  const hasDiscount = isEdit && existing.discounted_price != null;
  openModal(isEdit ? i18n.t("pages.menu.edit_item") : i18n.t("pages.menu.new_item"), `
    <div class="field"><label>${i18n.t("pages.menu.category_col")}</label><select id="item-cat">${menuData.categories.map((c) => `<option value="${c.id}" ${isEdit && c.id === existing.category_id ? "selected" : ""}>${escapeHtml(c.name)}</option>`).join("")}</select></div>
    <div class="field mt-2"><label>${i18n.t("pages.menu.item_name")}</label><input id="item-name" value="${isEdit ? escapeHtml(existing.name) : ""}"></div>
    <div class="field mt-2"><label>${i18n.t("pages.menu.description")}</label><textarea id="item-desc">${isEdit ? escapeHtml(existing.description || "") : ""}</textarea></div>
    <div class="field mt-2"><label>${i18n.t("pages.menu.price")}</label><input id="item-price" type="number" step="0.01" value="${isEdit ? existing.price : ""}"></div>
    <label class="flex items-center gap-2 mt-2"><input type="checkbox" id="item-has-discount" ${hasDiscount ? "checked" : ""}> ${i18n.t("pages.menu.has_discount")}</label>
    <div class="field mt-2 ${hasDiscount ? "" : "hidden"}" id="item-discount-field"><label>${i18n.t("pages.menu.discounted_price")}</label><input id="item-discounted-price" type="number" step="0.01" value="${hasDiscount ? existing.discounted_price : ""}"></div>
    <div class="field mt-2">
      <label>${i18n.t("pages.menu.item_image")}</label>
      <input id="item-image" type="file" accept="image/*">
      <img id="item-image-preview" class="${isEdit && existing.image_url ? "" : "hidden"}" src="${existing?.image_url || ""}" style="width:100%;max-height:160px;object-fit:cover;border-radius:var(--radius-md);margin-top:8px">
    </div>
    <label class="flex items-center gap-2 mt-2"><input type="checkbox" id="item-popular" ${isEdit && existing.is_popular ? "checked" : ""}> ${i18n.t("pages.menu.mark_popular")}</label>
    <label class="flex items-center gap-2 mt-2"><input type="checkbox" id="item-kitchen" ${!isEdit || existing.requires_kitchen !== false ? "checked" : ""}> ${i18n.t("pages.menu.requires_kitchen")}</label>
    <p class="text-faint text-sm mt-1">${i18n.t("pages.menu.requires_kitchen_hint")}</p>
    <div class="flex gap-2 mt-2">
      <div class="field" style="flex:1"><label>${i18n.t("flow.station")}</label><select id="item-station"><option value="">${i18n.t("flow.no_station")}</option>${(window.__stations || []).map((st) => `<option value="${st.id}" ${isEdit && existing.station_id === st.id ? "selected" : ""}>${escapeHtml(st.name)}</option>`).join("")}</select></div>
      <div class="field" style="flex:1"><label>${i18n.t("flow.default_course")}</label><select id="item-course">${[1, 2, 3, 4, 5].map((n) => `<option value="${n}" ${(isEdit ? existing.default_course || 1 : 1) === n ? "selected" : ""}>${escapeHtml(i18n.t("flow.course_" + n))}</option>`).join("")}</select></div>
    </div>
    ${isEdit ? `
    <div class="card-title mt-4">${i18n.t("pages.menu.modifiers_title")}</div>
    <p class="text-faint text-sm mt-1">${i18n.t("pages.menu.modifiers_desc")}</p>
    <div id="item-modifiers-list" class="mt-2">${i18n.t("common.loading")}</div>
    <button type="button" class="btn btn-secondary btn-sm mt-2" id="add-modifier-group-btn">+ ${i18n.t("pages.menu.add_modifier_group")}</button>
    <div class="card-title mt-4">${i18n.t("inv.recipe_title")}</div>
    <p class="text-faint text-sm mt-1">${i18n.t("inv.recipe_desc")}</p>
    <div id="item-recipe" class="mt-2">${i18n.t("common.loading")}</div>
    ` : `<p class="text-faint text-sm mt-3">${i18n.t("pages.menu.modifiers_save_first")}</p>`}
    <button class="btn btn-primary btn-block mt-3" id="save-item-btn">${i18n.t("common.save")}</button>`);

  document.getElementById("item-has-discount").addEventListener("change", (e) => {
    document.getElementById("item-discount-field").classList.toggle("hidden", !e.target.checked);
  });

  let itemImageBase64 = existing?.image_url || null;
  document.getElementById("item-image").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      itemImageBase64 = await fileToResizedBase64(file);
      const preview = document.getElementById("item-image-preview");
      preview.src = itemImageBase64;
      preview.classList.remove("hidden");
    } catch (err) { toastError(err.message); }
  });

  document.getElementById("save-item-btn").addEventListener("click", async () => {
    const price = Number(document.getElementById("item-price").value || 0);
    let discountedPrice = null;
    if (document.getElementById("item-has-discount").checked) {
      discountedPrice = Number(document.getElementById("item-discounted-price").value || 0);
      if (!discountedPrice || discountedPrice <= 0) return toastError(i18n.t("pages.menu.discount_price_required"));
      if (discountedPrice >= price) return toastError(i18n.t("pages.menu.discount_must_be_lower"));
    }
    const payload = {
      category_id: document.getElementById("item-cat").value,
      name: document.getElementById("item-name").value, description: document.getElementById("item-desc").value,
      price, discounted_price: discountedPrice, is_popular: document.getElementById("item-popular").checked,
      requires_kitchen: document.getElementById("item-kitchen").checked,
      image_url: itemImageBase64,
      station_id: document.getElementById("item-station").value || null,
      default_course: Number(document.getElementById("item-course").value || 1),
    };
    try {
      if (isEdit) {
        await updateMenuItem(existing.id, payload);
        toastSuccess(i18n.t("pages.menu.item_updated"));
      } else {
        await createMenuItem({ restaurant_id: staff.restaurant_id, branch_id: staff.branch_id, ...payload });
        toastSuccess(i18n.t("pages.menu.item_added"));
      }
      closeModal(); loadMenu();
    } catch (err) { toastError(err.message); }
  });

  if (isEdit) {
    renderRecipeEditor(existing);
    renderModifierGroups(existing.id);
    document.getElementById("add-modifier-group-btn").addEventListener("click", async () => {
      const name = await promptDialog(i18n.t("pages.menu.new_group_name_prompt"), { inputType: "text" });
      if (!name) return;
      try {
        await createMenuItemOption({ menu_item_id: existing.id, name, is_required: false, min_selections: 0, max_selections: 1 });
      } catch (err) { toastError(serverErrorMessage(err)); }
      renderModifierGroups(existing.id);
    });
  }
}

// Reçete düzenleyici: ürünün bir porsiyonunda tüketilen envanter kalemleri. Kaydetme sunucuda atomik + yetkili
// (set_recipe RPC). Maliyet/kâr SUNUCUDA hesaplanır; eksik malzeme maliyeti varsa kâr gösterilmez.
async function renderRecipeEditor(item) {
  const box = document.getElementById("item-recipe");
  if (!box) return;
  let rows, options, cost;
  try {
    [rows, options] = await Promise.all([fetchRecipe(item.id), fetchInventoryOptions(staff.restaurant_id)]);
    cost = await fetchMenuItemCosts(staff.restaurant_id).then((m) => m.get(item.id)).catch(() => null); // can_view_profit yoksa null
  } catch (err) { box.textContent = serverErrorMessage(err); return; }
  rows = rows.map((r) => ({ item: r.inventoryItemId, qty: r.quantity }));
  const unitOf = (id) => options.find((o) => o.id === id)?.unit || "";
  const draw = () => {
    box.innerHTML = `
      ${rows.map((r, i) => `<div class="flex gap-2 mt-1" style="align-items:center">
        <select data-ri="${i}" data-rf="item" style="flex:2" aria-label="${i18n.t("inv.item")}">${options.map((o) => `<option value="${o.id}" ${o.id === r.item ? "selected" : ""}>${escapeHtml(o.name)} (${escapeHtml(o.unit)})</option>`).join("")}</select>
        <input type="number" min="0" step="any" data-ri="${i}" data-rf="qty" value="${r.qty}" style="flex:1" aria-label="${i18n.t("inv.quantity")}"><span class="text-faint text-sm" style="min-width:32px">${escapeHtml(unitOf(r.item))}</span>
        <button type="button" class="btn btn-ghost btn-sm" data-rrm="${i}" aria-label="${i18n.t("inv.remove")}">✕</button></div>`).join("") || `<div class="text-faint text-sm">${i18n.t("inv.no_recipe")}</div>`}
      <div class="flex gap-2 mt-2"><button type="button" class="btn btn-secondary btn-sm" id="recipe-add" ${options.length ? "" : "disabled"}>+ ${i18n.t("inv.add_ingredient")}</button>
        <button type="button" class="btn btn-primary btn-sm" id="recipe-save">${i18n.t("inv.save_recipe")}</button></div>
      ${cost ? (cost.cost_complete
        ? `<div class="text-sm mt-2">${i18n.t("inv.food_cost")}: <b>${formatCurrency(cost.known_cost)}</b> · ${i18n.t("inv.gross_profit")}: <b>${formatCurrency(cost.gross_profit)}</b> · ${i18n.t("inv.margin")}: <b>${cost.margin_pct}%</b></div>`
        : cost.has_recipe ? `<div class="badge badge-warning mt-2">${i18n.t("inv.profit_incomplete").replace("{a}", cost.ingredients_costed).replace("{b}", cost.ingredients)}</div>` : "") : ""}`;
    box.querySelectorAll("[data-rf]").forEach((el) => el.addEventListener("change", () => { rows[el.dataset.ri][el.dataset.rf] = el.value; if (el.dataset.rf === "item") draw(); }));
    box.querySelectorAll("[data-rrm]").forEach((b) => b.addEventListener("click", () => { rows.splice(Number(b.dataset.rrm), 1); draw(); }));
    box.querySelector("#recipe-add").addEventListener("click", () => { rows.push({ item: options[0].id, qty: "" }); draw(); });
    box.querySelector("#recipe-save").addEventListener("click", async (ev) => {
      if (rows.some((r) => !(Number(r.qty) > 0))) return toastError(i18n.t("inv.qty_invalid"));
      if (new Set(rows.map((r) => r.item)).size !== rows.length) return toastError(i18n.t("inv.duplicate_lines"));
      ev.currentTarget.disabled = true;
      try { await saveRecipe(item.id, rows.map((r) => ({ inventoryItemId: r.item, quantity: Number(r.qty) }))); toastSuccess(i18n.t("inv.saved")); renderRecipeEditor(item); }
      catch (err) { ev.currentTarget.disabled = false; toastError(serverErrorMessage(err)); }
    });
  };
  draw();
}

// Bir ürünün modifikatör gruplarını (ör. "Ekmek: Normal / Tam Buğday +20₺")
// listeler; her grubun altında değer ekleme/silme ve grup silme aksiyonları var.
async function renderModifierGroups(menuItemId) {
  const container = document.getElementById("item-modifiers-list");
  if (!container) return;
  const groups = await fetchMenuItemOptions(menuItemId);
  container.innerHTML = groups.map((g) => `
    <div class="card mt-2">
      <div class="flex justify-between items-center">
        <b>${escapeHtml(g.name)}</b>
        <button type="button" class="btn btn-ghost btn-sm" data-delete-group="${g.id}" aria-label="${i18n.t('common.delete')}">✕</button>
      </div>
      <div class="flex gap-2 items-center mt-2" style="flex-wrap:wrap">
        <label class="flex items-center gap-2 text-sm"><input type="checkbox" data-grp-required="${g.id}" ${g.is_required ? "checked" : ""}> ${i18n.t("flow.is_required")}</label>
        <label class="text-sm">${i18n.t("flow.min_sel")} <input type="number" min="0" max="20" style="width:60px" data-grp-min="${g.id}" value="${g.min_selections}"></label>
        <label class="text-sm">${i18n.t("flow.max_sel")} <input type="number" min="1" max="20" style="width:60px" data-grp-max="${g.id}" value="${g.max_selections}"></label>
      </div>
      <div class="mt-2">
        ${g.menu_item_option_values.map((v) => `
          <div class="flex justify-between items-center mt-1">
            <span style="${v.is_available === false ? "opacity:.5;text-decoration:line-through" : ""}">${escapeHtml(v.label)}${v.price_delta ? ` (${v.price_delta > 0 ? "+" : ""}${formatCurrency(v.price_delta)})` : ""}</span>
            <span class="flex items-center gap-2">
              <label class="text-sm flex items-center gap-1"><input type="checkbox" data-value-available="${v.id}" ${v.is_available !== false ? "checked" : ""}> ${i18n.t("flow.available")}</label>
              <button type="button" class="btn btn-ghost btn-sm" data-delete-value="${v.id}" aria-label="${i18n.t('common.delete')}">✕</button>
            </span>
          </div>`).join("") || `<div class="text-faint text-sm">${i18n.t("pages.menu.no_values_yet")}</div>`}
      </div>
      <div class="flex gap-2 mt-2">
        <input type="text" id="new-value-label-${g.id}" placeholder="${i18n.t("pages.menu.value_label_placeholder")}" style="flex:1">
        <input type="number" step="0.01" id="new-value-price-${g.id}" placeholder="+₺" style="width:80px">
        <button type="button" class="btn btn-secondary btn-sm" data-add-value="${g.id}" aria-label="${i18n.t('common.add')}">+</button>
      </div>
    </div>`).join("") || `<div class="text-faint text-sm">${i18n.t("pages.menu.no_modifiers_yet")}</div>`;

  // Grup kuralları (zorunlu / min / max) — tutarsız değer (min > max) kaydedilmez.
  const saveGroupRules = async (gid) => {
    const isReq = container.querySelector(`[data-grp-required="${gid}"]`).checked;
    const min = Math.max(0, Number(container.querySelector(`[data-grp-min="${gid}"]`).value || 0));
    const max = Math.max(1, Number(container.querySelector(`[data-grp-max="${gid}"]`).value || 1));
    if (min > max) { toastError(i18n.t("pages.menu.min_max_label") + ": " + min + " > " + max); return renderModifierGroups(menuItemId); }
    try { await updateMenuItemOption(gid, { is_required: isReq, min_selections: min, max_selections: max }); }
    catch (err) { toastError(serverErrorMessage(err)); }
    renderModifierGroups(menuItemId);
  };
  container.querySelectorAll("[data-grp-required],[data-grp-min],[data-grp-max]").forEach((el) => el.addEventListener("change", () => saveGroupRules(el.dataset.grpRequired || el.dataset.grpMin || el.dataset.grpMax)));
  container.querySelectorAll("[data-value-available]").forEach((el) => el.addEventListener("change", async () => {
    try { await updateMenuItemOptionValue(el.dataset.valueAvailable, { is_available: el.checked }); }
    catch (err) { toastError(serverErrorMessage(err)); }
    renderModifierGroups(menuItemId);
  }));
  container.querySelectorAll("[data-delete-group]").forEach((btn) => btn.addEventListener("click", async () => {
    if (!(await confirmDialog(i18n.t("pages.menu.delete_modifier_group_confirm"), { danger: true }))) return;
    await deleteMenuItemOption(btn.dataset.deleteGroup);
    renderModifierGroups(menuItemId);
  }));
  container.querySelectorAll("[data-delete-value]").forEach((btn) => btn.addEventListener("click", async () => {
    await deleteMenuItemOptionValue(btn.dataset.deleteValue);
    renderModifierGroups(menuItemId);
  }));
  container.querySelectorAll("[data-add-value]").forEach((btn) => btn.addEventListener("click", async () => {
    const gid = btn.dataset.addValue;
    const label = document.getElementById(`new-value-label-${gid}`).value.trim();
    const priceDelta = Number(document.getElementById(`new-value-price-${gid}`).value || 0);
    if (!label) return toastError(i18n.t("pages.menu.value_label_required"));
    await createMenuItemOptionValue({ option_id: gid, label, price_delta: priceDelta });
    renderModifierGroups(menuItemId);
  }));
}
document.getElementById("add-item-btn").addEventListener("click", () => openItemModal(null));

// ---- Inventory (bkz. src/features/inventory/inventoryPanel.js) ----
let inventoryPanel = null;
function loadInventory() {
  inventoryPanel ||= createInventoryPanel({
    root: document.getElementById("inventory-root"), staff,
    ui: { openModal, closeModal, toastSuccess, toastError, confirmDialog, promptDialog },
  });
  return inventoryPanel.load();
}

// ---- Finans: raporlar, giderler, indirimler (bkz. src/features/finance) ----
const financeUi = { openModal, closeModal, toastSuccess, toastError, confirmDialog, promptDialog };
const financePanels = {};
function loadFinance(tab) {
  const make = { report: [createAnalysisPanel, "analysis-root"], marketing: [createMarketingPanel, "marketing-root"], activity: [createActivityPanel, "activity-root"], floor: [createFloorPlanPanel, "floor-root"], reservations: [createComingSoonReservations, "reservations-root"], delivery: [createComingSoonDelivery, "delivery-root"], customers: [createCustomersPanel, "customers-root"], reports: [createReportsPanel, "reports-root"], expenses: [createExpensesPanel, "expenses-root"], discounts: [createDiscountsPanel, "discounts-root"] }[tab];
  financePanels[tab] ||= make[0]({ root: document.getElementById(make[1]), staff, ui: financeUi });
  return financePanels[tab].load();
}

// ---- Staff ----
const ROLE_COLORS = { OWNER: "#D8B24C", ADMIN: "#C7943A", MANAGER: "#5B9BC7", WAITER: "#4FA87A", CASHIER: "#E0813A", KITCHEN: "#E2585A", KOMI: "#8B978E", DRIVER: "#6C7BD9" };
function roleLabel(role) {
  const map = { OWNER: "owner", ADMIN: "owner", MANAGER: "manager", WAITER: "waiter", CASHIER: "cashier", KITCHEN: "kitchen", KOMI: "komi" };
  if (role === "DRIVER") return i18n.t("del.driver_role");
  return i18n.t(`pages.staff.${map[role] || "waiter"}`, role);
}
function initials(name) {
  if (!name) return "?";
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] || "") + (parts[1]?.[0] || "")).toUpperCase() || "?";
}
let staffListCache = [];
async function loadStaffList() {
  staffListCache = await fetchStaff(staff.restaurant_id);
  document.getElementById("staff-list").innerHTML = staffListCache.map((s) => `
    <div class="card staff-card ${s.is_active ? "" : "inactive"}" data-open-staff="${s.id}" style="cursor:pointer">
      <div class="staff-avatar" style="background:${ROLE_COLORS[s.role] || "#8b978e"}">${initials(s.full_name)}</div>
      <div class="staff-info">
        <div class="staff-name">${escapeHtml(s.full_name || i18n.t("pages.staff.unnamed"))}</div>
        <div class="staff-meta">${roleLabel(s.role)} · ${escapeHtml(s.branches?.name || "-")}</div>
      </div>
      <div class="staff-actions">
        ${s.role === "OWNER" ? `<span class="badge badge-neutral">${i18n.t("pages.staff.owner")}</span>` : `
          <button class="btn btn-sm ${s.is_active ? "btn-secondary" : "btn-primary"}" data-toggle-staff="${s.id}" data-active="${s.is_active}">${s.is_active ? i18n.t("pages.staff.deactivate") : i18n.t("pages.staff.activate")}</button>
        `}
      </div>
    </div>`).join("") || `<div class="empty-state"><div class="icon">👥</div><div>${i18n.t("pages.staff.none_yet")}</div></div>`;

  document.querySelectorAll("[data-toggle-staff]").forEach((btn) => btn.addEventListener("click", async (e) => {
    e.stopPropagation();
    await setStaffActive(btn.dataset.toggleStaff, btn.dataset.active !== "true");
    loadStaffList();
  }));
  document.querySelectorAll("[data-open-staff]").forEach((card) => card.addEventListener("click", () => openStaffDetail(card.dataset.openStaff)));
}

const ACTION_KEY_MAP = {
  TABLE_OPENED: "action_table_opened", TABLE_CLOSED: "action_table_closed", ORDER_SERVED: "action_order_served",
  ORDER_CREATED: "action_order_created", CUSTOMER_REQUEST_RESOLVED: "action_customer_request_resolved",
  PAYMENT_RECEIVED: "action_payment_received", ORDERS_CANCELLED: "action_orders_cancelled",
  KITCHEN_ORDER_PREPARING: "action_kitchen_order_preparing", KITCHEN_ORDER_READY: "action_kitchen_order_ready",
  KITCHEN_ORDER_COMPLETED: "action_kitchen_order_completed", STAFF_INVITED: "action_staff_invited",
  STAFF_PASSWORD_RESET: "action_staff_password_reset", PLAN_CHANGED: "action_plan_changed", RESTAURANT_CREATED: "action_restaurant_created",
};

async function openStaffDetail(staffId) {
  const s = staffListCache.find((x) => x.id === staffId);
  if (!s) return;

  openModal(i18n.t("pages.staff.detail_title"), `
    <div class="flex items-center gap-3 mb-3">
      <div class="staff-avatar" style="background:${ROLE_COLORS[s.role] || "#8b978e"};width:48px;height:48px;font-size:17px">${initials(s.full_name)}</div>
      <div>
        <div class="staff-name" style="font-size:16px">${escapeHtml(s.full_name || i18n.t("pages.staff.unnamed"))}</div>
        <div class="staff-meta">${roleLabel(s.role)} · ${escapeHtml(s.branches?.name || "-")}</div>
      </div>
    </div>
    ${s.role !== "OWNER" ? `
    <div class="card mt-2" style="background:var(--bg-subtle)">
      <div class="flex justify-between"><span class="text-muted text-sm">${i18n.t("pages.staff.staff_code_label")}</span><b class="text-sm" style="font-family:monospace;letter-spacing:.08em;font-size:15px">${s.staff_code || "—"}</b></div>
      <div class="flex justify-between mt-1"><span class="text-muted text-sm">${i18n.t("pages.staff.username_label")}</span><b class="text-sm">${escapeHtml(s.email || "-")}</b></div>
    </div>
    ${!s.staff_code ? `
    <div class="field mt-2">
      <label>${i18n.t("pages.staff.assign_code_label")}</label>
      <input id="assign-staff-code" type="text" inputmode="numeric" maxlength="5" placeholder="${i18n.t("pages.staff.staff_code_placeholder")}">
      <p class="text-faint text-sm mt-1" id="assign-staff-code-msg"></p>
    </div>
    <button class="btn btn-secondary btn-block mt-1" id="assign-staff-code-btn">${i18n.t("pages.staff.assign_code_save")}</button>
    ` : ""}
    ` : `
    <div class="flex justify-between mt-2"><span class="text-muted text-sm">${i18n.t("pages.staff.username_label")}</span><b class="text-sm">${escapeHtml(s.email || "-")}</b></div>
    `}
    <div class="flex justify-between mt-1"><span class="text-muted text-sm">${i18n.t("pages.staff.last_seen")}</span><b class="text-sm">${s.last_seen_at ? `${timeAgoMinutes(s.last_seen_at)} ${i18n.t("pages.kitchen.minutes_ago")}` : i18n.t("pages.staff.never_seen")}</b></div>

    ${s.role !== "OWNER" ? `<button class="btn btn-secondary btn-block mt-3" id="reset-pw-btn">🔑 ${i18n.t("pages.staff.reset_password")}</button>
    <p class="text-faint text-sm mt-1">${i18n.t("pages.staff.security_note")}</p>` : ""}

    ${s.role === "KITCHEN" ? `
    <div class="field mt-4"><label>${i18n.t("flow.station_for_kitchen")}</label>
      <select id="staff-station-select"><option value="">—</option>${(window.__stations || []).map((st) => `<option value="${st.id}" ${s.station_id === st.id ? "selected" : ""}>${escapeHtml(st.name)}</option>`).join("")}</select></div>` : ""}

    ${["CASHIER", "WAITER", "KITCHEN", "DRIVER"].includes(s.role) ? `
    <div class="card-title mt-4">${i18n.t("flow.actions_title")}</div>
    <div class="mt-2" id="staff-action-perms">${["can_void_order", "can_refund", "can_apply_discount", "can_manage_discounts", "can_manage_expenses", "can_view_sales", "can_view_profit", "can_manage_inventory"].map((code) => `
      <label class="flex items-center gap-2 mt-1" style="cursor:pointer"><input type="checkbox" data-action-perm="${code}" disabled> <span class="text-sm">${i18n.t("flow.perm_" + code)}</span></label>`).join("")}</div>` : ""}

    ${s.role !== "OWNER" ? `
    <div class="card-title mt-4">${i18n.t("pages.staff.permissions_title")}</div>
    <p class="text-faint text-sm mt-1">${i18n.t("pages.staff.permissions_desc")}</p>
    <div class="mt-2" id="staff-permissions-list">
      ${Object.values(PAGE_KEYS).map((key) => `
        <label class="flex items-center gap-2 mt-1" style="cursor:pointer">
          <input type="checkbox" data-perm-key="${key}" ${(s.allowed_pages || []).includes(key) ? "checked" : ""}>
          <span class="text-sm">${i18n.t(`auth.page_${key.toLowerCase()}`)}</span>
        </label>`).join("")}
    </div>
    <button class="btn btn-secondary btn-block mt-2" id="save-permissions-btn">${i18n.t("pages.staff.permissions_save")}</button>
    ` : ""}

    <div class="card-title mt-4">${i18n.t("pages.staff.recent_activity")}</div>
    <div id="staff-activity-list" class="mt-2">${i18n.t("common.loading")}</div>
  `);

  document.getElementById("assign-staff-code-btn")?.addEventListener("click", async () => {
    const btn = document.getElementById("assign-staff-code-btn");
    const input = document.getElementById("assign-staff-code");
    const msg = document.getElementById("assign-staff-code-msg");
    const code = input.value.trim();
    if (!/^\d{5}$/.test(code)) { msg.textContent = i18n.t("pages.staff.staff_code_invalid"); msg.style.color = "var(--danger)"; return; }
    btn.disabled = true;
    try {
      const available = await isStaffCodeAvailable(code);
      if (!available) { msg.textContent = i18n.t("pages.staff.staff_code_taken"); msg.style.color = "var(--danger)"; return; }
      await updateStaffMember(s.id, { staff_code: code });
      s.staff_code = code;
      const cached = staffListCache.find((x) => x.id === s.id);
      if (cached) cached.staff_code = code;
      toastSuccess(i18n.t("pages.staff.staff_code_saved"));
      openStaffDetail(s.id);
    } catch (err) {
      msg.textContent = err.message; msg.style.color = "var(--danger)";
    } finally {
      btn.disabled = false;
    }
  });
  document.getElementById("assign-staff-code")?.addEventListener("input", (e) => {
    e.target.value = e.target.value.replace(/\D/g, "").slice(0, 5);
    document.getElementById("assign-staff-code-msg").textContent = "";
  });

  document.getElementById("reset-pw-btn")?.addEventListener("click", async () => {
    const newPassword = await promptDialog(i18n.t("pages.staff.new_password_prompt"), { inputType: "text" });
    if (!newPassword) return;
    try {
      await resetStaffPassword({ staffId: s.id, newPassword });
      toastSuccess(i18n.t("pages.staff.password_reset_success"));
    } catch (err) {
      toastError(err.message);
    }
  });

  document.getElementById("staff-station-select")?.addEventListener("change", async (e) => {
    try { await updateStaffMember(s.id, { station_id: e.target.value || null }); s.station_id = e.target.value || null; toastSuccess(i18n.t("pages.staff.permissions_saved")); }
    catch (err) { toastError(serverErrorMessage(err)); }
  });
  if (document.getElementById("staff-action-perms")) {
    fetchStaffPermissionCodes(s.id).then((granted) => {
      document.querySelectorAll("[data-action-perm]").forEach((el) => {
        el.checked = granted.has(el.dataset.actionPerm);
        el.disabled = false;
        el.addEventListener("change", async () => {
          el.disabled = true;
          try { await setStaffPermission(s.id, el.dataset.actionPerm, el.checked); toastSuccess(i18n.t("pages.staff.permissions_saved")); }
          catch (err) { el.checked = !el.checked; toastError(serverErrorMessage(err)); }
          el.disabled = false;
        });
      });
    }).catch((err) => toastError(serverErrorMessage(err)));
  }

  document.getElementById("save-permissions-btn")?.addEventListener("click", async () => {
    const btn = document.getElementById("save-permissions-btn");
    const allowedPages = Array.from(document.querySelectorAll("[data-perm-key]:checked")).map((el) => el.dataset.permKey);
    btn.disabled = true;
    try {
      await updateStaffMember(s.id, { allowed_pages: allowedPages });
      s.allowed_pages = allowedPages;
      const cached = staffListCache.find((x) => x.id === s.id);
      if (cached) cached.allowed_pages = allowedPages;
      toastSuccess(i18n.t("pages.staff.permissions_saved"));
    } catch (err) {
      toastError(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  try {
    const activity = await fetchStaffActivity(s.user_id, staff.restaurant_id);
    document.getElementById("staff-activity-list").innerHTML = activity.length
      ? activity.map((a) => `<div class="flex justify-between mt-1 text-sm">
          <span>${i18n.t(`pages.staff.${ACTION_KEY_MAP[a.action] || ""}`, a.action)}</span>
          <span class="text-faint">${formatDate(a.created_at)} ${formatTime(a.created_at)}</span>
        </div>`).join("")
      : `<div class="text-muted text-sm">${i18n.t("pages.staff.no_activity_yet")}</div>`;
  } catch (err) {
    document.getElementById("staff-activity-list").innerHTML = `<div class="text-muted text-sm">${i18n.t("pages.staff.no_activity_yet")}</div>`;
  }
}
document.getElementById("add-staff-btn").addEventListener("click", () => {
  openModal(i18n.t("pages.staff.modal_title"), `
    <p class="text-sm text-muted">${i18n.t("pages.staff.modal_note")}</p>
    <div class="field mt-3"><label>${i18n.t("pages.staff.full_name")}</label><input id="staff-name" placeholder="${i18n.t("pages.staff.full_name_placeholder")}"></div>
    <div class="field mt-2"><label>${i18n.t("pages.staff.username_label")}</label><input id="staff-username" type="text" placeholder="${i18n.t("pages.staff.username_placeholder")}"></div>
    <div class="field mt-2"><label>${i18n.t("auth.password")}</label><input id="staff-password" type="text" placeholder="${i18n.t("auth.min_password_placeholder")}" minlength="6"></div>
    <div class="field mt-2">
      <label>${i18n.t("pages.staff.staff_code_label")}</label>
      <div class="flex gap-2">
        <input id="staff-code" type="text" inputmode="numeric" maxlength="5" placeholder="${i18n.t("pages.staff.staff_code_placeholder")}" style="flex:1">
        <button type="button" class="btn btn-secondary btn-sm" id="staff-code-generate-btn">🎲</button>
      </div>
      <p class="text-faint text-sm mt-1" id="staff-code-msg"></p>
    </div>
    <div class="field mt-2"><label>${i18n.t("pages.staff.role")}</label>
      <select id="staff-role">
        <option value="WAITER">${i18n.t("pages.staff.waiter")}</option>
        <option value="KOMI">${i18n.t("pages.staff.komi")}</option>
        <option value="CASHIER">${i18n.t("pages.staff.cashier")}</option>
        <option value="KITCHEN">${i18n.t("pages.staff.kitchen")}</option>
        <option value="DRIVER">${i18n.t("del.driver_role")}</option>
        <option value="MANAGER">${i18n.t("pages.staff.manager")}</option>
      </select>
    </div>
    <button class="btn btn-primary btn-block mt-3" id="save-staff-btn">${i18n.t("pages.staff.create_button")}</button>`);

  const codeInput = document.getElementById("staff-code");
  const codeMsg = document.getElementById("staff-code-msg");
  let codeCheckTimer;
  codeInput.addEventListener("input", (e) => {
    e.target.value = e.target.value.replace(/\D/g, "").slice(0, 5);
    codeMsg.textContent = "";
    clearTimeout(codeCheckTimer);
    if (e.target.value.length !== 5) return;
    codeCheckTimer = setTimeout(async () => {
      const available = await isStaffCodeAvailable(e.target.value).catch(() => true);
      codeMsg.textContent = available ? i18n.t("pages.staff.staff_code_ok") : i18n.t("pages.staff.staff_code_taken");
      codeMsg.style.color = available ? "var(--success)" : "var(--danger)";
    }, 350);
  });
  document.getElementById("staff-code-generate-btn").addEventListener("click", async () => {
    let candidate, available;
    do {
      candidate = generateStaffCode();
      available = await isStaffCodeAvailable(candidate).catch(() => false);
    } while (!available);
    codeInput.value = candidate;
    codeMsg.textContent = i18n.t("pages.staff.staff_code_ok");
    codeMsg.style.color = "var(--success)";
  });

  document.getElementById("save-staff-btn").addEventListener("click", async () => {
    const btn = document.getElementById("save-staff-btn");
    const username = document.getElementById("staff-username").value.trim();
    const password = document.getElementById("staff-password").value;
    const staffCode = codeInput.value.trim();
    if (!username || !password) return toastError(i18n.t("pages.staff.username_password_required"));
    if (password.length < 6) return toastError(i18n.t("pages.staff.password_min"));
    if (!/^\d{5}$/.test(staffCode)) return toastError(i18n.t("pages.staff.staff_code_invalid"));
    btn.disabled = true; btn.textContent = i18n.t("pages.staff.creating");
    try {
      const available = await isStaffCodeAvailable(staffCode);
      if (!available) { toastError(i18n.t("pages.staff.staff_code_taken")); return; }
      await inviteStaffMember({
        username, password, staffCode,
        fullName: document.getElementById("staff-name").value.trim(),
        role: document.getElementById("staff-role").value,
        branchId: staff.branch_id,
      });
      toastSuccess(i18n.t("pages.staff.created_success"));
      closeModal(); loadStaffList();
    } catch (err) {
      toastError(err.message?.includes("STAFF_LIMIT_REACHED") ? i18n.t("pages.staff.staff_limit_reached") : err.message);
    } finally {
      btn.disabled = false; btn.textContent = i18n.t("pages.staff.create_button");
    }
  });
});

// ---- AI Manager Assistant ----
let mgrConvId = null;
const mgrHistory = [];
document.getElementById("mgr-ai-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = document.getElementById("mgr-ai-input");
  const message = input.value.trim();
  if (!message) return;
  input.value = "";
  const box = document.getElementById("mgr-ai-messages");
  box.insertAdjacentHTML("beforeend", `<div class="ai-chat-msg user">${escapeHtml(message)}</div>`);
  const loadingId = "loading-" + Date.now();
  box.insertAdjacentHTML("beforeend", `<div class="ai-chat-msg assistant" id="${loadingId}">${i18n.t("pages.ai_manager.thinking")}</div>`);
  box.scrollTop = box.scrollHeight;
  try {
    const res = await askManagerAssistant({ restaurantId: staff.restaurant_id, branchId: staff.branch_id, message, conversationId: mgrConvId, history: mgrHistory.slice(-10) });
    mgrConvId = res.conversationId;
    mgrHistory.push({ role: "user", content: message }, { role: "assistant", content: res.reply });
    const el = document.getElementById(loadingId);
    el.textContent = res.reply;
    // Şeffaflık: cevabın hangi rapor verilerine dayandığı + doğrulanamayan rakam uyarısı
    if (res.sources?.length) el.insertAdjacentHTML("beforeend", `<div class="text-muted text-sm mt-2">${escapeHtml(i18n.t("pages.ai_manager.sources"))}: ${res.sources.map((x) => escapeHtml(x.title || `${x.tool}${x.range ? ` (${x.range})` : ""}`)).join(" · ")}</div>`);
    if (res.verified === false) el.insertAdjacentHTML("beforeend", `<div class="text-sm mt-1" style="color:var(--warning,#b7791f)">⚠ ${escapeHtml(i18n.t("pages.ai_manager.unverified"))}</div>`);
  } catch (err) {
    document.getElementById(loadingId).textContent = `${i18n.t("pages.ai_manager.error_prefix")}: ${serverErrorMessage(err)}`;
  }
  box.scrollTop = box.scrollHeight;
});

function loadTabData(tab) {
  if (tab === "dashboard") { loadDashboard(); commandCenter.load(); }
  if (tab === "tables") loadTables();
  if (tab === "qr") loadQr();
  if (tab === "menu") loadMenu();
  if (tab === "inventory") loadInventory();
  if (["report", "reports", "expenses", "discounts", "floor", "reservations", "delivery", "customers", "activity", "marketing"].includes(tab)) loadFinance(tab);
  if (tab === "staff") loadStaffList();
}

// ---- Operasyon katmanı: komuta merkezi, bildirimler, komut paleti, plan özelliklerine göre menü ----
function goTab(tab) { document.querySelector(`.nav-item[data-tab="${tab}"]`)?.click(); }
const commandCenter = createCommandCenter({ root: document.getElementById("command-center-root"), staff, onNavigate: goTab });
const NOTIF_TAB = { TABLE_NEEDS_WAITER: "floor", BILL_REQUESTED: "floor", TABLE_NEEDS_HELP: "floor", ORDER_READY: "floor", ONLINE_ORDER_NEW: "delivery", DELIVERY_ASSIGNED: "delivery", PAYMENT_COMPLETED: "reports", LOW_STOCK: "inventory", OUT_OF_STOCK: "inventory", RESERVATION_ARRIVING: "reservations" };
createNotificationCenter({ staff, mount: document.getElementById("nc-mount"), onNavigate: (n) => goTab(NOTIF_TAB[n.type] || "dashboard"), pollReservations: true });
const paletteCommands = [
  ...[...document.querySelectorAll(".nav-item[data-tab]")].map((el) => ({ id: `go-${el.dataset.tab}`, label: el.textContent.trim(), hint: i18n.t("pal.go"), run: () => el.click() })),
  { id: "add-product", label: i18n.t("pal.add_product"), run: () => { goTab("menu"); setTimeout(() => document.getElementById("add-item-btn")?.click(), 400); } },
  { id: "new-reservation", label: i18n.t("pal.new_reservation"), run: () => { goTab("reservations"); setTimeout(() => document.getElementById("rs-add")?.click(), 700); } },
  { id: "settings", label: i18n.t("pal.open_settings"), run: () => { window.location.href = "settings.html"; } },
];
const palette = createCommandPalette({ staff, commands: paletteCommands, navigate: (tab) => goTab(tab) });
document.getElementById("palette-btn").addEventListener("click", () => palette.open());
loadFeatures(staff.restaurant_id).then((f) => {
  // Sadece görünürlük: sunucu her zaman ayrıca zorlar (has_feature). Kapalı özelliğin menüsü gizlenir.
  if (!f.has("reservations")) document.querySelector('.nav-item[data-tab="reservations"]')?.classList.add("hidden");
  if (!f.has("online_ordering")) document.querySelector('.nav-item[data-tab="delivery"]')?.classList.add("hidden");
  if (!f.has("customer_push")) document.querySelector('.nav-item[data-tab="marketing"]')?.classList.add("hidden");
}).catch(() => {});
commandCenter.load();

await loadDashboard();
