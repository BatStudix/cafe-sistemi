import { fetchTableByQr } from "../src/services/tables.js";
import { fetchPublicMenu } from "../src/services/menu.js";
import { sendCustomerRequest } from "../src/services/requests.js";
import { submitCustomerOrder, fetchOrderByToken } from "../src/services/orders.js";
import { createCart, validateModifiers } from "../src/utils/cart.js";
import { serverErrorMessage } from "../src/utils/serverErrors.js";
import { askMenuAssistant, fetchMenuItemsByIds, AI_ENABLED } from "../src/services/ai.js";
import { fetchUpsell } from "../src/services/upsell.js";
import { getPublicRestaurant } from "../src/services/publicOrdering.js";
import { recordScan, syncCustomerDevice, enableCustomerPush, disableCustomerPush, pushSupport } from "../src/services/customerPush.js";
import { snoozeAsk, isSnoozed } from "../src/utils/visitor.js";
import { toastError, toastSuccess } from "../src/utils/toast.js";
import { formatCurrency, debounce, escapeHtml } from "../src/utils/format.js";
import { i18n, cycleLocale } from "../src/i18n/i18n.js";
import { toggleTheme, initThemeToggle } from "../src/utils/theme.js";
import { parseQrTokenFromUrl } from "../src/utils/qrcode.js";
import { SEND_PUSH_NOTIFICATION_FUNCTION_URL, SUPABASE_ANON_KEY } from "../src/supabase/client.js";

