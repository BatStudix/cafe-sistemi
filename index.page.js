  import { getCurrentStaff, getSession } from "./src/services/auth.js";
  import { i18n, initLanguageSwitcher } from "./src/i18n/i18n.js";
  import { formatPlanPrice } from "./src/utils/currency.js";

  /* Hero'daki tek planlı hareket: adisyon mutfaktan hazıra geçer (dile duyarlı). */
  if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    setTimeout(() => {
      const chip = document.getElementById("mg-status");
      const text = document.getElementById("mg-status-text");
      const t4 = document.getElementById("mg-t4");
      if (!chip || !text || !t4) return;
      chip.classList.add("is-ready");
      text.setAttribute("data-i18n", "demo.status_ready");
      text.textContent = i18n.t("demo.status_ready");
      t4.classList.remove("is-busy");
      t4.classList.add("is-ready");
      const t4span = t4.querySelector("span");
      t4span.setAttribute("data-i18n", "demo.status_ready");
      t4span.textContent = i18n.t("demo.status_ready");
    }, 2200);
  }

  // ---- Tema (açık/koyu) — tüm sitede ortak localStorage anahtarı kullanılır ----
  // İlk ziyarette: kayıtlı tercih yoksa sistem temasını takip eder (kaydetmeden).
  // Kullanıcı butona bastığı an tercih localStorage'a kaydedilir ve o andan sonra sabitlenir.
  const THEME_KEY = "bc_theme";
  function renderTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    const btn = document.getElementById("theme-toggle-btn");
    if (btn) btn.textContent = theme === "dark" ? "☀️" : "🌙";
  }
  const savedTheme = localStorage.getItem(THEME_KEY);
  const systemMedia = window.matchMedia("(prefers-color-scheme: light)");
  renderTheme(savedTheme || (systemMedia.matches ? "light" : "dark"));
  if (!savedTheme) {
    // Kullanıcı henüz manuel seçim yapmadıysa, sistem teması değiştikçe takip etmeye devam et.
    systemMedia.addEventListener("change", (e) => {
      if (!localStorage.getItem(THEME_KEY)) renderTheme(e.matches ? "light" : "dark");
    });
  }
  document.getElementById("theme-toggle-btn").addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    renderTheme(next);
    localStorage.setItem(THEME_KEY, next);
  });

  const PLAN_PRICES_USD = { starter: 9, pro: 19 };

  async function renderPrices() {
    for (const [plan, usd] of Object.entries(PLAN_PRICES_USD)) {
      const el = document.getElementById(`price-${plan}`);
      if (el) el.textContent = await formatPlanPrice(usd, i18n.locale);
    }
  }

  await i18n.init();
  await renderPrices();
  initLanguageSwitcher(() => renderPrices());

  // Zaten oturum açmış kullanıcıyı sessizce map.html'e yönlendir (orada
  // Müdür/Personel seçimini yapar) — bkz. pages/map.html.
  try {
    const session = await getSession();
    if (session) {
      const staff = await getCurrentStaff();
      window.location.href = staff ? "pages/map.html" : "pages/onboarding.html";
    }
  } catch { /* oturum yoksa landing page gösterilmeye devam eder */ }
