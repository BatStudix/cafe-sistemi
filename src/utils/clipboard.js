// Panoya kopyalama. navigator.clipboard yalnızca GÜVENLİ bağlamda (https veya localhost) vardır; http://[::]:8123 gibi
// adreslerde `undefined` olur. Bu durumda eski (execCommand) yönteme düşülür; o da olmazsa hata fırlatılır.
export async function copyText(text) {
  const value = String(text ?? "");
  if (navigator.clipboard?.writeText && window.isSecureContext) {
    try { await navigator.clipboard.writeText(value); return; } catch { /* izin reddedildi → yedek yöntem */ }
  }
  const ta = document.createElement("textarea");
  ta.value = value; ta.setAttribute("readonly", ""); ta.style.cssText = "position:fixed;top:-1000px;opacity:0";
  document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, value.length);
  let ok = false;
  try { ok = document.execCommand("copy"); } finally { ta.remove(); }
  if (!ok) throw new Error("COPY_UNAVAILABLE");
}
