  import { signIn, signUp, resendConfirmationEmail, resetPassword, getCurrentStaff, getSession } from "../src/services/auth.js";
  import { toastError, toastSuccess } from "../src/utils/toast.js";
  import { i18n, initLanguageSwitcher } from "../src/i18n/i18n.js";
  import { usernameToAuthEmailCandidates, resolveRestaurantSlug, isStaffAuthEmail } from "../src/utils/staffAuth.js";
  import { friendlyAuthError } from "../src/utils/authErrors.js";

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

  // ---- Giriş sonrası yönlendirme ----
  // Giriş her zaman map.html'e gider — "Müdür / Personel" seçimi ve personel
  // için ikinci bir kullanıcı adı/şifre girişi orada yapılır (bkz. map.html).
  async function redirectIfSignedIn() {
    const session = await getSession();
    if (!session) return;
    const staff = await getCurrentStaff().catch(() => null);
    if (staff) window.location.href = "map.html";
    else window.location.href = "onboarding.html";
  }
  await redirectIfSignedIn();

  // ---- Mod geçişi ----
  document.getElementById("mode-login").addEventListener("click", () => {
    document.getElementById("mode-login").classList.add("active");
    document.getElementById("mode-signup").classList.remove("active");
    document.getElementById("login-panel").classList.remove("hidden");
    document.getElementById("signup-panel").classList.add("hidden");
  });
  document.getElementById("mode-signup").addEventListener("click", () => {
    document.getElementById("mode-signup").classList.add("active");
    document.getElementById("mode-login").classList.remove("active");
    document.getElementById("signup-panel").classList.remove("hidden");
    document.getElementById("login-panel").classList.add("hidden");
  });

  // ---- Giriş ----
  document.getElementById("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = document.getElementById("submit-btn");
    btn.disabled = true;
    btn.textContent = "...";
    try {
      const identifier = document.getElementById("email").value.trim();
      await signInWithIdentifier(identifier, document.getElementById("password").value);
      const staff = await getCurrentStaff();
      if (!staff) {
        window.location.href = "onboarding.html";
        return;
      }
      window.location.href = "map.html";
    } catch (err) {
      toastError(friendlyAuthError(err, i18n));
    } finally {
      btn.disabled = false;
      btn.textContent = i18n.t("common.login");
    }
  });

  document.getElementById("forgot-link").addEventListener("click", async (e) => {
    e.preventDefault();
    const email = document.getElementById("email").value.trim();
    if (!email) return toastError(i18n.t("auth.enter_email_first"));
    if (!email.includes("@") || isStaffAuthEmail(email)) return toastError(i18n.t("auth.staff_reset_via_manager"));
    try {
      await resetPassword(email);
      toastSuccess(i18n.t("auth.reset_link_sent"));
    } catch (err) {
      toastError(err.message);
    }
  });

  // ---- Kayıt ----
  let pendingConfirmEmail = "";

  function showCheckEmailPanel(email) {
    pendingConfirmEmail = email;
    document.querySelector(".mg-switch").classList.add("hidden");
    document.getElementById("signup-panel").classList.add("hidden");
    document.getElementById("login-panel").classList.add("hidden");
    document.getElementById("check-email-panel").classList.remove("hidden");
    document.getElementById("check-email-body").textContent =
      i18n.t("auth.check_email_body").replace("{email}", email);
  }

  function showLoginPanel() {
    document.querySelector(".mg-switch").classList.remove("hidden");
    document.getElementById("check-email-panel").classList.add("hidden");
    document.getElementById("mode-login").click();
  }

  document.getElementById("signup-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = document.getElementById("signup-submit-btn");
    btn.disabled = true;
    btn.textContent = "...";
    const email = document.getElementById("signup-email").value;
    try {
      const { session } = await signUp(email, document.getElementById("signup-password").value);
      if (session) {
        toastSuccess(i18n.t("auth.account_created"));
        window.location.href = "onboarding.html";
      } else {
        showCheckEmailPanel(email);
      }
    } catch (err) {
      toastError(err.message || i18n.t("auth.signup_failed"));
    } finally {
      btn.disabled = false;
      btn.textContent = i18n.t("auth.create_account");
    }
  });

  document.getElementById("back-to-login-link").addEventListener("click", (e) => {
    e.preventDefault();
    showLoginPanel();
  });

  document.getElementById("resend-email-btn").addEventListener("click", async () => {
    const btn = document.getElementById("resend-email-btn");
    btn.disabled = true;
    try {
      await resendConfirmationEmail(pendingConfirmEmail);
      toastSuccess(i18n.t("auth.resend_email_sent"));
    } catch (err) {
      toastError(err.message);
    } finally {
      btn.disabled = false;
    }
  });
