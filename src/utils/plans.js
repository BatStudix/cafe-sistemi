// Plan tanımları — hem onboarding (kayıt) hem de yönetici panelindeki plan
// değiştirme ekranında görüntüleme amacıyla kullanılır. Gerçek limit ATAMASI
// her zaman sunucu tarafında (Edge Function) yapılır; bu dosya sadece
// frontend'de gösterim/karşılaştırma içindir — Edge Function'lardaki
// PLAN_LIMITS ile senkron tutulmalıdır (bkz. supabase/functions/onboarding,
// supabase/functions/change-plan).

export const PLANS = ["STARTER", "PRO"];

export const PLAN_LIMITS = {
  STARTER: { max_branches: 1, max_tables: 15, max_staff: 5, max_salons: 1, ai_monthly_quota: 200, advanced_analytics: false, price_usd: 9 },
  PRO: { max_branches: 5, max_tables: 50, max_staff: 25, max_salons: 3, ai_monthly_quota: 2000, advanced_analytics: true, price_usd: 19 },
  BUSINESS: { max_branches: 999999, max_tables: 999999, max_staff: 999999, max_salons: 999999, ai_monthly_quota: 999999, advanced_analytics: true, price_usd: 39 },
};

const UNLIMITED_THRESHOLD = 9999;

export function formatLimit(n, i18n) {
  return n >= UNLIMITED_THRESHOLD ? i18n.t("pages.plans.unlimited") : String(n);
}
