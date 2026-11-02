// Müşteri sepeti (QR menü) — saf durum mantığı + localStorage kalıcılığı.
// Fiyatlar burada SADECE gösterim içindir; sipariş toplamı sunucuda (create_customer_order) yeniden hesaplanır.

const modKey = (mods) => mods.map((m) => m.optionValueId).sort().join(",");

export function validateModifiers(groups, selectedIds) {
  const sel = new Set(selectedIds);
  for (const g of groups || []) {
    const values = (g.menu_item_option_values || []).filter((v) => v.is_available !== false);
    const count = values.filter((v) => sel.has(v.id)).length;
    const min = Math.max(g.min_selections || 0, g.is_required ? 1 : 0);
    if (count < min) return { ok: false, group: g, reason: "required" };
    if (count > g.max_selections) return { ok: false, group: g, reason: "max" };
  }
  return { ok: true };
}

export function createCart(storageKey) {
  let lines = [];
  try { lines = JSON.parse(localStorage.getItem(storageKey) || "[]"); if (!Array.isArray(lines)) lines = []; } catch { lines = []; }
  const persist = () => { try { localStorage.setItem(storageKey, JSON.stringify(lines)); } catch { /* özel mod vb. — sepet yine çalışır */ } };
  const lineTotal = (l) => (Number(l.unitPrice) + l.modifiers.reduce((s, m) => s + Number(m.priceDelta || 0), 0)) * l.quantity;
  return {
    get lines() { return lines; },
    count: () => lines.reduce((s, l) => s + l.quantity, 0),
    subtotal: () => Math.round(lines.reduce((s, l) => s + Math.max(0, lineTotal(l)), 0) * 100) / 100,
    lineTotal,
    add({ menuItemId, name, unitPrice, quantity = 1, note = "", modifiers = [] }) {
      const key = `${menuItemId}|${modKey(modifiers)}|${note.trim()}`;
      const existing = lines.find((l) => l.key === key);
      if (existing) existing.quantity = Math.min(99, existing.quantity + quantity);
      else lines.push({ key, menuItemId, name, unitPrice, quantity: Math.min(99, quantity), note: note.trim(), modifiers });
      persist();
    },
    setQuantity(key, q) {
      const l = lines.find((x) => x.key === key);
      if (!l) return;
      if (q <= 0) lines = lines.filter((x) => x.key !== key); else l.quantity = Math.min(99, q);
      persist();
    },
    remove(key) { lines = lines.filter((l) => l.key !== key); persist(); },
    clear() { lines = []; persist(); },
  };
}
