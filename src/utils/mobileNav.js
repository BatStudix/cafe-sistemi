// Kenar çubuklu (sidebar) sayfalarda (mudur/garson/kasa/settings) dar ekranlarda
// (≤860px, tablet dikey dahil) hamburger menü ile açılıp kapanan bir çekmece
// (drawer) davranışı sağlar. Sidebar artık küçük ekranlarda tamamen kaybolmaz.
export function initMobileNav() {
  const sidebar = document.querySelector(".sidebar");
  if (!sidebar || document.querySelector(".mobile-nav-toggle")) return;

  const toggle = document.createElement("button");
  toggle.className = "mobile-nav-toggle";
  toggle.setAttribute("aria-label", "Menu");
  toggle.textContent = "☰";

  const backdrop = document.createElement("div");
  backdrop.className = "sidebar-backdrop";

  document.body.append(toggle, backdrop);

  // Çekmece açıkken düğme kenar çubuğunun logosunun ÜSTÜNDE kalmasın diye kenar çubuğunun sağına kayar
  // ve "✕" (kapat) simgesine döner — kapalıyken tekrar "☰" olarak sol üstte durur.
  const open = () => { sidebar.classList.add("open"); backdrop.classList.add("open"); toggle.classList.add("open"); toggle.textContent = "✕"; };
  const close = () => { sidebar.classList.remove("open"); backdrop.classList.remove("open"); toggle.classList.remove("open"); toggle.textContent = "☰"; };

  toggle.addEventListener("click", () => (sidebar.classList.contains("open") ? close() : open()));
  backdrop.addEventListener("click", close);
  sidebar.querySelectorAll(".nav-item").forEach((item) => item.addEventListener("click", close));
}
