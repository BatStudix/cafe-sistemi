import { requireRole, signOut } from "../src/services/auth.js";
import { supabase } from "../src/supabase/client.js";
import { toastSuccess, toastError } from "../src/utils/toast.js";
import { formatDate } from "../src/utils/format.js";
import { initThemeToggle, toggleTheme } from "../src/utils/theme.js";
import { i18n, cycleLocale } from "../src/i18n/i18n.js";
import { initA11y } from "../src/utils/a11y.js";
import { fetchSubscription, changePlan } from "../src/services/subscription.js";
import { humanizeCode } from "../src/utils/humanize.js";
import { hasAdminPin, verifyAdminPin, setAdminPin } from "../src/services/adminPin.js";
import { PLANS, PLAN_LIMITS, formatLimit } from "../src/utils/plans.js";
import { syncPlanLimits } from "../src/services/features.js";
await syncPlanLimits(PLAN_LIMITS).catch(() => {}); // gösterim: DB kataloğu (yoksa sabit yedek)
import { formatPlanPrice } from "../src/utils/currency.js";
import { initMobileNav } from "../src/utils/mobileNav.js";
import { confirmDialog, alertDialog, promptDialog } from "../src/utils/dialogs.js";
import { serverErrorMessage } from "../src/utils/serverErrors.js";
import { mountSettingsSections } from "../src/features/settings/settingsSections.js";

// Ayarlar sayfasının ortak modalı (mudur.html ile aynı arayüz).
const openModal = (title, html) => { document.getElementById("modal-title").textContent = title; document.getElementById("modal-body").innerHTML = html; document.getElementById("modal-overlay").classList.remove("hidden"); };
const closeModal = () => document.getElementById("modal-overlay").classList.add("hidden");
document.getElementById("modal-close").addEventListener("click", closeModal);
document.getElementById("modal-overlay").addEventListener("click", (e) => { if (e.target.id === "modal-overlay") closeModal(); });

initThemeToggle({ floating: false });
initMobileNav();
await i18n.init();
initA11y();
document.getElementById("nav-dashboard-link")?.addEventListener("click", () => { window.location.href = "mudur.html"; });
document.getElementById("theme-toggle").addEventListener("click", toggleTheme);
document.getElementById("lang-toggle").addEventListener("click", cycleLocale);
const staff = await requireRole(["OWNER", "ADMIN"]);
if (!staff) throw new Error("unauthorized");

document.getElementById("logout-btn").addEventListener("click", async () => { await signOut(); window.location.href = "map.html"; });


const { data: settingsRow, error: settingsErr } = await supabase.from("restaurant_settings").select("*").eq("restaurant_id", staff.restaurant_id).maybeSingle();
if (settingsErr) toastError(serverErrorMessage(settingsErr));
const settings = settingsRow || {};   // satır yoksa/okunamazsa sayfa çökmesin; kaydetme (upsert) satırı oluşturur
document.getElementById("tax-rate").value = settings.tax_rate ?? 0;
document.getElementById("kitchen-delay").value = settings.kitchen_delay_minutes ?? 15;
document.getElementById("ai-enabled").checked = !!settings.ai_assistant_enabled;

document.getElementById("save-settings-btn").addEventListener("click", async () => {
  // Hata KONTROLLÜ: başarısız kayıt "kaydedildi" göstermez (önceki sürüm hataları yutuyordu).
  const { error } = await supabase.from("restaurant_settings").upsert({
    restaurant_id: staff.restaurant_id,
    tax_rate: Number(document.getElementById("tax-rate").value),
    kitchen_delay_minutes: Number(document.getElementById("kitchen-delay").value || 15),
    ai_assistant_enabled: document.getElementById("ai-enabled").checked,
  }, { onConflict: "restaurant_id" });
  if (error) return toastError(serverErrorMessage(error));
  toastSuccess(i18n.t("pages.settings.settings_updated"));
});

mountSettingsSections({ root: document.getElementById("settings-extra"), staff, ui: { openModal, closeModal, toastSuccess, toastError, confirmDialog, promptDialog } });

// ---- Yönetici Paneli Kilidi ----
// Zaten bir PIN varsa, değiştirmek için önce MEVCUT PIN'in doğrulanması
// zorunludur — yoksa oturumu açık bırakılmış bir cihazdan (mudur.html'in
// PIN ekranına hiç girmeden) buradan PIN'i sessizce ele geçirip tüm kilidi
// devre dışı bırakmak mümkün olurdu.
let pinAlreadySet = false;
async function renderAdminPinStatus() {
  const el = document.getElementById("admin-pin-status");
  try {
    pinAlreadySet = await hasAdminPin(staff.restaurant_id);
    el.textContent = pinAlreadySet ? "" : i18n.t("pages.admin_pin.no_pin_set");
    document.getElementById("current-pin-field").classList.toggle("hidden", !pinAlreadySet);
  } catch (err) {
    el.textContent = "";
  }
}
await renderAdminPinStatus();