/* ---- SVG ikon seti (emoji yerine — ölçeklenir, tema rengini alır) ------- */
const ICON = {
  sun:  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.1 5.1l1.4 1.4M17.5 17.5l1.4 1.4M18.9 5.1l-1.4 1.4M6.5 17.5l-1.4 1.4"/></svg>`,
  moon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M20 14.5A8.5 8.5 0 019.5 4a8.5 8.5 0 1010.5 10.5z"/></svg>`,
  dish: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 15h18M4.5 15a7.5 7.5 0 0115 0M12 4.5v3"/><path d="M2.5 18.5h19"/></svg>`,
  search: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>`,
};

/* ---- Tema / dil düğmeleri ---------------------------------------------- */
initThemeToggle({ floating: false });
function syncThemeButtons() {
  const html = (localStorage.getItem("bc_theme") === "dark") ? ICON.sun : ICON.moon;
  document.getElementById("theme-toggle-inline").innerHTML = html;
  document.getElementById("theme-toggle-browse").innerHTML = html;
}
syncThemeButtons();
[document.getElementById("theme-toggle-inline"), document.getElementById("theme-toggle-browse")].forEach((btn) => {
  btn.addEventListener("click", () => { toggleTheme(); syncThemeButtons(); });
});

await i18n.init();
const LOCALE_NAMES = { tr: "Türkçe", en: "English", ar: "العربية" };
function syncLangButtons() {
  const code = (i18n.locale || "tr").slice(0, 2).toUpperCase();
  document.getElementById("lang-toggle-browse").textContent = code;
  document.getElementById("lang-pill-label").textContent = LOCALE_NAMES[i18n.locale] || code;
}
syncLangButtons();
[document.getElementById("lang-pill-welcome"), document.getElementById("lang-toggle-browse")].forEach((btn) => {
  btn.addEventListener("click", async () => { await cycleLocale(); syncLangButtons(); });
});

// Bu menü şu an SADECE görüntüleme + AI asistanı + "garson çağır" içindir: sepet, "sepete ekle" ve "hesap iste" kapalıdır.
// Sipariş garsonla verilir. Yeniden açmak için true yapın (sunucu tarafı sipariş RPC'leri ve sepet kodu yerinde durur).
const CUSTOMER_ORDERING = false;
const qrToken = parseQrTokenFromUrl();
// Bildirimden ("seni özledik") gelen ziyaretçi masa kodu olmadan ?r=<slug> ile açar: yalnızca GÖZATMA modu (garson çağır/AI yok).
const browseSlug = (new URLSearchParams(location.search).get("r") || "").toLowerCase();
const BROWSE = !qrToken && /^[a-z0-9-]{1,80}$/.test(browseSlug);
let table, restaurant, categories = [], items = [];
let currentConversationId = null;
let activeCategoryId = null;

/* ---- Ekran gezinme ------------------------------------------------------ */
function showScreen(id) {
  document.querySelectorAll(".screen").forEach((el) => el.classList.add("hidden"));
  document.getElementById(id).classList.remove("hidden");
  const chromeVisible = id !== "screen-welcome";
  document.getElementById("bottom-bar").classList.toggle("hidden", !chromeVisible || BROWSE);
  document.getElementById("ai-fab").classList.toggle("hidden", !chromeVisible || !AI_ENABLED || BROWSE);
  window.scrollTo(0, 0);
  if (typeof renderCartButton === "function") renderCartButton();
}

/* ---- Yükleme iskeleti (yerleşim kaymasını önler) ------------------------ */
function skeletonHtml(rows = 4) {
  return `<div class="lx-skeleton">` + Array.from({ length: rows }).map(() => `
    <div class="lx-sk-row">
      <div class="lx-sk-box"></div>
      <div style="flex:1;display:flex;flex-direction:column;gap:10px;padding-top:6px">
        <div class="lx-sk-line" style="width:58%"></div>
        <div class="lx-sk-line" style="width:92%;height:9px"></div>
        <div class="lx-sk-line" style="width:38%;height:9px"></div>
      </div>
    </div>`).join("") + `</div>`;
}
document.getElementById("category-grid").innerHTML = skeletonHtml(2);

async function boot() {
  if (BROWSE) {
    try {
      const pub = await getPublicRestaurant(browseSlug);
      if (!pub) throw new Error("NOT_FOUND");
      restaurant = { name: pub.name, logo_url: pub.logo_url, default_currency: pub.currency };
      const nameEl = document.getElementById("restaurant-name-welcome");
      nameEl.removeAttribute("data-i18n"); nameEl.textContent = restaurant.name;
      document.getElementById("restaurant-name-browse").textContent = restaurant.name;
      document.getElementById("logo-initial").textContent = restaurant.name?.[0] || "B";
      if (restaurant.logo_url) document.getElementById("welcome-logo-frame").innerHTML = `<img data-fb="logo" src="${restaurant.logo_url}" alt="${escapeHtml(restaurant.name || "")} logo">`;
      wireImages(document.getElementById("welcome-logo-frame"));
      const menu = await fetchPublicMenu(pub.id);
      categories = menu.categories; items = menu.items;
      renderCategoryGrid();
    } catch (err) {
      console.error(err);
      document.getElementById("restaurant-name-welcome").textContent = i18n.t("menu.invalid_link");
      document.getElementById("category-grid").innerHTML = "";
    }
    return;
  }
  if (!qrToken) {
    document.getElementById("restaurant-name-welcome").textContent = i18n.t("menu.invalid_link");
    document.getElementById("category-grid").innerHTML = "";
    return;
  }
  try {
    table = await fetchTableByQr(qrToken);
    restaurant = table.restaurants;
    const nameEl = document.getElementById("restaurant-name-welcome");
    nameEl.removeAttribute("data-i18n"); // aksi halde dil değişince i18n.apply() ismi tekrar "Yükleniyor..."a çevirir
    nameEl.textContent = restaurant.name;
    document.getElementById("restaurant-name-browse").textContent = restaurant.name;
    document.getElementById("logo-initial").textContent = restaurant.name?.[0] || "B";
    if (restaurant.logo_url) {
      document.getElementById("welcome-logo-frame").innerHTML =
        `<img data-fb="logo" src="${restaurant.logo_url}" alt="${escapeHtml(restaurant.name || "")} logo">`;
    }
    wireImages(document.getElementById("welcome-logo-frame"));
    document.getElementById("table-label-welcome").textContent =
      [table.label, table.area].filter(Boolean).join(" · ");

    const menu = await fetchPublicMenu(table.restaurant_id);
    categories = menu.categories;
    items = menu.items;
    renderCategoryGrid();
    pushReady = initCustomerPush();           // ziyaret kaydı/cihaz eşitleme — menüyü asla engellemez
  } catch (err) {
    console.error(err);
    document.getElementById("category-grid").innerHTML = "";
    toastError(i18n.t("menu.load_failed"));
  }
}

/* ---- Müşteri bildirimleri (yeniden etkileşim) ---------------------------------------------------------------
   Sıra: okutma sayacı (kimliksiz) → kayıtlı cihaz varsa ziyaret bildirimi → uygun anda "yumuşak" onay kartı → "Evet" ise tarayıcı izni.
   Reddedilirse/desteklenmezse hiçbir şey bozulmaz; kart 30 gün tekrar gösterilmez. */
let pushCtx = null, pushArmed = false, pushCardDone = false, pushReady = null;
const $push = (id) => document.getElementById(id);
function setPushStatus(on) { $push("push-status").classList.toggle("hidden", !on); }
function hidePushCard() { $push("push-card").classList.add("hidden"); document.body.classList.remove("push-card-open"); }
async function initCustomerPush() {
  if (!qrToken || !table) return;
  try {
    const cacheKey = `servio_scan_${qrToken}`; let scan = null;
    try { scan = JSON.parse(sessionStorage.getItem(cacheKey) || "null"); } catch { /* yok say */ }
    if (!scan) { scan = await recordScan(qrToken); try { if (scan) sessionStorage.setItem(cacheKey, JSON.stringify(scan)); } catch { /* yok say */ } }   // oturum başına bir sayım
    pushCtx = { qrToken, restaurantId: table.restaurant_id, enabled: !!scan?.push_enabled };
    const state = await syncCustomerDevice(pushCtx);
    setPushStatus(state === "active" && pushCtx.enabled);
    if (pushCtx.enabled && state !== "active" && pushSupport().iosNeedsInstall) { pushArmed = true; setTimeout(() => maybeAskPush("timer"), 25000); }   // yalnızca iPhone: 'Ana Ekrana ekle' ipucu kartı (diğerlerinde izin "Menüye git" düğmesinde sorulur)
  } catch (err) { console.warn("customer push init", err); }
}
/** Değerli bir etkileşimden sonra (garson çağırma, ürün detayı) ya da 25 sn sonra bir kez sorar. */
function maybeAskPush() {
  if (!pushArmed || pushCardDone || !pushCtx?.enabled || isSnoozed() || $push("push-card").classList.contains("hidden") === false) return;
  const { supported, iosNeedsInstall, permission } = pushSupport();
  if (permission === "denied" || (!supported && !iosNeedsInstall)) return;
  pushCardDone = true;
  const ios = iosNeedsInstall && !supported;
  $push("push-card-body").textContent = ios ? i18n.t("push.ios_hint") : i18n.t("push.card_body");
  $push("push-yes-btn").textContent = ios ? i18n.t("push.ios_ok") : i18n.t("push.yes");
  $push("push-later-btn").classList.toggle("hidden", ios);
  $push("push-yes-btn").onclick = async () => {
    if (ios) { snoozeAsk(30); hidePushCard(); return; }
    $push("push-yes-btn").disabled = true;
    try { await enableCustomerPush(pushCtx); toastSuccess(i18n.t("push.enabled")); setPushStatus(true); }
    catch (err) {
      const m = String(err?.message || err);
      if (m === "DENIED") { snoozeAsk(30); toastError(i18n.t("push.denied")); }
      else if (m === "UNSUPPORTED" || m === "IOS_INSTALL") toastError(i18n.t("push.unsupported"));
      else toastError(i18n.t("push.failed"));
    }
    $push("push-yes-btn").disabled = false; hidePushCard();
  };
  $push("push-later-btn").onclick = () => { snoozeAsk(30); hidePushCard(); };
  $push("push-card").classList.remove("hidden"); document.body.classList.add("push-card-open");
}
$push("push-off-btn").addEventListener("click", async () => {
  if (!pushCtx) return;
  try { await disableCustomerPush(pushCtx); setPushStatus(false); toastSuccess(i18n.t("push.disabled")); } catch { toastError(i18n.t("push.failed")); }
});

document.getElementById("go-to-menu-btn").addEventListener("click", () => { showScreen("screen-categories"); askPushOnMenuEntry(); });
/** "Menüye git" dokunuşu = kullanıcı hareketi: tarayıcının kendi izin penceresi doğrudan açılır (ara kart yok). Reddederse/kapatırsa 30 gün tekrar sorulmaz; menü asla engellenmez. */
async function askPushOnMenuEntry() {
  try {
    await Promise.race([pushReady, new Promise((r) => setTimeout(r, 1500))]);                       // dokunuş etkisi (~5 sn) içinde kal
    const { supported, permission } = pushSupport();
    if (!pushCtx?.enabled || !supported || permission !== "default" || isSnoozed() || !$push("push-status").classList.contains("hidden")) return;
    try { await enableCustomerPush(pushCtx); setPushStatus(true); }
    catch (err) { if (String(err?.message || err) === "DENIED" || Notification.permission === "default") snoozeAsk(30); }
  } catch { /* bildirim isteğe bağlı: sessizce geç */ }
}
document.getElementById("back-to-welcome-btn").addEventListener("click", () => showScreen("screen-welcome"));
document.getElementById("back-to-categories-btn").addEventListener("click", () => showScreen("screen-categories"));

/* ---- Fiyat & ürün kartı ------------------------------------------------- */
function priceHtml(item) {
  const cur = restaurant?.default_currency;
  if (item.discounted_price != null && item.discounted_price < item.price) {
    return `<span class="item-price item-price--old">${formatCurrency(item.price, cur)}</span>
      <span class="item-price">${formatCurrency(item.discounted_price, cur)}</span>`;
  }
  return `<span class="item-price">${formatCurrency(item.price, cur)}</span>`;
}

function itemCardHtml(item, idx = 0) {
  const thumb = item.image_url
    ? `<img class="item-thumb" data-fb="icon" src="${item.image_url}" alt="${escapeHtml(item.name)}" loading="lazy" decoding="async">`
    : `<div class="item-thumb" aria-hidden="true">${ICON.dish}</div>`;
  const discounted = item.discounted_price != null && item.discounted_price < item.price;
  const tags = [
    item.is_popular ? `<span class="lx-tag">${i18n.t("menu.popular")}</span>` : "",
    discounted ? `<span class="lx-tag lx-tag--danger">%${Math.round((1 - item.discounted_price / item.price) * 100)}</span>` : "",
  ].join("");

  return `<div class="item-card lx-reveal" style="--i:${idx}" data-item-id="${item.id}" role="button" tabindex="0">
    ${thumb}
    <div class="item-info">
      <div class="item-headline">
        <span class="item-name">${escapeHtml(item.name)}</span>
        <span class="item-leader" aria-hidden="true"></span>
        <span class="lx-num">${priceHtml(item)}</span>
      </div>
      ${item.description ? `<div class="item-desc">${escapeHtml(item.description)}</div>` : ""}
      ${tags ? `<div class="lx-tags">${tags}</div>` : ""}
    </div>
  </div>`;
}

/* ---- Kırık görsel koruması: menü veritabanlarında sık görülür --------- */
function wireImages(root = document) {
  root.querySelectorAll("img[data-fb]:not([data-fb-wired])").forEach((img) => {
    img.dataset.fbWired = "1";
    img.addEventListener("error", () => {
      const mode = img.dataset.fb;
      if (mode === "banner") {
        img.classList.add("hidden");
        document.getElementById("category-banner").classList.add("is-empty");
      } else if (mode === "hide") {
        img.remove();
      } else if (mode === "logo") {
        const f = document.getElementById("welcome-logo-frame");
        f.innerHTML = `<div class="hero-logo" id="logo-initial">${escapeHtml(restaurant?.name?.[0] || "B")}</div>`;
      } else {
        const ph = document.createElement("div");
        ph.className = img.className;
        ph.setAttribute("aria-hidden", "true");
        ph.innerHTML = ICON.dish;
        img.replaceWith(ph);
      }
    }, { once: true });
  });
}

function wireItemCards(root = document) {
  wireImages(root);
  root.querySelectorAll(".item-card").forEach((card) => {
    const open = () => openItemSheet(card.dataset.itemId);
    card.addEventListener("click", open);
    card.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); }
    });
  });
}

function emptyStateHtml() {
  return `<div class="empty-state">${ICON.search}<div>${i18n.t("common.empty")}</div></div>`;
}

/* ---- Ekran 2: kategori ızgarası + öne çıkanlar --------------------------- */
function renderCategoryGrid() {
  const popularSection = document.getElementById("popular-section");
  const popularItems = items.filter((i) => i.is_popular);
  if (popularItems.length) {
    popularSection.classList.remove("hidden");
    document.getElementById("popular-items").innerHTML = popularItems.map(itemCardHtml).join("");
    wireItemCards(popularSection);
  } else {
    popularSection.classList.add("hidden");
  }

  let n = 0;
  document.getElementById("category-grid").innerHTML = categories.map((cat) => {
    const count = items.filter((i) => i.category_id === cat.id).length;
    if (!count) return "";
    n += 1;
    const img = cat.image_url
      ? `<img class="category-tile-img" data-fb="icon" src="${cat.image_url}" alt="${escapeHtml(cat.name)}" loading="lazy" decoding="async">`
      : `<div class="category-tile-img" aria-hidden="true">${ICON.dish}</div>`;
    return `<div class="category-tile lx-reveal" style="--i:${n}" data-cat="${cat.id}" role="button" tabindex="0" aria-label="${escapeHtml(cat.name)}">
      ${img}
      <div class="category-tile-body">
        <span class="category-tile-index">${String(n).padStart(2, "0")}</span>
        <span class="category-tile-name">${escapeHtml(cat.name)}</span>
        <span class="category-tile-count lx-num">&middot; ${count} &middot;</span>
      </div>
    </div>`;
  }).join("") || `<div class="empty-state" style="grid-column:1/-1">${ICON.search}<div>${i18n.t("common.empty")}</div></div>`;

  wireImages(document.getElementById("category-grid"));
  document.querySelectorAll("[data-cat]").forEach((tile) => {
    const go = () => openCategory(tile.dataset.cat);
    tile.addEventListener("click", go);
    tile.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); }
    });
  });
}

document.getElementById("see-all-link").addEventListener("click", (e) => {
  e.preventDefault();
  openCategory("all");
});

/* ---- Ekran 3: kategori detayı ------------------------------------------- */
function openCategory(catId) {
  activeCategoryId = catId;
  const banner = document.getElementById("category-banner-img");
  const bannerWrap = document.getElementById("category-banner");
  const setBanner = (url) => {
    if (url) {
      banner.src = url; banner.classList.remove("hidden"); bannerWrap.classList.remove("is-empty");
    } else {
      banner.classList.add("hidden"); bannerWrap.classList.add("is-empty");
    }
  };

  if (catId === "all") {
    document.getElementById("category-title").textContent = i18n.t("menu.all_items");
    setBanner(null);
  } else {
    const cat = categories.find((c) => c.id === catId);
    document.getElementById("category-title").textContent = cat?.name || "";
    setBanner(cat?.image_url);
  }
  wireImages(document.getElementById("category-banner"));
  renderCategoryItems();
  showScreen("screen-category");
}

function renderCategoryItems() {
  const list = activeCategoryId === "all" ? items : items.filter((i) => i.category_id === activeCategoryId);
  const el = document.getElementById("category-items");
  el.innerHTML = list.map(itemCardHtml).join("") || emptyStateHtml();
  wireItemCards(el);
}

/* ---- Arama -------------------------------------------------------------- */
const searchInput = document.getElementById("search-input");
const searchWrap = document.getElementById("search-wrap");

function runSearch(term) {
  const resultsWrap = document.getElementById("search-results-wrap");
  const browseWrap = document.getElementById("categories-browse");
  searchWrap.classList.toggle("is-filled", !!term);
  if (!term) {
    resultsWrap.classList.add("hidden");
    browseWrap.classList.remove("hidden");
    return;
  }
  browseWrap.classList.add("hidden");
  resultsWrap.classList.remove("hidden");
  const filtered = items.filter((i) =>
    i.name.toLowerCase().includes(term) || (i.description || "").toLowerCase().includes(term)
  );
  const list = document.getElementById("search-results-list");
  list.innerHTML = filtered.map(itemCardHtml).join("") || emptyStateHtml();
  wireItemCards(list);
}

searchInput.addEventListener("input", debounce((e) => runSearch(e.target.value.trim().toLowerCase()), 250));
document.getElementById("search-clear").addEventListener("click", () => {
  searchInput.value = ""; runSearch(""); searchInput.focus();
});

/* ---- Ürün detayı -------------------------------------------------------- */
function unitPriceOf(item) {
  return item.discounted_price != null && item.discounted_price < item.price ? Number(item.discounted_price) : Number(item.price);
}

function modifierGroupsHtml(item) {
  return (item.menu_item_options || []).slice().sort((a, b) => a.sort_order - b.sort_order).map((g) => {
    const values = (g.menu_item_option_values || []).filter((v) => v.is_available !== false).sort((a, b) => a.sort_order - b.sort_order);
    if (!values.length) return "";
    const min = Math.max(g.min_selections || 0, g.is_required ? 1 : 0);
    const hint = g.max_selections === 1 ? (min ? i18n.t("flow.choose_exactly") : "")
      : min ? i18n.t("flow.choose_between").replace("{min}", min).replace("{max}", g.max_selections)
      : i18n.t("flow.choose_up_to").replace("{n}", g.max_selections);
    return `<fieldset class="lx-meta" data-group="${g.id}" style="border:0;padding:0;margin:18px 0 0">
      <legend class="lx-meta-label">${escapeHtml(g.name)} · ${min ? i18n.t("flow.required") : i18n.t("flow.optional")}${hint ? ` · ${hint}` : ""}</legend>
      ${values.map((v) => `<label style="display:flex;gap:10px;align-items:center;padding:8px 0;cursor:pointer">
        <input type="${g.max_selections > 1 ? "checkbox" : "radio"}" name="grp-${g.id}" value="${v.id}" data-label="${escapeHtml(v.label)}" data-delta="${Number(v.price_delta || 0)}">
        <span style="flex:1">${escapeHtml(v.label)}</span>
        ${Number(v.price_delta) ? `<span class="lx-num">${Number(v.price_delta) > 0 ? "+" : ""}${formatCurrency(v.price_delta, restaurant?.default_currency)}</span>` : ""}
      </label>`).join("")}
    </fieldset>`;
  }).join("");
}

/** Sipariş kapalıyken seçenek grupları yalnızca bilgi olarak (salt okunur) gösterilir. */
function modifierInfoHtml(item) {
  return (item.menu_item_options || []).slice().sort((a, b) => a.sort_order - b.sort_order).map((g) => {
    const values = (g.menu_item_option_values || []).filter((v) => v.is_available !== false).sort((a, b) => a.sort_order - b.sort_order);
    if (!values.length) return "";
    return `<div class="lx-meta"><div class="lx-meta-label">${escapeHtml(g.name)}</div><div class="lx-meta-value">${values.map((v) => `${escapeHtml(v.label)}${Number(v.price_delta) ? ` (${Number(v.price_delta) > 0 ? "+" : ""}${formatCurrency(v.price_delta, restaurant?.default_currency)})` : ""}`).join(" · ")}</div></div>`;
  }).join("");
}

function openItemSheet(itemId) {
  const item = items.find((i) => i.id === itemId);
  if (!item) return;
  const cur = restaurant?.default_currency;

  document.getElementById("item-sheet-content").innerHTML = `
    <div class="sheet-handle"></div>
    ${item.image_url ? `<img class="lx-sheet-img" data-fb="hide" src="${item.image_url}" alt="${escapeHtml(item.name)}">` : ""}
    <h2 class="lx-sheet-title">${escapeHtml(item.name)}</h2>
    ${item.description ? `<p class="lx-sheet-desc">${escapeHtml(item.description)}</p>` : ""}
    <div class="lx-sheet-price lx-num">${priceHtml(item)}</div>
    ${item.ingredients?.length ? `<div class="lx-meta"><div class="lx-meta-label">${i18n.t("menu.ingredients")}</div><div class="lx-meta-value">${escapeHtml(item.ingredients.join(" · "))}</div></div>` : ""}
    ${item.allergens?.length ? `<div class="lx-meta"><div class="lx-meta-label">${i18n.t("menu.allergens")}</div><div class="lx-meta-value">${escapeHtml(item.allergens.join(" · "))}</div></div>` : ""}
    ${CUSTOMER_ORDERING ? modifierGroupsHtml(item) : modifierInfoHtml(item)}
    ${CUSTOMER_ORDERING ? `<div class="lx-meta" style="margin-top:18px"><label class="lx-meta-label" for="item-note">${i18n.t("flow.item_note")}</label>
      <input type="text" id="item-note" maxlength="200" style="width:100%"></div>
    <div style="display:flex;align-items:center;gap:12px;margin-top:22px">
      <div style="display:flex;align-items:center;gap:10px">
        <button class="lx-btn lx-btn--ghost" type="button" id="qty-minus" aria-label="−" style="min-width:44px">−</button>
        <span id="qty-val" class="lx-num" style="min-width:24px;text-align:center">1</span>
        <button class="lx-btn lx-btn--ghost" type="button" id="qty-plus" aria-label="+" style="min-width:44px">+</button>
      </div>
      <button class="lx-btn lx-btn--brass" type="button" id="add-to-cart-btn" style="flex:1;justify-content:space-between"><span>${i18n.t("flow.add_to_cart")}</span><span id="add-total" class="lx-num"></span></button>
    </div>` : ""}
    <button class="lx-btn lx-btn--ghost" style="width:100%;margin-top:14px" id="close-item-sheet-btn">${i18n.t("common.close")}</button>
  `;
  const root = document.getElementById("item-sheet-content");
  wireImages(root);
  let qty = 1;
  const selected = () => Array.from(root.querySelectorAll("input[data-label]:checked")).map((el) => ({ optionValueId: el.value, label: el.dataset.label, priceDelta: Number(el.dataset.delta) }));
  const refresh = () => {
    const delta = selected().reduce((s, m) => s + m.priceDelta, 0);
    root.querySelector("#qty-val").textContent = qty;
    root.querySelector("#add-total").textContent = formatCurrency(Math.max(0, unitPriceOf(item) + delta) * qty, cur);
  };
  if (CUSTOMER_ORDERING) root.addEventListener("change", refresh);
  if (CUSTOMER_ORDERING) root.querySelector("#qty-minus").onclick = () => { qty = Math.max(1, qty - 1); refresh(); };
  if (CUSTOMER_ORDERING) root.querySelector("#qty-plus").onclick = () => { qty = Math.min(99, qty + 1); refresh(); };
  if (CUSTOMER_ORDERING) root.querySelector("#add-to-cart-btn").onclick = () => {
    if (!table) return toastError(i18n.t("flow.table_needed"));
    const mods = selected();
    const check = validateModifiers(item.menu_item_options, mods.map((m) => m.optionValueId));
    if (!check.ok) {
      const g = check.group;
      toastError(`${g.name}: ${check.reason === "required" ? i18n.t("srverr.MODIFIER_REQUIRED") : i18n.t("srverr.MODIFIER_MAX_EXCEEDED")}`);
      root.querySelector(`[data-group="${g.id}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
      return;
    }
    cart.add({ menuItemId: item.id, name: item.name, unitPrice: unitPriceOf(item), quantity: qty, note: root.querySelector("#item-note").value, modifiers: mods });
    closeSheet("item-sheet-overlay");
    renderCartButton();
    toastSuccess(`${item.name} ✓`);
  };
  root.querySelector("#close-item-sheet-btn").onclick = () => closeSheet("item-sheet-overlay");
  if (CUSTOMER_ORDERING) refresh();
  document.getElementById("item-sheet-overlay").classList.remove("hidden");
}

