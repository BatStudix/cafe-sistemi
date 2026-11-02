// Açık/Koyu tema yönetimi - tüm sayfalarda ortak kullanılır.
const STORAGE_KEY = "bc_theme";

function currentIsDark() {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved) return saved === "dark";
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function applyIcon(btn) {
  btn.textContent = currentIsDark() ? "☀️" : "🌙";
  btn.setAttribute("aria-label", currentIsDark() ? "Aydınlık temaya geç" : "Karanlık temaya geç");
}

export function toggleTheme() {
  const next = currentIsDark() ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  localStorage.setItem(STORAGE_KEY, next);
  const btn = document.getElementById("theme-toggle-fab");
  if (btn) applyIcon(btn);
}

export function initThemeToggle({ floating = true } = {}) {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved) document.documentElement.setAttribute("data-theme", saved);

  if (!floating || document.getElementById("theme-toggle-fab")) return;
  const btn = document.createElement("button");
  btn.id = "theme-toggle-fab";
  btn.className = "theme-fab";
  btn.type = "button";
  applyIcon(btn);
  btn.addEventListener("click", toggleTheme);
  document.body.appendChild(btn);
}
