// Yazıcı soyutlama katmanı: belge modeli → seçili yazıcının SÜRÜCÜSÜ. Gerçek donanım entegrasyonu uydurulmaz:
//  * BROWSER  : gerçek — tarayıcı yazdırma diyaloğu (58/80mm @page CSS); USB/ağ yazıcı işletim sisteminden seçilir.
//  * NETWORK/USB: sürücü YÜKLÜ DEĞİL → iş kuyruğa (print_jobs, QUEUED) yazılır; ileride bir yerel "print agent" işler.
// Yeni sürücü: registerDriver("NETWORK", { print(model, printer) }).
import { supabase } from "../../supabase/client.js";
import { renderText, COLS } from "./receiptModel.js";

const drivers = new Map();
export const registerDriver = (name, impl) => drivers.set(name, impl);

const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));

// Tarayıcı sürücüsü: gizli iframe + termal genişlikte sayfa; kopya sayısı kadar yazdırır.
registerDriver("BROWSER", {
  async print(model, printer) {
    const width = printer?.paper_width || 80, mm = width === 58 ? 58 : 80, text = renderText(model, width);
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>@page{size:${mm}mm auto;margin:2mm}html,body{margin:0}pre{font:${width === 58 ? 11 : 12}px/1.25 "Courier New",monospace;white-space:pre-wrap;width:${mm - 4}mm}</style></head><body><pre>${esc(text)}</pre></body></html>`;
    const frame = document.createElement("iframe");
    frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
    document.body.appendChild(frame);
    frame.srcdoc = html;
    await new Promise((res) => { frame.onload = res; });
    for (let i = 0; i < (model.copies || 1); i++) { frame.contentWindow.focus(); frame.contentWindow.print(); }
    setTimeout(() => frame.remove(), 60_000);
    return { status: "PRINTED" };
  },
});

// Dönüş: { status: "PRINTED" | "QUEUED", jobId? }. QUEUED = sürücü yok, iş kuyrukta (kullanıcıya açıkça söylenmeli).
export async function printDocument({ model, printer, branchId }) {
  const driver = drivers.get(printer?.driver || "BROWSER");
  if (driver) return driver.print(model, printer);
  if (!printer?.id) throw new Error("PRINTER_REQUIRED");
  const { data, error } = await supabase.rpc("enqueue_print_job", { p_branch: branchId, p_printer: printer.id, p_doc_type: model.doc, p_payload: { blocks: model.blocks, copies: model.copies, paper_width: printer.paper_width } });
  if (error) throw error;
  return { status: "QUEUED", jobId: data };
}

export async function fetchPrinters(branchId) {
  const { data, error } = await supabase.from("printers").select("*").eq("branch_id", branchId).eq("is_active", true).order("name");
  if (error) throw error;
  return data;
}
export async function fetchTemplate(restaurantId, docType, paperWidth) {
  const { data } = await supabase.from("receipt_templates").select("config").eq("restaurant_id", restaurantId).eq("doc_type", docType).eq("paper_width", paperWidth).maybeSingle();
  return data?.config || {};
}
export { COLS };