/* ---- Sepet + sipariş + takip -------------------------------------------- */
let cart = createCart("servio_cart_" + (qrToken || "none"));
let cartRequestId = crypto.randomUUID(); // aynı sepet tekrar gönderilirse sunucu aynı siparişi döndürür
let trackTimer = null;
const ORDER_KEY = "servio_order_" + (qrToken || "none");
const loadTracked = () => { try { return JSON.parse(localStorage.getItem(ORDER_KEY) || "null"); } catch { return null; } };
const saveTracked = (v) => { try { v ? localStorage.setItem(ORDER_KEY, JSON.stringify(v)) : localStorage.removeItem(ORDER_KEY); } catch {} };

function renderCartButton() {
  const btn = document.getElementById("cart-btn");
  if (!CUSTOMER_ORDERING) { btn.classList.add("hidden"); return; }
  const n = cart.count();
  const tracked = loadTracked();
  btn.classList.toggle("hidden", !(n || tracked) || document.getElementById("screen-welcome").classList.contains("hidden") === false);
  document.getElementById("cart-btn-label").textContent = n ? `${i18n.t("flow.cart")} · ${n} ${i18n.t("flow.items")}` : i18n.t("flow.track_order");
  document.getElementById("cart-btn-total").textContent = n ? formatCurrency(cart.subtotal(), restaurant?.default_currency) : "";
}

