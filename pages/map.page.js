  import { getSession, getCurrentStaff } from "../src/services/auth.js";
  import { i18n, initLanguageSwitcher } from "../src/i18n/i18n.js";
  import { resolveRestaurantSlug } from "../src/utils/staffAuth.js";
  const MANAGER_ROLES = ["OWNER", "MANAGER", "ADMIN"];

  resolveRestaurantSlug(); // ?r=<slug> varsa bu cihaza kalıcı olarak kaydeder

  const THEME_KEY = "bc_theme";
  function renderTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    const btn = document.getElementById("theme-toggle-btn");
    if (btn) btn.textContent = theme === "dark" ? "☀️" : "🌙";
  }
  const savedTheme = localStorage.getItem(THEME_KEY);
  const systemMedia = window.matchMedia("(prefers-color-scheme: light)");
  renderTheme(savedTheme || (systemMedia.matches ? "light" : "dark"));
  document.getElementById("theme-toggle-btn").addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    renderTheme(next);
    localStorage.setItem(THEME_KEY, next);
  });

  await i18n.init();
  initLanguageSwitcher();

  // ---- Müdür mü Personel mi? ----
  // Müdür: bu cihazda zaten oturum açmış olan (login.html'de giriş yapan)
  // hesapla doğrudan panele gider. Personel: personal.html'e gider — orada
  // oturum yoksa kendi kullanıcı adı/şifre giriş ekranı zaten var (bkz.
  // personal.html'deki p-login-overlay), burada tekrar sormaya gerek yok.
  document.getElementById("role-choice-manager").addEventListener("click", () => {
    window.location.href = "mudur.html";
  });
  document.getElementById("role-choice-staff").addEventListener("click", () => {
    window.location.href = "personal.html";
  });

  // ---- Başlangıç: bu cihazda zaten bir PERSONEL oturumu varsa (localStorage'da
  // Supabase oturumu kalıcıdır) direkt personal.html'e geç. Müdür/sahip
  // oturumu ise normal seçim ekranı kalır (o hesap hem panele gidebilir hem
  // de farklı bir personel ile giriş yapabilir).
  async function init() {
    const session = await getSession();
    if (session) {
      const staff = await getCurrentStaff().catch(() => null);
      if (staff && !MANAGER_ROLES.includes(staff.role)) {
        window.location.href = "personal.html";
        return;
      }
    }
  }
  await init();
