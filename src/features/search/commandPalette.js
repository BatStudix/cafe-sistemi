// Komut paleti (Ctrl/Cmd+K): hızlı gezinme + eylemler + global arama (sunucu tarafı, yetkiye göre süzülür, debounce).
import { i18n } from "../../i18n/i18n.js";
import { escapeHtml, debounce } from "../../utils/format.js";
import { globalSearch } from "../../services/ops.js";

const t = (k) => i18n.t(`pal.${k}`);
const KIND_ICON = { product: "📋", table: "🍽️", order: "🧾", customer: "👤", reservation: "📅", staff: "🧑‍💼", payment: "💳" };
const KIND_TAB = { product: "menu", table: "floor", order: "floor", customer: "customers", reservation: "reservations", staff: "staff", payment: "reports" };

// commands: [{ id, label, hint?, run() }]  ctx: { staff, navigate(tab) }
export function createCommandPalette({ staff, commands, navigate }) {
  let overlay = null, results = [], active = 0, seq = 0;
  const filterCommands = (q) => commands.filter((c) => !q || c.label.toLowerCase().includes(q.toLowerCase()) || (c.hint || "").toLowerCase().includes(q.toLowerCase())).slice(0, 8);

  function build() {
    overlay = document.createElement("div");
    overlay.className = "modal-overlay hidden"; overlay.setAttribute("role", "dialog"); overlay.setAttribute("aria-modal", "true"); overlay.setAttribute("aria-label", t("title"));
    overlay.innerHTML = `<div class="modal" style="max-width:600px;align-self:flex-start;margin-top:12vh"><input id="pal-input" type="search" placeholder="${t("placeholder")}" autocomplete="off" style="width:100%;font-size:16px" aria-label="${t("placeholder")}" role="combobox" aria-expanded="true" aria-controls="pal-list">
      <div id="pal-list" role="listbox" class="mt-2" style="max-height:52vh;overflow:auto"></div><div class="text-faint text-sm mt-2">${t("keys")}</div></div>`;
    document.body.appendChild(overlay);
    overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
    const input = overlay.querySelector("#pal-input");
    input.addEventListener("input", debounce(() => run(input.value.trim()), 250));
    input.addEventListener("keydown", (e) => {
      if (e.key === "Escape") return close();
      if (e.key === "ArrowDown") { e.preventDefault(); active = Math.min(active + 1, results.length - 1); paint(); }
      if (e.key === "ArrowUp") { e.preventDefault(); active = Math.max(active - 1, 0); paint(); }
      if (e.key === "Enter") { e.preventDefault(); choose(results[active]); }
    });
  }
  async function run(q) {
    const mine = ++seq;
    const cmds = filterCommands(q).map((c) => ({ type: "cmd", c }));
    results = cmds; active = 0; paint();
    if (q.length >= 2) {
      try {
        const hits = await globalSearch(staff.restaurant_id, q, 4);
        if (mine !== seq) return; // eski yanıt yeni sorguyu ezmesin
        results = [...cmds, ...hits.map((h) => ({ type: "hit", h }))]; paint();
      } catch { /* arama yetkisi/ağ: komutlar görünür kalır */ }
    }
  }
  function paint() {
    const list = overlay.querySelector("#pal-list");
    list.innerHTML = results.length ? results.map((r, i) => `<div role="option" id="pal-o-${i}" aria-selected="${i === active}" data-i="${i}" class="flex gap-2 items-center" style="padding:8px 10px;border-radius:8px;cursor:pointer;${i === active ? "background:var(--brand-subtle)" : ""}">
      ${r.type === "cmd" ? `<span>⚡</span><span>${escapeHtml(r.c.label)}</span><span class="text-faint text-sm">${escapeHtml(r.c.hint || "")}</span>` : `<span>${KIND_ICON[r.h.kind] || "•"}</span><span><b>${escapeHtml(r.h.title)}</b> <span class="text-faint text-sm">${escapeHtml(r.h.subtitle || "")}</span></span><span class="badge badge-neutral" style="margin-inline-start:auto">${escapeHtml(t("k_" + r.h.kind))}</span>`}</div>`).join("") : `<div class="text-faint" style="padding:10px">${t("none")}</div>`;
    list.querySelectorAll("[data-i]").forEach((el) => { el.addEventListener("click", () => choose(results[Number(el.dataset.i)])); el.addEventListener("mousemove", () => { if (active !== Number(el.dataset.i)) { active = Number(el.dataset.i); paint(); } }); });
    overlay.querySelector("#pal-input").setAttribute("aria-activedescendant", `pal-o-${active}`);
    list.querySelector(`#pal-o-${active}`)?.scrollIntoView({ block: "nearest" });
  }
  function choose(r) { if (!r) return; close(); if (r.type === "cmd") r.c.run(); else navigate(KIND_TAB[r.h.kind] || "dashboard", r.h); }
  function open() { if (!overlay) build(); overlay.classList.remove("hidden"); const i = overlay.querySelector("#pal-input"); i.value = ""; i.focus(); run(""); }
  function close() { overlay?.classList.add("hidden"); }
  document.addEventListener("keydown", (e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); overlay && !overlay.classList.contains("hidden") ? close() : open(); } });
  return { open, close };
}