function openCartSheet() {
  clearInterval(trackTimer);
  const cur = restaurant?.default_currency;
  const root = document.getElementById("cart-sheet-content");
  if (!cart.count()) { renderTracking(root); document.getElementById("cart-sheet-overlay").classList.remove("hidden"); return; }
  root.innerHTML = `
    <div class="sheet-handle"></div>
    <h2 class="lx-sheet-title">${i18n.t("flow.your_order")}</h2>
    ${cart.lines.map((l) => `<div style="display:flex;gap:10px;align-items:flex-start;padding:12px 0;border-bottom:1px solid var(--lux-line)">
      <div style="flex:1">
        <div>${escapeHtml(l.name)}</div>
        ${l.modifiers.length ? `<div class="lx-meta-value" style="font-size:12px">${l.modifiers.map((m) => escapeHtml(m.label)).join(" · ")}</div>` : ""}
        ${l.note ? `<div class="lx-meta-value" style="font-size:12px">📝 ${escapeHtml(l.note)}</div>` : ""}
        <div style="display:flex;gap:8px;align-items:center;margin-top:8px">
          <button class="lx-btn lx-btn--ghost" type="button" data-dec="${l.key}" aria-label="−" style="min-width:40px;padding:6px">−</button>
          <span class="lx-num">${l.quantity}</span>
          <button class="lx-btn lx-btn--ghost" type="button" data-inc="${l.key}" aria-label="+" style="min-width:40px;padding:6px">+</button>
          <button class="lx-btn lx-btn--ghost" type="button" data-rm="${l.key}" style="padding:6px 10px">${i18n.t("flow.remove")}</button>
        </div>
      </div>
      <div class="lx-num">${formatCurrency(cart.lineTotal(l), cur)}</div>
    </div>`).join("")}
    <div id="upsell-box"></div>
    <div style="display:flex;justify-content:space-between;margin-top:16px"><b>${i18n.t("flow.total")}</b><b class="lx-num">${formatCurrency(cart.subtotal(), cur)}</b></div>
    <div class="lx-meta-value" style="font-size:12px;margin-top:4px">${i18n.t("flow.tax_note")}</div>
    <div class="lx-meta" style="margin-top:14px"><label class="lx-meta-label" for="order-note">${i18n.t("flow.order_note")}</label><input type="text" id="order-note" maxlength="300" style="width:100%"></div>
    <button class="lx-btn lx-btn--brass" style="width:100%;margin-top:18px" id="place-order-btn">${i18n.t("flow.place_order")}</button>
    <button class="lx-btn lx-btn--ghost" style="width:100%;margin-top:10px" id="close-cart-btn">${i18n.t("flow.close")}</button>`;
  root.querySelectorAll("[data-inc]").forEach((b) => b.onclick = () => { const l = cart.lines.find((x) => x.key === b.dataset.inc); cart.setQuantity(l.key, l.quantity + 1); cartRequestId = crypto.randomUUID(); openCartSheet(); renderCartButton(); });
  root.querySelectorAll("[data-dec]").forEach((b) => b.onclick = () => { const l = cart.lines.find((x) => x.key === b.dataset.dec); cart.setQuantity(l.key, l.quantity - 1); cartRequestId = crypto.randomUUID(); openCartSheet(); renderCartButton(); });
  root.querySelectorAll("[data-rm]").forEach((b) => b.onclick = () => { cart.remove(b.dataset.rm); cartRequestId = crypto.randomUUID(); openCartSheet(); renderCartButton(); });
  root.querySelector("#close-cart-btn").onclick = () => closeSheet("cart-sheet-overlay");
  loadUpsell(root);
  root.querySelector("#place-order-btn").onclick = async (ev) => {
    const btn = ev.currentTarget;
    btn.disabled = true; btn.textContent = i18n.t("flow.placing");
    try {
      const res = await submitCustomerOrder({ tableId: table.id, cartItems: cart.lines, notes: root.querySelector("#order-note").value, clientRequestId: cartRequestId });
      saveTracked({ id: res.id, token: res.access_token, number: res.order_number });
      cart.clear(); cartRequestId = crypto.randomUUID();
      toastSuccess(i18n.t("flow.order_placed"));
      renderCartButton();
      renderTracking(root);
    } catch (err) {
      btn.disabled = false; btn.textContent = i18n.t("flow.place_order");
      toastError(serverErrorMessage(err)); // sepet korunur — kullanıcı düzeltip tekrar deneyebilir
    }
  };
  document.getElementById("cart-sheet-overlay").classList.remove("hidden");
}

