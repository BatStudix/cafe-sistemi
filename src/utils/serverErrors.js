import { i18n } from "../i18n/i18n.js";

// Sunucu (RPC/trigger) hata kodlarını ("MODIFIER_REQUIRED: Bread" gibi) kullanıcıya
// çevrilmiş metin olarak gösterir. Bilinmeyen kodlar genel mesaja düşer — ham SQL
// hatası kullanıcıya asla gösterilmez.
export function serverErrorMessage(err) {
  const raw = String(err?.message || err || "");
  if (/duplicate key|unique constraint/i.test(raw)) return i18n.t("srverr.duplicate");
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(raw)) return i18n.t("srverr.NETWORK");
  const m = raw.match(/([A-Z][A-Z_]{3,})/);
  if (m) {
    const key = `srverr.${m[1]}`;
    const txt = i18n.t(key);
    if (txt && txt !== key) {
      const detail = raw.split(m[1])[1]?.replace(/^[:\s]+/, "").split(/[,\n]/)[0];
      const short = detail && !/->|kalan/.test(detail) ? ` (${detail})` : "";
      return txt + short;
    }
  }
  return i18n.t("srverr.generic");
}
