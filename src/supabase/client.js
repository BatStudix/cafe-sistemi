// Supabase istemcisi - tarayıcıda çalışan tek yer.
// GÜVENLİK: Burada SADECE anon key kullanılır. service_role key ASLA frontend'e konmaz.
import { createClient } from "../vendor/supabase-js.2.45.4.mjs";

// Bu değerleri kendi projenize göre değiştirin (Supabase Dashboard > Project Settings > API).
// Üretimde bu dosyayı build-time env değişkenlerinden okuyacak şekilde değiştirin (örn. Vite/Next).
const SUPABASE_URL = window.__ENV__?.SUPABASE_URL || "https://YOUR_PROJECT_REF.supabase.co";
const SUPABASE_ANON_KEY = window.__ENV__?.SUPABASE_ANON_KEY || "YOUR_ANON_KEY";

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { persistSession: true, autoRefreshToken: true },
});

export const ONBOARDING_FUNCTION_URL = `${SUPABASE_URL}/functions/v1/onboarding`;
export const INVITE_STAFF_FUNCTION_URL = `${SUPABASE_URL}/functions/v1/invite-staff`;
export const CHANGE_PLAN_FUNCTION_URL = `${SUPABASE_URL}/functions/v1/change-plan`;
export const RESET_STAFF_PASSWORD_FUNCTION_URL = `${SUPABASE_URL}/functions/v1/reset-staff-password`;
export const SEND_PUSH_NOTIFICATION_FUNCTION_URL = `${SUPABASE_URL}/functions/v1/send-push-notification`;

// anon key sır değildir (RLS zaten gerçek korumadır) — anonim müşteri
// akışından (menu.html) Edge Function çağırmak için gerekir.
export { SUPABASE_ANON_KEY };

// AI asistanı artık Cloudflare Worker (Workers AI) üzerinden çalışır.
// Worker'ı deploy ettikten sonra URL'ini env.js içine AI_WORKER_URL olarak girin.
export const AI_WORKER_URL = window.__ENV__?.AI_WORKER_URL || "";
// AI katmanı yeniden yazılana kadar KAPALI: URL boşsa AI arayüzü gizlenir ve hiçbir istek atılmaz (Faz 7 güvenlik kararı).
export const AI_ENABLED = !!AI_WORKER_URL;