// "Siparişinizi tamamlayın": gerçek sipariş verisinden birlikte sık alınanlar; AI değil, hata olursa sessizce gizlenir.
async function loadUpsell(root) {
  const box = root.querySelector("#upsell-box");
  if (!box || !qrToken) return;
  const ids = [...new Set(cart.lines.map((l) => l.menuItemId))];
  const suggestions = await fetchUpsell(qrToken, ids, 3);
  if (!root.contains(box)) return;                                     // sepet bu arada yeniden çizildiyse eski sonucu atla
  const list = suggestions.map((x) => items.find((i) => i.id === x.id)).filter(Boolean);
  if (!list.length) { box.remove(); return; }
  box.innerHTML = `<div class="lx-meta" style="margin-top:14px"><div class="lx-meta-label">${i18n.t("upsell.title")}</div>
    ${list.map((it) => `<button type="button" class="lx-btn lx-btn--ghost" data-upsell="${it.id}" style="width:100%;justify-content:space-between;margin-top:8px"><span>+ ${escapeHtml(it.name)}</span><span class="lx-num">${formatCurrency(unitPriceOf(it), restaurant?.default_currency)}</span></button>`).join("")}</div>`;
  box.querySelectorAll("[data-upsell]").forEach((b) => b.onclick = () => { closeSheet("cart-sheet-overlay"); openItemSheet(b.dataset.upsell); });
}

