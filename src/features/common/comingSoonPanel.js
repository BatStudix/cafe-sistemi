// Genel "yakında" paneli: bir sekmenin işlevi geçici olarak kapatıldığında (ör. yeniden tasarım/inceleme sırasında) gösterilir.
// Sunucu tarafı ve veriler DOKUNULMAMIŞTIR — yalnızca bu ekran gizlenir; ilgili panel dosyası kaldırılmaz, geri açmak tek satırlık değişikliktir.
import { i18n } from "../../i18n/i18n.js";

export function createComingSoonPanel({ root, icon = "🛠️" }) {
  function load() {
    root.innerHTML = `<div class="wip-card">
      <div class="wip-icon" aria-hidden="true">${icon}</div>
      <h3>${i18n.t("common.wip_title")}</h3>
      <p>${i18n.t("common.wip_sub")}</p>
    </div>`;
  }
  return { load };
}
