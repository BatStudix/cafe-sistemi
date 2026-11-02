// Fiş / mutfak fişi BELGE MODELİ (donanımdan bağımsız). Sürücüler (tarayıcı, ileride ağ/USB) bu modeli çizer.
// Genişlik: 58mm ≈ 32 karakter, 80mm ≈ 48 karakter (monospace). Tutarlar SUNUCUDAN gelen sipariş verisidir; burada hesap yapılmaz.
export const COLS = { 58: 32, 80: 48 };
export const DEFAULT_TEMPLATE = { header: "", footer: "", show_tax: true, show_modifiers: true, show_notes: true, show_order_number: true, copies: 1 };

const money = (v, fmt) => (fmt ? fmt(Number(v)) : Number(v).toFixed(2));

export function buildReceipt({ restaurant, order, items, discounts = [], payments = [], template = {}, fmt, labels }) {
  const tpl = { ...DEFAULT_TEMPLATE, ...template };
  const m = [];
  m.push({ t: "text", text: restaurant?.name || "", align: "center", bold: true, size: 2 });
  if (restaurant?.address) m.push({ t: "text", text: restaurant.address, align: "center" });
  if (restaurant?.phone) m.push({ t: "text", text: restaurant.phone, align: "center" });
  if (tpl.header) m.push({ t: "text", text: tpl.header, align: "center" });
  m.push({ t: "rule" });
  if (tpl.show_order_number) m.push({ t: "row", l: `${labels.order} #${order.order_number}`, r: order.table_label ? `${labels.table} ${order.table_label}` : "" });
  m.push({ t: "row", l: new Date(order.created_at || Date.now()).toLocaleString(), r: "" });
  m.push({ t: "rule" });
  for (const it of items) {
    const unit = Number(it.unit_price) + (it.order_item_modifiers || []).reduce((s, x) => s + Number(x.price_delta || 0), 0);
    m.push({ t: "row", l: `${it.quantity}x ${it.menu_items?.name || it.item_name || ""}`, r: money(unit * it.quantity, fmt) });
    if (tpl.show_modifiers) for (const mod of it.order_item_modifiers || []) m.push({ t: "text", text: `  + ${mod.label}${Number(mod.price_delta) ? ` (${money(mod.price_delta, fmt)})` : ""}` });
    if (tpl.show_notes && it.notes) m.push({ t: "text", text: `  * ${it.notes}` });
  }
  m.push({ t: "rule" });
  m.push({ t: "row", l: labels.subtotal, r: money(order.subtotal, fmt) });
  if (tpl.show_tax && Number(order.tax_total) > 0) m.push({ t: "row", l: labels.tax, r: money(order.tax_total, fmt) });
  for (const d of discounts) m.push({ t: "row", l: `${labels.discount}: ${d.name}`, r: `-${money(d.amount, fmt)}` });
  m.push({ t: "row", l: labels.total, r: money(Number(order.total) - Number(order.discount_total || 0), fmt), bold: true });
  for (const p of payments) m.push({ t: "row", l: `${labels.paid} (${p.label || p.method})`, r: money(p.amount, fmt) });
  const remaining = Number(order.total) - Number(order.discount_total || 0) - Number(order.paid_total || 0);
  if (payments.length && remaining > 0.005) m.push({ t: "row", l: labels.remaining, r: money(remaining, fmt), bold: true });
  if (tpl.footer) { m.push({ t: "rule" }); m.push({ t: "text", text: tpl.footer, align: "center" }); }
  m.push({ t: "feed", lines: 3 });
  return { doc: "RECEIPT", blocks: m, copies: Math.max(1, Number(tpl.copies) || 1) };
}

export function buildKitchenTicket({ ticket, order, labels, template = {} }) {
  const tpl = { ...DEFAULT_TEMPLATE, ...template };
  const m = [];
  m.push({ t: "text", text: `${ticket.station_name || labels.general}${ticket.course ? ` · ${labels.course} ${ticket.course_name || ticket.course}` : ""}`, align: "center", bold: true, size: 2 });
  m.push({ t: "row", l: `#${order.order_number}`, r: order.table_label ? `${labels.table} ${order.table_label}` : order.order_type || "", bold: true });
  m.push({ t: "row", l: new Date(ticket.created_at || Date.now()).toLocaleTimeString(), r: "" });
  m.push({ t: "rule" });
  for (const ki of ticket.items) {
    m.push({ t: "text", text: `${ki.quantity}x ${ki.name}`, bold: true, size: 2 });
    if (tpl.show_modifiers) for (const mod of ki.modifiers || []) m.push({ t: "text", text: `   + ${mod}` });
    if (tpl.show_notes && ki.notes) m.push({ t: "text", text: `   !! ${ki.notes}`, bold: true });
  }
  if (order.notes && tpl.show_notes) { m.push({ t: "rule" }); m.push({ t: "text", text: `!! ${order.notes}`, bold: true }); }
  m.push({ t: "feed", lines: 4 });
  return { doc: "KITCHEN_TICKET", blocks: m, copies: 1 };
}

const wrap = (text, cols) => { const out = []; for (const raw of String(text).split("\n")) { let s = raw; while (s.length > cols) { let cut = s.lastIndexOf(" ", cols); if (cut <= 0) cut = cols; out.push(s.slice(0, cut)); s = s.slice(cut).trimStart(); } out.push(s); } return out; };

// Düz metin çıktısı (ESC/POS sürücüleri ve test için): sabit sütun genişliği; satır asla `cols` karakteri aşmaz.
export function renderText(model, paperWidth = 80) {
  const cols = COLS[paperWidth] || 48, lines = [];
  for (const b of model.blocks) {
    if (b.t === "rule") lines.push("-".repeat(cols));
    else if (b.t === "feed") for (let i = 0; i < b.lines; i++) lines.push("");
    else if (b.t === "text") {
      const w = b.size === 2 ? Math.floor(cols / 2) : cols; // çift boy karakter yarı sütun kaplar
      for (const l of wrap(b.text, w)) lines.push(b.align === "center" ? " ".repeat(Math.max(0, Math.floor((w - l.length) / 2))) + l : l);
    } else if (b.t === "row") {
      const r = String(b.r ?? ""), left = wrap(b.l, Math.max(cols - r.length - 1, 8));
      left.forEach((l, i) => lines.push(i < left.length - 1 || !r ? l : l + " ".repeat(Math.max(1, cols - l.length - r.length)) + r));
    }
  }
  return lines.join("\n");
}