async function renderTracking(root) {
  const tracked = loadTracked();
  if (!tracked) { closeSheet("cart-sheet-overlay"); return; }
  const paint = (o) => {
    root.innerHTML = `<div class="sheet-handle"></div>
      <h2 class="lx-sheet-title">${i18n.t("flow.order_number")} #${o.order_number}</h2>
      <div class="lx-sheet-price">${i18n.t("flow.order_status")}: <b>${escapeHtml(i18n.t("orders." + String(o.status).toLowerCase()))}</b></div>
      ${(o.order_items || []).map((it) => `<div style="padding:8px 0;border-bottom:1px solid var(--lux-line)">${it.quantity}× ${escapeHtml(it.menu_items?.name || "")}
        ${it.modifiers?.length ? `<div class="lx-meta-value" style="font-size:12px">${it.modifiers.map(escapeHtml).join(" · ")}</div>` : ""}</div>`).join("")}
      <button class="lx-btn lx-btn--brass" style="width:100%;margin-top:18px" id="new-order-btn">${i18n.t("flow.new_order")}</button>
      <button class="lx-btn lx-btn--ghost" style="width:100%;margin-top:10px" id="close-cart-btn">${i18n.t("flow.close")}</button>`;
    root.querySelector("#close-cart-btn").onclick = () => { clearInterval(trackTimer); closeSheet("cart-sheet-overlay"); };
    root.querySelector("#new-order-btn").onclick = () => { clearInterval(trackTimer); closeSheet("cart-sheet-overlay"); };
  };
  const load = async () => {
    try {
      const o = await fetchOrderByToken(tracked.id, tracked.token);
      if (!o) { saveTracked(null); clearInterval(trackTimer); renderCartButton(); closeSheet("cart-sheet-overlay"); return; }
      paint(o);
      if (["PAID", "CLOSED", "CANCELLED", "VOIDED", "REFUNDED"].includes(o.status)) { clearInterval(trackTimer); saveTracked(null); renderCartButton(); }
    } catch (err) { console.warn("Takip güncellenemedi:", err.message); }
  };
  root.innerHTML = `<div class="sheet-handle"></div><div class="empty-state">${i18n.t("common.loading")}</div>`;
  await load();
  clearInterval(trackTimer);
  trackTimer = setInterval(() => { if (document.hidden) return; load(); }, 8000); // polling: anon rolü realtime'a abone olamaz (RLS)
}

