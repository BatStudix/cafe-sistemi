// Supabase Auth ham hata mesajlarını (İngilizce, kullanıcıya doğrudan
// gösterilmemesi gereken teknik metinler) anlaşılır bir i18n anahtarına
// çevirir. Eşleşme yoksa null döner — çağıran kod err.message'a düşer.
export function authErrorKey(err) {
  const msg = (err?.message || "").toLowerCase();
  if (msg.includes("invalid login credentials")) return "auth.invalid_credentials";
  if (msg.includes("email not confirmed")) return "auth.email_not_confirmed";
  if (msg.includes("user not found")) return "auth.invalid_credentials";
  if (msg.includes("too many requests") || msg.includes("rate limit")) return "auth.too_many_attempts";
  return null;
}

// Toast/hata gösterimi için hazır, çevrilmiş metni döner.
export function friendlyAuthError(err, i18n) {
  const key = authErrorKey(err);
  return key ? i18n.t(key) : (err?.message || i18n.t("auth.login_failed"));
}
