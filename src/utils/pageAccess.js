// Personelin girebileceği ekranlar (Garson/Mutfak/Kasa/Yönetici) yöneticinin
// Personel panelinde her personel için ayrı ayrı açılıp kapatılabilir
// (staff.allowed_pages). OWNER bu kısıtlamadan her zaman muaftır.
export const PAGE_KEYS = { GARSON: "GARSON", MUTFAK: "MUTFAK", KASA: "KASA", YONETICI: "YONETICI", TESLIMAT: "TESLIMAT" };

export const PAGE_HOME = {
  GARSON: "personal.html#garson",
  MUTFAK: "personal.html#mutfak",
  KASA: "personal.html#kasa",
  YONETICI: "personal.html#yonetici",
  TESLIMAT: "personal.html#teslimat",
};

export function isPageAllowed(staff, pageKey) {
  if (!staff) return false;
  if (staff.role === "OWNER") return true;
  const allowed = staff.allowed_pages;
  if (!allowed || !allowed.length) return true; // kısıtlama tanımlı değilse serbest
  return allowed.includes(pageKey);
}

export function allowedPageLabels(staff, i18n) {
  const allowed = (staff?.role === "OWNER" || !staff?.allowed_pages?.length)
    ? Object.values(PAGE_KEYS)
    : staff.allowed_pages;
  return allowed.map((key) => i18n.t(`auth.page_${key.toLowerCase()}`)).join(", ");
}