document.getElementById("save-admin-pin-btn").addEventListener("click", async () => {
  const pin = document.getElementById("new-admin-pin").value.trim();
  const confirmPin = document.getElementById("new-admin-pin-confirm").value.trim();
  if (!/^[0-9]{4}$/.test(pin)) return toastError(i18n.t("pages.admin_pin.invalid_format"));
  if (pin !== confirmPin) return toastError(i18n.t("pages.admin_pin.mismatch"));
  try {
    if (pinAlreadySet) {
      const currentPin = document.getElementById("current-admin-pin").value.trim();
      if (!/^[0-9]{4}$/.test(currentPin)) return toastError(i18n.t("pages.admin_pin.current_pin_required"));
      const ok = await verifyAdminPin(staff.restaurant_id, currentPin);
      if (!ok) return toastError(i18n.t("pages.admin_pin.wrong_pin"));
    }
    await setAdminPin(staff.restaurant_id, pin);
    document.getElementById("current-admin-pin").value = "";
    document.getElementById("new-admin-pin").value = "";
    document.getElementById("new-admin-pin-confirm").value = "";
    toastSuccess(i18n.t("pages.admin_pin.saved"));
    await renderAdminPinStatus();
  } catch (err) {
    toastError(err.message);
  }
});

let currentSub = await fetchSubscription(staff.restaurant_id);

function renderSubInfo() {
  document.getElementById("sub-info").innerHTML = currentSub ? `
    <div class="flex justify-between"><span>${i18n.t("pages.settings.status")}</span><b>${i18n.t("pages.settings.sub_" + String(currentSub.status).toLowerCase(), humanizeCode(currentSub.status))}</b></div>
    <div class="flex justify-between mt-1"><span>${i18n.t("pages.settings.period_end")}</span><b>${formatDate(currentSub.current_period_end)}</b></div>
  ` : i18n.t("pages.settings.no_subscription");
}

async function renderPlanGrid() {
  const cards = await Promise.all(PLANS.map(async (plan) => {
    const limits = PLAN_LIMITS[plan];
    const price = await formatPlanPrice(limits.price_usd, i18n.locale);
    const isCurrent = currentSub?.plan === plan;
    return `<div class="plan-card ${isCurrent ? "current" : ""}">
      <div class="plan-name">${i18n.t(`pages.plans.${plan.toLowerCase()}_name`)}</div>
      <div class="plan-price">${price}<small>${i18n.t("pages.plans.per_month")}</small></div>
      <ul>
        <li>${formatLimit(limits.max_branches, i18n)} ${i18n.t("pages.plans.branches_limit")}</li>
        <li>${formatLimit(limits.max_tables, i18n)} ${i18n.t("pages.plans.tables_limit")}</li>
        <li>${formatLimit(limits.max_staff, i18n)} ${i18n.t("pages.plans.staff_limit")}</li>
        <li>${formatLimit(limits.max_salons, i18n)} ${i18n.t("pages.plans.salons_limit")}</li>
      </ul>
      ${isCurrent
        ? `<button class="btn btn-secondary btn-sm" disabled>${i18n.t("pages.plans.current_plan")}</button>`
        : `<button class="btn btn-primary btn-sm" data-select-plan="${plan}">${i18n.t("pages.plans.select_this_plan")}</button>`}
    </div>`;
  }));
  document.getElementById("plan-grid").innerHTML = cards.join("");

  document.querySelectorAll("[data-select-plan]").forEach((btn) => btn.addEventListener("click", async () => {
    const plan = btn.dataset.selectPlan;
    const label = i18n.t(`pages.plans.${plan.toLowerCase()}_name`);
    if (!(await confirmDialog(`${label} ${i18n.t("pages.plans.change_plan_confirm")}`))) return;
    btn.disabled = true;
    btn.textContent = i18n.t("pages.plans.changing");
    try {
      await changePlan(plan);
      currentSub = await fetchSubscription(staff.restaurant_id);
      toastSuccess(i18n.t("pages.plans.plan_changed"));
      renderSubInfo();
      await renderPlanGrid();
    } catch (err) {
      if (err.message === "PLAN_DOWNGRADE_BLOCKED") {
        await alertDialog(
          `${i18n.t("pages.plans.downgrade_blocked_desc")}\n${(err.details || []).join(", ")}`,
          { title: i18n.t("pages.plans.downgrade_blocked_title") }
        );
      } else if (err.message === "PAYMENT_REQUIRED") {
        toastError(i18n.t("pages.plans.payment_required"));
      } else {
        toastError(serverErrorMessage(err));
      }
      await renderPlanGrid();
    }
  }));
}

renderSubInfo();
await renderPlanGrid();
