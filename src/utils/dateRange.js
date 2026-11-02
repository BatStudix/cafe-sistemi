// Rapor tarih aralığı yardımcıları (saf fonksiyonlar; DOM/ağ yok → node ile test edilir).
// "Bugün"ü restoranın saat diliminde hesaplar (yöneticinin tarayıcı saati farklı olabilir).
export function todayInTz(tz) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz || "Europe/Istanbul", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

// preset: today | yesterday | this_week (Pazartesi başlar) | this_month | this_year | custom
export function presetRange(preset, tz, custom = {}) {
  const today = todayInTz(tz);
  const [y, m] = today.split("-");
  switch (preset) {
    case "yesterday": { const d = addDays(today, -1); return { from: d, to: d }; }
    case "this_week": { const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7; return { from: addDays(today, -dow), to: today }; }
    case "this_month": return { from: `${y}-${m}-01`, to: today };
    case "this_year": return { from: `${y}-01-01`, to: today };
    case "custom": return { from: custom.from || today, to: custom.to || today };
    default: return { from: today, to: today };
  }
}


// "2026-09-19" + "23:59" (restoran saat diliminde) -> UTC ISO. DST'ye karşı iki geçişli ofset düzeltmesi.
export function zonedTimeToIso(dateStr, timeStr, tz) {
  const [y, mo, d] = dateStr.split("-").map(Number), [h, mi] = timeStr.split(":").map(Number);
  const wall = Date.UTC(y, mo - 1, d, h, mi, 0);
  const offsetAt = (utcMs) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(new Date(utcMs)).filter((x) => x.type !== "literal").map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - utcMs;
  };
  let utc = wall - offsetAt(wall);
  utc = wall - offsetAt(utc);
  return new Date(utc).toISOString();
}
