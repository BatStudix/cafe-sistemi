// Native confirm()/alert()/prompt() yerine uygulamanın kendi tasarımına uygun
// modallar (Servio, tarayıcının çirkin "localhost says" kutusunu göstermez).
// DOM'a otomatik enjekte edilir — hiçbir sayfada hazır HTML gerekmez;
// main.css'teki global .modal-overlay/.modal/.btn stilini kullanır.
import { i18n } from "../i18n/i18n.js";

let root = null;

function ensureRoot() {
  if (root) return root;
  root = document.createElement("div");
  root.className = "modal-overlay hidden";
  root.innerHTML = `
    <div class="modal" style="max-width:420px">
      <div class="modal-header"><h3 id="app-dialog-title"></h3></div>
      <div id="app-dialog-body" class="text-sm text-muted" style="white-space:pre-line"></div>
      <div class="field mt-3 hidden" id="app-dialog-field"><input id="app-dialog-input" type="text"></div>
      <div class="flex gap-2 mt-3" id="app-dialog-actions"></div>
    </div>`;
  document.body.appendChild(root);
  return root;
}

function openDialog({ title, body, showInput, inputType, inputValue, actions, onOverlayClick }) {
  const r = ensureRoot();
  r.querySelector("#app-dialog-title").textContent = title || "";
  r.querySelector("#app-dialog-body").textContent = body || "";
  const fieldWrap = r.querySelector("#app-dialog-field");
  const input = r.querySelector("#app-dialog-input");
  fieldWrap.classList.toggle("hidden", !showInput);
  if (showInput) { input.type = inputType || "text"; input.value = inputValue || ""; }

  const actionsEl = r.querySelector("#app-dialog-actions");
  actionsEl.innerHTML = "";
  actions.forEach((a) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `btn btn-block ${a.primary ? (a.danger ? "btn-danger" : "btn-primary") : "btn-secondary"}`;
    btn.textContent = a.label;
    btn.addEventListener("click", a.onClick);
    actionsEl.appendChild(btn);
  });

  r.classList.remove("hidden");
  const clickHandler = (e) => { if (e.target === r) onOverlayClick?.(); };
  r.addEventListener("click", clickHandler);

  if (showInput) setTimeout(() => input.focus(), 30);
  return {
    close: () => { r.classList.add("hidden"); r.removeEventListener("click", clickHandler); },
    input,
  };
}

export function confirmDialog(message, { title = "", confirmText, cancelText, danger = false } = {}) {
  return new Promise((resolve) => {
    const dlg = openDialog({
      title, body: message, showInput: false,
      onOverlayClick: () => { dlg.close(); resolve(false); },
      actions: [
        { label: cancelText || i18n.t("common.cancel"), primary: false, onClick: () => { dlg.close(); resolve(false); } },
        { label: confirmText || i18n.t("common.confirm"), primary: true, danger, onClick: () => { dlg.close(); resolve(true); } },
      ],
    });
  });
}

export function alertDialog(message, { title = "", okText } = {}) {
  return new Promise((resolve) => {
    const dlg = openDialog({
      title, body: message, showInput: false,
      onOverlayClick: () => { dlg.close(); resolve(); },
      actions: [{ label: okText || i18n.t("common.ok"), primary: true, onClick: () => { dlg.close(); resolve(); } }],
    });
  });
}

export function promptDialog(message, { title = "", placeholder = "", defaultValue = "", inputType = "text", confirmText, cancelText } = {}) {
  return new Promise((resolve) => {
    const dlg = openDialog({
      title, body: message, showInput: true, inputType, inputValue: defaultValue,
      onOverlayClick: () => { dlg.close(); resolve(null); },
      actions: [
        { label: cancelText || i18n.t("common.cancel"), primary: false, onClick: () => { dlg.close(); resolve(null); } },
        { label: confirmText || i18n.t("common.confirm"), primary: true, onClick: () => { const v = dlg.input.value; dlg.close(); resolve(v); } },
      ],
    });
    dlg.input.placeholder = placeholder;
    dlg.input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { const v = dlg.input.value; dlg.close(); resolve(v); }
    });
  });
}
