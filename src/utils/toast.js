// Toast bildirim yöneticisi
let container = null;

function ensureContainer() {
  if (container) return container;
  container = document.createElement("div");
  container.className = "toast-container";
  document.body.appendChild(container);
  return container;
}

export function toast(message, type = "info", duration = 3500) {
  const c = ensureContainer();
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  const icon = type === "success" ? "✓" : type === "error" ? "✕" : "ℹ";
  el.innerHTML = `<span>${icon}</span><span>${message}</span>`;
  c.appendChild(el);
  setTimeout(() => {
    el.style.transition = "opacity .2s ease";
    el.style.opacity = "0";
    setTimeout(() => el.remove(), 200);
  }, duration);
}

export const toastSuccess = (msg) => toast(msg, "success");
export const toastError = (msg) => toast(msg, "error");
export const toastInfo = (msg) => toast(msg, "info");