if (CUSTOMER_ORDERING) document.getElementById("cart-btn").addEventListener("click", openCartSheet);
document.getElementById("cart-sheet-overlay").addEventListener("click", (e) => { if (e.target.id === "cart-sheet-overlay") { clearInterval(trackTimer); closeSheet("cart-sheet-overlay"); } });

function closeSheet(id) { document.getElementById(id).classList.add("hidden"); }

document.getElementById("item-sheet-overlay").addEventListener("click", (e) => { if (e.target.id === "item-sheet-overlay") closeSheet("item-sheet-overlay"); });
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  closeSheet("item-sheet-overlay"); closeSheet("ai-sheet-overlay"); closeSheet("cart-sheet-overlay"); clearInterval(trackTimer);
});

/* ---- Müşteri istekleri --------------------------------------------------- */
async function fireRequest(type, labelKey) {
  try {
    await sendCustomerRequest({ restaurantId: table.restaurant_id, branchId: table.branch_id, tableId: table.id, type });
    toastSuccess(`${i18n.t(labelKey)} ${i18n.t("menu.request_sent")}`);
    notifyStaffPush(type);
    setTimeout(() => maybeAskPush("interaction"), 1200);          // garson çağırdıktan sonra: bildirim önermek için doğal an
  } catch (err) {
    toastError(String(err?.message || "").includes("REQUEST_COOLDOWN") ? i18n.t("srverr.REQUEST_COOLDOWN") : err.message);
  }
}

