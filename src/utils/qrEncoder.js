// Yerel QR kod üreticisi (bağımlılıksız). Masa QR bağlantıları gizli bir token içerir; bu yüzden üçüncü taraf
// bir QR servisine GÖNDERİLMEZ — modül matrisi tarayıcıda üretilir. Bayt modu (UTF-8), sürüm 1–40, ECC L/M/Q/H,
// otomatik maske seçimi. Algoritma ISO/IEC 18004 (Reed–Solomon GF(256), 0x11D).

const ECC_LEVELS = { L: 0, M: 1, Q: 2, H: 3 };
const FORMAT_BITS = { L: 1, M: 0, Q: 3, H: 2 };
// Sürüm başına, ECC seviyesine göre [blok başı ECC bayt sayısı, blok sayısı] (L, M, Q, H)
const ECC_CODEWORDS_PER_BLOCK = [
  [7, 10, 13, 17], [10, 16, 22, 28], [15, 26, 18, 22], [20, 18, 26, 16], [26, 24, 18, 22], [18, 16, 24, 28], [20, 18, 18, 26],
  [24, 22, 22, 26], [30, 22, 20, 24], [18, 26, 24, 28], [20, 30, 28, 24], [24, 22, 26, 28], [26, 22, 24, 22], [30, 24, 20, 24],
  [22, 24, 30, 24], [24, 28, 24, 30], [28, 28, 28, 28], [30, 26, 28, 28], [28, 26, 26, 26], [28, 26, 30, 28], [28, 26, 28, 30],
  [28, 28, 30, 24], [30, 28, 30, 30], [30, 28, 30, 30], [26, 28, 30, 30], [28, 28, 30, 30], [30, 28, 30, 30], [30, 28, 30, 30],
  [30, 28, 30, 30], [30, 28, 30, 30], [30, 28, 30, 30], [30, 28, 30, 30], [30, 28, 30, 30], [30, 28, 30, 30], [30, 28, 30, 30],
  [30, 28, 30, 30], [30, 28, 30, 30], [30, 28, 30, 30], [30, 28, 30, 30], [30, 28, 30, 30],
];
const NUM_BLOCKS = [
  [1, 1, 1, 1], [1, 1, 1, 1], [1, 1, 2, 2], [1, 2, 2, 4], [1, 2, 4, 4], [2, 4, 4, 4], [2, 4, 6, 5], [2, 4, 6, 6], [2, 5, 8, 8],
  [4, 5, 8, 8], [4, 5, 8, 11], [4, 8, 10, 11], [4, 9, 12, 16], [4, 9, 16, 16], [6, 10, 12, 18], [6, 10, 17, 16], [6, 11, 16, 19],
  [6, 13, 18, 21], [7, 14, 21, 25], [8, 16, 20, 25], [8, 17, 23, 25], [9, 17, 23, 34], [9, 18, 25, 30], [10, 20, 27, 32],
  [12, 21, 29, 35], [12, 23, 34, 37], [12, 25, 34, 40], [13, 26, 35, 42], [14, 28, 38, 45], [15, 29, 40, 48], [16, 31, 43, 51],
  [17, 33, 45, 54], [18, 35, 48, 57], [19, 37, 51, 60], [19, 38, 53, 63], [20, 40, 56, 66], [21, 43, 59, 70], [22, 45, 62, 74],
  [24, 47, 65, 77], [25, 49, 68, 81],
];

const numRawDataModules = (ver) => {
  let r = (16 * ver + 128) * ver + 64;
  if (ver >= 2) { const n = Math.floor(ver / 7) + 2; r -= (25 * n - 10) * n - 55; if (ver >= 7) r -= 36; }
  return r;
};
const numDataCodewords = (ver, ecc) => Math.floor(numRawDataModules(ver) / 8) - ECC_CODEWORDS_PER_BLOCK[ver - 1][ecc] * NUM_BLOCKS[ver - 1][ecc];

