  import { getCurrentStaff, createRestaurantForCurrentUser, signOut, getSession } from "../src/services/auth.js";
  import { toastError, toastSuccess } from "../src/utils/toast.js";
  import { i18n, initLanguageSwitcher } from "../src/i18n/i18n.js";
  import { PLANS, PLAN_LIMITS } from "../src/utils/plans.js";
  import { syncPlanLimits } from "../src/services/features.js";
  await syncPlanLimits(PLAN_LIMITS).catch(() => {});
  import { formatPlanPrice } from "../src/utils/currency.js";

  // ---- Tema (açık/koyu) — tüm sitede ortak localStorage anahtarı kullanılır ----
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
    systemMedia.addEventListener("change", (e) => {
      if (!localStorage.getItem(THEME_KEY)) renderTheme(e.matches ? "light" : "dark");
    });
  }
  document.getElementById("theme-toggle-btn").addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    renderTheme(next);
    localStorage.setItem(THEME_KEY, next);
  });

  await i18n.init();
  initLanguageSwitcher();

  const session = await getSession();
  if (!session) window.location.href = "login.html";

  // Zaten bir restorana bağlıysa direkt yönlendir
  const existing = await getCurrentStaff().catch(() => null);
  if (existing) window.location.href = "mudur.html";

  let selectedPlan = "STARTER";

  async function renderPlanGrid() {
    const cards = await Promise.all(PLANS.map(async (plan) => {
      const limits = PLAN_LIMITS[plan];
      const price = await formatPlanPrice(limits.price_usd, i18n.locale);
      return `<div class="plan-card ${plan === selectedPlan ? "selected" : ""}" data-plan="${plan}">
        <div class="plan-name">${i18n.t(`pages.plans.${plan.toLowerCase()}_name`)}</div>
        <div class="plan-price">${price}<small>${i18n.t("pages.plans.per_month")}</small></div>
        <div class="plan-desc">${i18n.t(`pages.plans.${plan.toLowerCase()}_desc`)}</div>
      </div>`;
    }));
    document.getElementById("plan-grid").innerHTML = cards.join("");
    document.querySelectorAll(".plan-card").forEach((card) => card.addEventListener("click", () => {
      selectedPlan = card.dataset.plan;
      document.getElementById("selected-plan").value = selectedPlan;
      document.querySelectorAll(".plan-card").forEach((c) => c.classList.toggle("selected", c.dataset.plan === selectedPlan));
    }));
  }
  await renderPlanGrid();
  initLanguageSwitcher(() => renderPlanGrid());

  document.getElementById("onboarding-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = document.getElementById("submit-btn");
    const restaurantName = document.getElementById("restaurant-name").value;
    if (!restaurantName.trim()) return toastError(i18n.t("onboarding.restaurant_name_required"));
    const adminPin = document.getElementById("admin-pin").value.trim();
    const adminPinConfirm = document.getElementById("admin-pin-confirm").value.trim();
    if (!/^[0-9]{4}$/.test(adminPin)) return toastError(i18n.t("onboarding.admin_pin_invalid"));
    if (adminPin !== adminPinConfirm) return toastError(i18n.t("onboarding.admin_pin_mismatch"));
    btn.disabled = true;
    btn.textContent = i18n.t("onboarding.submitting");
    try {
      await createRestaurantForCurrentUser({
        restaurantName,
        branchName: document.getElementById("branch-name").value,
        fullName: document.getElementById("full-name").value,
        phone: document.getElementById("phone").value,
        plan: selectedPlan,
        adminPin,
      });
      toastSuccess(i18n.t("onboarding.created_success"));
      setTimeout(() => window.location.href = "mudur.html", 800);
    } catch (err) {
      toastError(err.message);
      btn.disabled = false;
      btn.textContent = i18n.t("onboarding.submit");
    }
  });

  document.getElementById("logout-link").addEventListener("click", async (e) => {
    e.preventDefault();
    await signOut();
    window.location.href = "login.html";
  });
