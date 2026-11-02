// CSV dışa aktarma (Excel uyumlu: UTF-8 BOM + ; yerine , kullanır, tırnak kaçışlı).
// Güvenlik: kullanıcı girdisi olan METİN hücreleri "=", "+", "-", "@", TAB, CR ile başlıyorsa Excel/Sheets
// bunları formül olarak çalıştırabilir (CSV injection) → başına ' eklenir. Sayılar (negatif dahil) dokunulmaz.
const FORMULA_START = /^[=+\-@\t\r]/;

export function csvCell(value) {
  if (value == null) return "";
  let s = typeof value === "number" || typeof value === "bigint" ? String(value) : value instanceof Date ? value.toISOString() : String(value);
  if (typeof value === "string" && FORMULA_START.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// columns: [{ key, label, format?(value,row) }] — format sadece dışa aktarımı etkiler; ham sayı korunur.
export function toCsv(columns, rows) {
  const head = columns.map((c) => csvCell(c.label)).join(",");
  const body = rows.map((r) => columns.map((c) => csvCell(c.format ? c.format(r[c.key], r) : r[c.key])).join(","));
  return "﻿" + [head, ...body].join("\r\n");
}

export function downloadCsv(filename, csv) {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: filename });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