// ---- Reed–Solomon
function rsMultiply(x, y) { let z = 0; for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11d); z ^= ((y >>> i) & 1) * x; } return z; }
function rsDivisor(degree) {
  const result = new Array(degree).fill(0); result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) { for (let j = 0; j < result.length; j++) { result[j] = rsMultiply(result[j], root); if (j + 1 < result.length) result[j] ^= result[j + 1]; } root = rsMultiply(root, 0x02); }
  return result;
}
function rsRemainder(data, divisor) {
  const result = divisor.map(() => 0);
  for (const b of data) { const factor = b ^ result.shift(); result.push(0); divisor.forEach((coef, i) => { result[i] ^= rsMultiply(coef, factor); }); }
  return result;
}

function alignmentPositions(ver) {
  if (ver === 1) return [];
  const n = Math.floor(ver / 7) + 2;
  const step = ver === 32 ? 26 : Math.ceil((ver * 4 + 4) / (n * 2 - 2)) * 2;
  const res = [6];
  for (let pos = ver * 4 + 10; res.length < n; pos -= step) res.splice(1, 0, pos);
  return res;
}

function addEccAndInterleave(data, ver, ecc) {
  const numBlocks = NUM_BLOCKS[ver - 1][ecc], blockEcc = ECC_CODEWORDS_PER_BLOCK[ver - 1][ecc];
  const rawCodewords = Math.floor(numRawDataModules(ver) / 8);
  const numShort = numBlocks - (rawCodewords % numBlocks), shortLen = Math.floor(rawCodewords / numBlocks);
  const blocks = [], div = rsDivisor(blockEcc);
  for (let i = 0, k = 0; i < numBlocks; i++) {
    const dat = data.slice(k, k + shortLen - blockEcc + (i < numShort ? 0 : 1)); k += dat.length;
    const e = rsRemainder(dat, div);
    if (i < numShort) dat.push(0);
    blocks.push(dat.concat(e));
  }
  const out = [];
  for (let i = 0; i < blocks[0].length; i++) blocks.forEach((b, j) => { if (i !== shortLen - blockEcc || j >= numShort) out.push(b[i]); });
  return out;
}

