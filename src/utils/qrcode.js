// QR kod üretimi tamamen İSTEMCİDE yapılır (bkz. qrEncoder.js). Masa bağlantıları gizli bir token taşıdığı için
// üçüncü taraf bir QR servisine gönderilmez; harici servis kesintisi de menüyü etkilemez. Orta ikon/logo ve masa adı
// <canvas> üzerinde birleştirilir.
import { drawQrToCanvas } from "./qrEncoder.js";

// Restoranın seçebileceği hazır orta-ikon seçenekleri (işletme türüne göre).
export const QR_ICON_PRESETS = ["☕", "🍽️", "🍕", "🍔", "🍰", "🍹", "🏨", "🍜"];

// Hazır QR renk seçenekleri (hex, # işaretsiz).
export const QR_COLOR_PRESETS = [
  { id: "brown", label: "Kahve", hex: "5C3A21" },
  { id: "black", label: "Siyah", hex: "000000" },
  { id: "green", label: "Şişe Yeşili", hex: "0C1512" },
  { id: "brass", label: "Altın", hex: "8C6D1A" },
  { id: "red", label: "Kırmızı", hex: "8B2E2E" },
];

export function safeFileName(s) {
  return String(s || "qr").trim().replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "qr";
}

// data: URL'ler için tarayıcı uyumlu indirme (bazı tarayıcılar DOM'a
// eklenmemiş <a> üzerinde .click()'i güvenilir tetiklemez).
export function triggerDownload(dataUrl, filename) {
  const a = document.createElement("a");
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

// Masaya özel menü linki. Token, hash (#) içinde taşınır: sunucu access
// log'larına ve Referer header'ına düşmez. Okunabilirlik için restoran
// slug'ı öne eklenir; çözümleme (parseQrTokenFromUrl) her zaman hash'in
// sonundaki 32 hex karakteri (UUID, tiresiz) alır — slug ne olursa olsun
// güvenilir şekilde çalışır. Giriş/oturum GEREKMEZ: qr_token tek başına
// (bkz. get_table_by_qr_token RPC) o masayı ve restoranı tanımlamaya yeter.
export function buildTableMenuUrl(restaurantSlug, qrToken) {
  const compactToken = qrToken.replace(/-/g, "");
  const slugPart = (restaurantSlug || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const base = `${window.location.origin}/pages/menu.html`;
  return `${base}#${slugPart}${compactToken}`;
}

// Bir menü linkinden (yeni hash formatı veya eski ?t=/?table= formatı) qr_token'ı çıkarır.
export function parseQrTokenFromUrl() {
  const hex32 = window.location.hash.match(/[0-9a-fA-F]{32}$/);
  if (hex32) {
    const h = hex32[0];
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }
  const params = new URLSearchParams(window.location.search);
  return params.get("t") || params.get("table") || null;
}

// Uzak bir görseli <canvas> üzerinde güvenle kullanılabilecek bir Image'a
// çevirir. fetch()+blob: URL kullanılır çünkü doğrudan <img src="https://...">
// çizmek "tainted canvas" hatası verir (blob: URL'ler aynı-kökenli sayılır).
async function loadImageFromUrl(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error("Görsel alınamadı");
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  try {
    return await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = objectUrl;
    });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

// Restoranın seçtiği stile göre (orta ikon/logo + renk) ve isteğe bağlı masa
// etiketiyle birlikte tek bir PNG üretir. Ortaya bir rozet eklendiğinde QR'ın
// kendisi yüksek hata düzeltmeli (ecc=H, ~%30 hasar toleransı) istenir —
// böylece rozet taramayı bozmaz.
export async function buildStyledQrDataUrl(text, { icon, logoUrl, color = "000000", label, size = 480 } = {}) {
  const hasBadge = !!(icon || logoUrl);
  const padding = 32, labelHeight = label ? 56 : 0;
  const canvas = document.createElement("canvas");
  canvas.width = size + padding * 2;
  canvas.height = size + labelHeight + padding * 2;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  if (label) {
    ctx.fillStyle = "#10201A";
    ctx.font = "600 32px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(String(label), canvas.width / 2, padding + 36);
  }

  const qrTop = labelHeight + padding;
  drawQrToCanvas(ctx, text, { x: padding, y: qrTop, size, color: `#${color}`, ecc: hasBadge ? "H" : "M", quiet: 0 });

  if (hasBadge) {
    const cx = padding + size / 2, cy = qrTop + size / 2;
    const r = size * 0.16;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = "#FFFFFF";
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = `#${color}`;
    ctx.stroke();

    if (logoUrl) {
      try {
        const logoImg = await loadImageFromUrl(logoUrl);
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, r - 6, 0, Math.PI * 2);
        ctx.clip();
        ctx.drawImage(logoImg, cx - (r - 6), cy - (r - 6), (r - 6) * 2, (r - 6) * 2);
        ctx.restore();
      } catch {
        // logo yüklenemezse sessizce ikon/boş rozete düş
      }
    } else if (icon) {
      ctx.font = `${r * 1.15}px sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(icon, cx, cy + 2);
    }
  }

  return canvas.toDataURL("image/png");
}
