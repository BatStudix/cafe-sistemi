// Giderler: kayıt, düzenleme, geri alınabilir silme, makbuz yükleme ve CSV. Kayıt/şube/tenant kuralları sunucuda (migration 0041).
import { i18n } from "../../i18n/i18n.js";
import { supabase } from "../../supabase/client.js";
import { escapeHtml, formatCurrency, formatDate } from "../../utils/format.js";
import { serverErrorMessage } from "../../utils/serverErrors.js";
import { toCsv, downloadCsv } from "../../utils/csv.js";
import { presetRange } from "../../utils/dateRange.js";
import { EXPENSE_CATEGORIES, PAYMENT_METHODS, fetchExpenses, saveExpense, deleteExpense, uploadReceipt, receiptUrl } from "../../services/expenses.js";

const f = (k) => i18n.t(`fin.${k}`);

export function createExpensesPanel({ root, staff, ui, currency = "TRY" }) {
  const st = { preset: "this_month", category: "", branch: "", page: 0, tz: "Europe/Istanbul", branches: [], rows: [], ready: false };
  const money = (v) => formatCurrency(v, currency);
  const modalBody = () => document.getElementById("modal-body");
  const range = () => presetRange(st.preset, st.tz);

  async function init() {
    const [{ data: rest }, { data: br }] = await Promise.all([
      supabase.from("restaurants").select("timezone").eq("id", staff.restaurant_id).maybeSingle(),
      supabase.from("branches").select("id, name").eq("restaurant_id", staff.restaurant_id).order("name")]);
    st.tz = rest?.timezone || st.tz; st.branches = br || []; st.ready = true;
    if (staff.branch_id) st.branch = staff.branch_id;
  }

  async function load() {
    if (!st.ready) await init();
    root.innerHTML = `<div class="empty-state">${i18n.t("common.loading")}</div>`;
    try {
      const r = range();
      const { expenses, total, pageSize } = await fetchExpenses(staff.restaurant_id, { from: r.from, to: r.to, category: st.category || undefined, branchId: st.branch || undefined, page: st.page });
      st.rows = expenses;
      const sum = expenses.reduce((s, e) => s + Number(e.amount), 0);
      root.innerHTML = `
        <div class="flex justify-between items-center mb-3" style="flex-wrap:wrap;gap:8px"><h3>${f("expenses_title")}</h3>
          <div class="flex gap-2"><button class="btn btn-secondary btn-sm" id="ex-csv">⬇ ${f("export_csv")}</button><button class="btn btn-primary" id="ex-add">+ ${f("add_expense")}</button></div></div>
        <div class="flex gap-2 mb-3" style="flex-wrap:wrap;align-items:flex-end">
          <div class="field"><label for="ex-preset">${f("period")}</label><select id="ex-preset">${["today", "this_week", "this_month", "this_year"].map((p) => `<option value="${p}" ${st.preset === p ? "selected" : ""}>${f("p_" + p)}</option>`).join("")}</select></div>
          <div class="field"><label for="ex-cat">${f("category")}</label><select id="ex-cat"><option value="">${f("all")}</option>${EXPENSE_CATEGORIES.map((c) => `<option value="${c}" ${st.category === c ? "selected" : ""}>${f("exp_" + c.toLowerCase())}</option>`).join("")}</select></div>
          ${staff.branch_id || st.branches.length < 2 ? "" : `<div class="field"><label for="ex-branch">${f("branch")}</label><select id="ex-branch"><option value="">${f("all_branches")}</option>${st.branches.map((b) => `<option value="${b.id}" ${st.branch === b.id ? "selected" : ""}>${escapeHtml(b.name)}</option>`).join("")}</select></div>`}
          <div style="padding-bottom:10px"><b>${f("page_total")}: ${money(sum)}</b> <span class="text-faint text-sm">(${total} ${f("records")})</span></div></div>
        ${expenses.length ? `<div class="table-wrap"><table><thead><tr><th>${f("c_date")}</th><th>${f("category")}</th><th>${f("c_amount")}</th><th>${f("c_method")}</th><th>${f("c_description")}</th><th>${f("branch")}</th><th></th></tr></thead><tbody>
          ${expenses.map((e) => `<tr><td>${formatDate(e.expense_date)}</td><td><span class="badge badge-neutral">${f("exp_" + e.category.toLowerCase())}</span></td><td><b>${money(e.amount)}</b></td>
            <td>${escapeHtml(f("pm_" + e.payment_method.toLowerCase()))}</td><td class="text-sm">${escapeHtml(e.description || "")}</td><td class="text-sm">${escapeHtml(e.branches?.name || "—")}</td>
            <td class="flex gap-1">${e.receipt_path ? `<button class="btn btn-ghost btn-sm" data-ex="receipt" data-id="${e.id}" aria-label="${f("receipt")}">📎</button>` : ""}
              <button class="btn btn-ghost btn-sm" data-ex="edit" data-id="${e.id}">${i18n.t("common.edit")}</button><button class="btn btn-ghost btn-sm" data-ex="del" data-id="${e.id}" aria-label="${i18n.t("common.delete")}">✕</button></td></tr>`).join("")}</tbody></table></div>
          <div class="flex justify-between items-center mt-3"><span></span><span class="flex gap-2 items-center"><button class="btn btn-secondary btn-sm" ${st.page <= 0 ? "disabled" : ""} data-ep="${st.page - 1}" aria-label="${i18n.t('common.back')}">‹</button><span class="text-sm">${st.page + 1} / ${Math.max(1, Math.ceil(total / pageSize))}</span><button class="btn btn-secondary btn-sm" ${(st.page + 1) * pageSize >= total ? "disabled" : ""} data-ep="${st.page + 1}" aria-label="${i18n.t('common.next')}">›</button></span></div>`
          : `<div class="empty-state"><div class="icon">🧾</div><div>${f("no_expenses")}</div></div>`}`;
      root.querySelector("#ex-preset").addEventListener("change", (e) => { st.preset = e.target.value; st.page = 0; load(); });
      root.querySelector("#ex-cat").addEventListener("change", (e) => { st.category = e.target.value; st.page = 0; load(); });
      root.querySelector("#ex-branch")?.addEventListener("change", (e) => { st.branch = e.target.value; st.page = 0; load(); });
      root.querySelector("#ex-add").addEventListener("click", () => modal(null));
      root.querySelector("#ex-csv").addEventListener("click", () => {
        const c = [["expense_date", "date"], ["category", "category"], ["amount", "amount"], ["payment_method", "payment_method"], ["description", "description"]].map(([key, label]) => ({ key, label }));
        downloadCsv(`servio-expenses-${r.from}_${r.to}.csv`, toCsv(c, st.rows));
      });
      root.querySelectorAll("[data-ep]").forEach((b) => b.addEventListener("click", () => { st.page = Number(b.dataset.ep); load(); }));
      root.querySelectorAll("[data-ex]").forEach((b) => b.addEventListener("click", async () => {
        const e = st.rows.find((x) => x.id === b.dataset.id);
        if (b.dataset.ex === "edit") modal(e);
        else if (b.dataset.ex === "receipt") { try { window.open(await receiptUrl(e.receipt_path), "_blank", "noopener"); } catch (err) { ui.toastError(serverErrorMessage(err)); } }
        else if (await ui.confirmDialog(f("delete_expense_confirm"), { danger: true })) { try { await deleteExpense(e.id); ui.toastSuccess(f("deleted")); load(); } catch (err) { ui.toastError(serverErrorMessage(err)); } }
      }));
    } catch (e) { root.innerHTML = `<div class="empty-state"><div class="icon">🧾</div><div>${serverErrorMessage(e)}</div></div>`; }
  }

  function modal(e) {
    const today = range().to;
    ui.openModal(e ? f("edit_expense") : f("add_expense"), `
      <div class="flex gap-2"><div class="field" style="flex:1"><label for="x-cat">${f("category")}</label><select id="x-cat">${EXPENSE_CATEGORIES.map((c) => `<option value="${c}" ${e?.category === c ? "selected" : ""}>${f("exp_" + c.toLowerCase())}</option>`).join("")}</select></div>
        <div class="field" style="flex:1"><label for="x-amount">${f("c_amount")}</label><input id="x-amount" type="number" min="0.01" step="0.01" value="${e ? e.amount : ""}"></div></div>
      <div class="flex gap-2 mt-2"><div class="field" style="flex:1"><label for="x-date">${f("c_date")}</label><input id="x-date" type="date" value="${e?.expense_date || today}"></div>
        <div class="field" style="flex:1"><label for="x-method">${f("c_method")}</label><select id="x-method">${PAYMENT_METHODS.map((m) => `<option value="${m}" ${e?.payment_method === m ? "selected" : ""}>${f("pm_" + m.toLowerCase())}</option>`).join("")}</select></div></div>
      ${staff.branch_id || st.branches.length < 2 ? "" : `<div class="field mt-2"><label for="x-branch">${f("branch")}</label><select id="x-branch"><option value="">${f("all_branches")}</option>${st.branches.map((b) => `<option value="${b.id}" ${e?.branch_id === b.id ? "selected" : ""}>${escapeHtml(b.name)}</option>`).join("")}</select></div>`}
      <div class="field mt-2"><label for="x-desc">${f("c_description")}</label><input id="x-desc" maxlength="300" value="${escapeHtml(e?.description || "")}"></div>
      <div class="field mt-2"><label for="x-file">${f("receipt")} <span class="text-faint">(${f("optional")}, ≤ 5 MB)</span></label><input id="x-file" type="file" accept="image/*,application/pdf">${e?.receipt_path ? `<div class="text-faint text-sm">📎 ${f("receipt_attached")}</div>` : ""}</div>
      <p class="text-faint text-sm mt-2">${f("suppliers_note")}</p>
      <button class="btn btn-primary btn-block mt-3" id="x-save">${i18n.t("common.save")}</button>`);
    const mb = modalBody();
    mb.querySelector("#x-save").addEventListener("click", async (ev) => {
      const amount = Number(mb.querySelector("#x-amount").value);
      if (!(amount > 0)) return ui.toastError(f("amount_invalid"));
      const btn = ev.currentTarget; btn.disabled = true;
      try {
        let receipt_path = e?.receipt_path ?? null;
        const file = mb.querySelector("#x-file").files[0];
        if (file) receipt_path = await uploadReceipt(staff.restaurant_id, file);
        await saveExpense(staff.restaurant_id, { id: e?.id, category: mb.querySelector("#x-cat").value, amount, expense_date: mb.querySelector("#x-date").value, payment_method: mb.querySelector("#x-method").value,
          description: mb.querySelector("#x-desc").value.trim(), branch_id: staff.branch_id || mb.querySelector("#x-branch")?.value || null, receipt_path });
        ui.toastSuccess(f("saved")); ui.closeModal(); load();
      } catch (err) { btn.disabled = false; ui.toastError(err.message === "RECEIPT_TOO_LARGE" ? f("receipt_too_large") : serverErrorMessage(err)); }
    });
  }

  return { load };
}