export function encodeQr(text, eccName = "M") {
  const ecc = ECC_LEVELS[eccName] ?? 1;
  const bytes = [...new TextEncoder().encode(String(text))];
  // sürümü seç
  let ver = 1, usedBits = 0;
  for (; ; ver++) {
    if (ver > 40) throw new Error("QR_TOO_LONG");
    const lenBits = ver < 10 ? 8 : 16;
    usedBits = 4 + lenBits + bytes.length * 8;
    if (usedBits <= numDataCodewords(ver, ecc) * 8) break;
  }
  const bits = [];
  const put = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
  put(0b0100, 4); put(bytes.length, ver < 10 ? 8 : 16); bytes.forEach((b) => put(b, 8));
  const capBits = numDataCodewords(ver, ecc) * 8;
  put(0, Math.min(4, capBits - bits.length)); put(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < capBits; pad ^= 0xec ^ 0x11) put(pad, 8);
  const data = []; for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(""), 2));
  const all = addEccAndInterleave(data, ver, ecc);

  const size = ver * 4 + 17;
  const modules = Array.from({ length: size }, () => new Array(size).fill(false));
  const isFn = Array.from({ length: size }, () => new Array(size).fill(false));
  const setFn = (x, y, dark) => { modules[y][x] = dark; isFn[y][x] = true; };

  for (let i = 0; i < size; i++) { setFn(6, i, i % 2 === 0); setFn(i, 6, i % 2 === 0); }
  const finder = (cx, cy) => { for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const d = Math.max(Math.abs(dx), Math.abs(dy)), x = cx + dx, y = cy + dy; if (x >= 0 && x < size && y >= 0 && y < size) setFn(x, y, d !== 2 && d !== 4); } };
  finder(3, 3); finder(size - 4, 3); finder(3, size - 4);
  const al = alignmentPositions(ver);
  al.forEach((ax, i) => al.forEach((ay, j) => { if ((i === 0 && j === 0) || (i === 0 && j === al.length - 1) || (i === al.length - 1 && j === 0)) return; for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) setFn(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1); }));

  const drawFormat = (mask) => {
    const d = (FORMAT_BITS[eccName] << 3) | mask; let rem = d;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const fmt = ((d << 10) | rem) ^ 0x5412, g = (i) => ((fmt >>> i) & 1) !== 0;
    for (let i = 0; i <= 5; i++) setFn(8, i, g(i));
    setFn(8, 7, g(6)); setFn(8, 8, g(7)); setFn(7, 8, g(8));
    for (let i = 9; i < 15; i++) setFn(14 - i, 8, g(i));
    for (let i = 0; i < 8; i++) setFn(size - 1 - i, 8, g(i));
    for (let i = 8; i < 15; i++) setFn(8, size - 15 + i, g(i));
    setFn(8, size - 8, true);
  };
  drawFormat(0);
  if (ver >= 7) {
    let rem = ver; for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const bitsV = (ver << 12) | rem;
    for (let i = 0; i < 18; i++) { const bit = ((bitsV >>> i) & 1) !== 0, a = size - 11 + (i % 3), b = Math.floor(i / 3); setFn(a, b, bit); setFn(b, a, bit); }
  }

  // veri modüllerini zikzak yerleştir
  let bitIdx = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) for (let j = 0; j < 2; j++) {
      const x = right - j, upward = ((right + 1) & 2) === 0, y = upward ? size - 1 - vert : vert;
      if (!isFn[y][x] && bitIdx < all.length * 8) { modules[y][x] = ((all[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) !== 0; bitIdx++; }
    }
  }

  const applyMask = (mask) => {
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const inv = [(x + y) % 2 === 0, y % 2 === 0, x % 3 === 0, (x + y) % 3 === 0, (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, ((x * y) % 2) + ((x * y) % 3) === 0, (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (((x + y) % 2) + ((x * y) % 3)) % 2 === 0][mask];
      if (!isFn[y][x] && inv) modules[y][x] = !modules[y][x];
    }
  };
  const penalty = () => {
    let p = 0;
    const runs = (line) => { let s = 0, run = 1; for (let i = 1; i <= line.length; i++) { if (i < line.length && line[i] === line[i - 1]) run++; else { if (run >= 5) s += 3 + (run - 5); run = 1; } } return s; };
    const finderLike = (line) => { let s = 0; const pat1 = "10111010000", pat2 = "00001011101", str = line.map((v) => (v ? "1" : "0")).join(""); for (let i = 0; i + 11 <= str.length; i++) { const sub = str.substr(i, 11); if (sub === pat1 || sub === pat2) s += 40; } return s; };
    for (let y = 0; y < size; y++) { p += runs(modules[y]) + finderLike(modules[y]); }
    for (let x = 0; x < size; x++) { const col = modules.map((r) => r[x]); p += runs(col) + finderLike(col); }
    for (let y = 0; y < size - 1; y++) for (let x = 0; x < size - 1; x++) { const c = modules[y][x]; if (c === modules[y][x + 1] && c === modules[y + 1][x] && c === modules[y + 1][x + 1]) p += 3; }
    let dark = 0; modules.forEach((r) => r.forEach((v) => { if (v) dark++; }));
    p += Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;
    return p;
  };
  let best = 0, bestP = Infinity;
  for (let m = 0; m < 8; m++) { applyMask(m); drawFormat(m); const p = penalty(); if (p < bestP) { bestP = p; best = m; } applyMask(m); }
  applyMask(best); drawFormat(best);
  return { size, modules, version: ver };
}

/** QR'ı <canvas>'a çizer (koyu modüller `color`, arka plan beyaz). Dönen değer: kenar boşluğu dahil piksel boyutu. */
export function drawQrToCanvas(ctx, text, { x = 0, y = 0, size = 480, color = "#000000", ecc = "M", quiet = 2 } = {}) {
  const { size: n, modules } = encodeQr(text, ecc);
  const cell = size / (n + quiet * 2);
  ctx.fillStyle = "#FFFFFF"; ctx.fillRect(x, y, size, size);
  ctx.fillStyle = color;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (modules[r][c]) ctx.fillRect(x + (c + quiet) * cell, y + (r + quiet) * cell, Math.ceil(cell), Math.ceil(cell));
}
