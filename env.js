// Bu dosyayı "env.js" olarak kopyalayın ve gerçek Supabase bilgilerinizi girin.
// index.html ve tüm sayfalar bu dosyayı <script> ile yükler (env.js GİT'E EKLENMEMELİDİR).
window.__ENV__ = {
  SUPABASE_URL: "https://pnoygfapaewiohemmito.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_Wrxr0A7-J6f17Y06iKj6kQ_2LONO6fP",
  // Cloudflare Worker'ı deploy ettikten sonra buraya kendi worker URL'ini yaz:
  // AI Worker (Workers AI binding) — cloudflare-worker/servio-ai.js
  AI_WORKER_URL: "https://servio-ai.mslamt873.workers.dev",
  // Push bildirimleri (garson.html) — private key'i Supabase Edge Function
  // secret'ı olarak ekle (VAPID_PRIVATE_KEY), bu public key'i buraya koy.
  VAPID_PUBLIC_KEY: "BNFD8iem2bwXjcOFaKW7h5WSUzFxVl7wiq26q9d5C3nm7In1gr-JVAH_gghoC30WTQiwIFKahM47DtIuULUWtOc",
};
