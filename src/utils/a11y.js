// Erişilebilirlik yardımcıları. Eski ve yeni ekranlarda `<label>` ile `<input>` çoğu yerde `for=` olmadan yan yana durur:
// ekran okuyucu alanı adlandıramaz. Bu yardımcı, DOM'a eklenen her `.field` içinde etiketi kontrole BAĞLAR (for/id) — tek noktada, tüm sayfalar için.
let seq = 0;
export function associateLabels(root = document) {
  root.querySelectorAll(".field").forEach((field) => {
    const label = field.querySelector(":scope > label:not([for])");
    const control = field.querySelector("input:not([type=hidden]), select, textarea");
    if (!label || !control || control.hasAttribute("aria-label") || control.closest("label")) return;
    if (!control.id) control.id = `f-auto-${++seq}`;
    label.setAttribute("for", control.id);
  });
}

// Sayfa ömrü boyunca (modallar, dinamik paneller) otomatik uygular; tek MutationObserver, hafif (debounce).
export function initA11y() {
  associateLabels();
  let t = null;
  new MutationObserver(() => { clearTimeout(t); t = setTimeout(() => associateLabels(), 60); }).observe(document.body, { childList: true, subtree: true });
}