// Garsonun telefonu kapalı/uygulama arka planda olsa bile bildirim gitsin diye
// Edge Function'ı tetikler. Push gönderimi başarısız olursa müşteri akışını
// (yukarıdaki toast) hiçbir şekilde bozmamalı — bu yüzden ayrı try/catch.
async function notifyStaffPush(type) {
  try {
    await fetch(SEND_PUSH_NOTIFICATION_FUNCTION_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${SUPABASE_ANON_KEY}`,
        apikey: SUPABASE_ANON_KEY,
      },
      body: JSON.stringify({ branchId: table.branch_id, tableId: table.id, type }),   // metni sunucu üretir (masa etiketi DB'den); istemci metni artık gönderilmez
    });
  } catch (err) {
    console.warn("push notification failed", err);
  }
}
document.getElementById("call-waiter-btn").addEventListener("click", () => fireRequest("CALL_WAITER", "menu.call_waiter_label"));
if (CUSTOMER_ORDERING) document.getElementById("request-bill-btn").addEventListener("click", () => fireRequest("REQUEST_BILL", "menu.request_bill_label"));
else document.getElementById("request-bill-btn").remove();                       // "hesap iste" düğmesi kaldırıldı

/* ---- AI asistan ---------------------------------------------------------- */
document.getElementById("ai-fab").addEventListener("click", () => document.getElementById("ai-sheet-overlay").classList.remove("hidden"));
document.getElementById("close-ai-btn").addEventListener("click", () => closeSheet("ai-sheet-overlay"));
document.getElementById("ai-sheet-overlay").addEventListener("click", (e) => { if (e.target.id === "ai-sheet-overlay") closeSheet("ai-sheet-overlay"); });

const SUGGESTIONS = [1, 2, 3, 4, 5].map((n) => i18n.t(`menu.ai_suggestion_${n}`));
document.getElementById("ai-suggestions").innerHTML = SUGGESTIONS.map((s) => `<div class="ai-suggest-chip">${s}</div>`).join("");
document.querySelectorAll(".ai-suggest-chip").forEach((chip) => chip.addEventListener("click", () => sendAiMessage(chip.textContent)));

document.getElementById("ai-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = document.getElementById("ai-input");
  if (!input.value.trim()) return;
  sendAiMessage(input.value.trim());
  input.value = "";
});

function appendAiMessage(text, role) {
  const el = document.createElement("div");
  el.className = `ai-msg ${role}`;
  el.textContent = text;
  document.getElementById("ai-messages").appendChild(el);
  return el;
}

const aiHistory = [];
let lastRecIds = [];
async function sendAiMessage(message) {
  appendAiMessage(message, "user");
  const loadingEl = appendAiMessage("…", "assistant");
  document.getElementById("ai-messages").scrollTop = 999999;
  try {
    const res = await askMenuAssistant({ qrToken, message, conversationId: currentConversationId, history: aiHistory.slice(-10), lastIds: lastRecIds, cart: cart.lines.map((l) => ({ id: l.menuItemId, quantity: l.quantity })) });
    currentConversationId = res.conversationId;
    aiHistory.push({ role: "user", content: message }, { role: "assistant", content: res.reply });
    if (res.recommendedItemIds?.length) lastRecIds = res.recommendedItemIds.slice(0, 3);
    loadingEl.textContent = res.reply;
    if (res.recommendedItemIds?.length) {
      const recItems = await fetchMenuItemsByIds(res.recommendedItemIds);
      const wrap = document.createElement("div");
      recItems.forEach((it) => {
        const card = document.createElement("div");
        card.className = "ai-rec-card";
        card.innerHTML = `<div class="item-thumb" style="width:52px;height:52px">${ICON.dish}</div>
          <div style="flex:1">
            <div class="item-name" style="font-size:17px">${escapeHtml(it.name)}</div>
            <div class="item-price lx-num" style="margin-top:2px">${formatCurrency(it.price, restaurant.default_currency)}</div>
          </div>`;
        card.addEventListener("click", () => { closeSheet("ai-sheet-overlay"); openItemSheet(it.id); });
        wrap.appendChild(card);
      });
      document.getElementById("ai-messages").appendChild(wrap);
    }
  } catch (err) {
    loadingEl.textContent = err.retryAfter ? i18n.t("srverr.AI_WAIT").replace("{min}", Math.max(1, Math.ceil(err.retryAfter / 60))) : `${i18n.t("menu.ai_error_prefix")} ${serverErrorMessage(err)}`;
  }
  document.getElementById("ai-messages").scrollTop = 999999;
}

boot();
