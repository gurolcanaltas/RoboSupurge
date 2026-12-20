// Blok seçimi çekirdeği (viewer3d/index.html buildBlocks/selRects'in saf-JS karşılığı).
// Harita ve popover aynı kodu kullanır. "Kat" nesnesi: { F: {w,h,res,ox,oy,...}, cls(i), room(i) }.
// Blok = B×B karenin içindeki AYNI ODAYA ait zemin hücreleri; duvar/engel/dış alan hiçbir bloğa girmez.

export const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export const roomName = (n) => String(n).replace(/^Room(\d+)$/, 'Oda $1');

// Güncel kat verisinden (floors.js ya da /api/mapedit/live-floor) sınıf/oda erişimcileri
export function prepFloor(F) {
  const cells = b64(F.cells);
  return { F, cells, cls: (i) => cells[i] & 3, room: (i) => cells[i] >> 2 };
}

export const BLOCK_SIZES = [0.25, 0.5, 1];

export function buildBlocks(f, B) {
  const { w, h, res } = f.F, n = Math.max(1, Math.round(B / res));
  const blockOf = new Int32Array(w * h).fill(-1), blocks = [], byKey = new Map();
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; if (f.cls(i) !== 1) continue;
    const r = f.room(i), key = `${(x / n) | 0},${(y / n) | 0},${r}`;
    let bi = byKey.get(key);
    if (bi === undefined) { bi = blocks.length; byKey.set(key, bi); blocks.push({ key, bx: (x / n) | 0, by: (y / n) | 0, room: r, cells: [], sx: 0, sy: 0 }); }
    const b = blocks[bi]; b.cells.push(i); b.sx += x; b.sy += y; blockOf[i] = bi;
  }
  for (const b of blocks) { b.x = f.F.ox + (b.sx / b.cells.length + 0.5) * res; b.y = f.F.oy + (b.sy / b.cells.length + 0.5) * res; }
  return { B, n, blocks, byKey, blockOf };
}

export const inZone = (zones, x, y) => zones.some((z) => x >= z.x1 && x <= z.x2 && y >= z.y1 && y <= z.y2);

// Seçimi (e.sel: blok anahtarları) dikdörtgenlere birleştir (blok ızgarasında açgözlü), her dikdörtgeni içindeki
// seçili zemin hücrelerinin sınırına daralt. Sonuç mm (tamsayı), robotun güncel harita çerçevesinde.
export function selRects(f, e) {
  const { w, res } = f.F, cellsAt = new Map();
  for (const key of e.sel) {
    const bi = e.byKey.get(key); if (bi === undefined) continue;
    const b = e.blocks[bi], k = b.bx + ',' + b.by;
    if (!cellsAt.has(k)) cellsAt.set(k, []);
    cellsAt.get(k).push(...b.cells);
  }
  const left = new Set(cellsAt.keys()), rects = [], mm = (v) => Math.round(v * 1000);
  const keys = [...left].map((k) => k.split(',').map(Number)).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  for (const [bx, by] of keys) {
    if (!left.has(bx + ',' + by)) continue;
    let x2 = bx; while (left.has((x2 + 1) + ',' + by)) x2++;
    let y2 = by;
    for (;;) { let ok = true; for (let x = bx; x <= x2; x++) if (!left.has(x + ',' + (y2 + 1))) { ok = false; break; } if (!ok) break; y2++; }
    let cx0 = Infinity, cy0 = Infinity, cx1 = -Infinity, cy1 = -Infinity;
    for (let y = by; y <= y2; y++) for (let x = bx; x <= x2; x++) {
      for (const i of cellsAt.get(x + ',' + y)) { const X = i % w, Y = (i / w) | 0; cx0 = Math.min(cx0, X); cx1 = Math.max(cx1, X); cy0 = Math.min(cy0, Y); cy1 = Math.max(cy1, Y); }
      left.delete(x + ',' + y);
    }
    rects.push({ x1: mm(f.F.ox + cx0 * res), y1: mm(f.F.oy + cy0 * res), x2: mm(f.F.ox + (cx1 + 1) * res), y2: mm(f.F.oy + (cy1 + 1) * res) });
  }
  return rects;
}

export function selStats(f, e) {
  let cells = 0;
  for (const k of e.sel) { const bi = e.byKey.get(k); if (bi !== undefined) cells += e.blocks[bi].cells.length; }
  return { cells, area: cells * f.F.res * f.F.res };
}

// Sunucu bölge alt sınırı 300 mm: 25 cm bloklar daha küçük dikdörtgen verebilir. Küçük kenarı merkez etrafında
// 300 mm'ye genişlet (harita kapsamı dışına taşmadan). Genişletilemezse hata döner.
export function expandMin(rects, f, min = 300) {
  const { w, h, res, ox, oy } = f.F;
  const e = f.F.extent_mm;   // sunucunun kırpma kapsamı (varsa); yoksa kat sınırları
  const ext = e ? { x1: Math.round(e[0]), y1: Math.round(e[1]), x2: Math.round(e[2]), y2: Math.round(e[3]) } : { x1: Math.round(ox * 1000), y1: Math.round(oy * 1000), x2: Math.round((ox + w * res) * 1000), y2: Math.round((oy + h * res) * 1000) };
  let expanded = 0;
  const fit = (a, b, lo, hi) => {
    if (b - a >= min) return [a, b];
    let c0 = Math.round((a + b) / 2 - min / 2), c1 = c0 + min;
    if (c0 < lo) { c1 += lo - c0; c0 = lo; }
    if (c1 > hi) { c0 -= c1 - hi; c1 = hi; }
    return c0 < lo ? null : [c0, c1];
  };
  const out = [];
  for (const r of rects) {
    const X = fit(r.x1, r.x2, ext.x1, ext.x2), Y = fit(r.y1, r.y2, ext.y1, ext.y2);
    if (!X || !Y) return { error: 'Bölge çok küçük ya da harita dışında (en az 30 cm)', rects: [], expanded };
    if (X[0] !== r.x1 || X[1] !== r.x2 || Y[0] !== r.y1 || Y[1] !== r.y2) expanded++;
    out.push({ x1: X[0], y1: Y[0], x2: X[1], y2: Y[1] });
  }
  return { rects: out, expanded };
}

export const MAX_RECTS = 6;

// Engeller: duvar dışındaki, etrafı zeminle çevrili dolu hücre kümeleri (mobilya, ayak vb.) ve robotun hiç
// giremediği, zeminle çevrili kapalı boşluklar (dolap, kanepe altı gibi). obId: hücre -> engel sırası (-1: yok).
export function detectObstacles(f) {
  const { w, h, res, ox, oy } = f.F, cls = f.cls;
  const obId = new Int32Array(w * h).fill(-1), obstacles = [], seen = new Uint8Array(w * h);
  const N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]], N8 = [...N4, [1, 1], [1, -1], [-1, 1], [-1, -1]];
  const flood = (start, test, conn) => {
    const st = [start], out = []; seen[start] = 1;
    while (st.length) {
      const i = st.pop(); out.push(i); const x = i % w, y = (i / w) | 0;
      for (const [dx, dy] of conn) {
        const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
        const j = Y * w + X; if (!seen[j] && test(j)) { seen[j] = 1; st.push(j); }
      }
    }
    return out;
  };
  const ring = (list) => {
    const inC = new Set(list); let free = 0, unk = 0, occ = 0, edge = false;
    for (const i of list) {
      const x = i % w, y = (i / w) | 0;
      for (const [dx, dy] of N4) {
        const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= w || Y >= h) { edge = true; continue; }
        const j = Y * w + X; if (inC.has(j)) continue;
        const c = cls(j); if (c === 1) free++; else if (c === 0) unk++; else occ++;
      }
    }
    return { free, unk, occ, edge };
  };
  const addOb = (list, kind) => {
    let x0 = w, y0 = h, x1 = 0, y1 = 0;
    for (const i of list) { const x = i % w, y = (i / w) | 0; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); obId[i] = obstacles.length; }
    obstacles.push({ n: obstacles.length + 1, kind, cells: list.sort((a, b) => a - b), key: `${x0},${y0},${x1},${y1}`,
      sx: (x1 - x0 + 1) * res, sy: (y1 - y0 + 1) * res, area: list.length * res * res,
      cx: ox + ((x0 + x1) / 2 + 0.5) * res, cy: oy + ((y0 + y1) / 2 + 0.5) * res,
      defH: kind === 'engel' ? 0.45 : 0.6 });
  };
  for (let i = 0; i < w * h; i++) if (cls(i) === 2 && !seen[i]) {
    const c = flood(i, (j) => cls(j) === 2, N8);
    if (c.length >= 3 && c.length <= 3000) { const r = ring(c); if (!r.edge && r.free / (r.free + r.unk + 1e-9) >= 0.85) addOb(c, 'engel'); }
  }
  for (let i = 0; i < w * h; i++) if (cls(i) === 0 && !seen[i]) {
    const c = flood(i, (j) => cls(j) === 0, N4);
    if (c.length >= 12 && c.length <= 1600) { const r = ring(c); if (!r.edge && r.free >= r.occ && r.free > 0) addOb(c, 'boşluk'); }
  }
  return { obstacles, obId };
}

// Hücre listesi -> satır koşuları [{x, y, len}] (ızgara hücre koordinatı)
export function cellRuns(cells, w) {
  const out = [];
  for (let k = 0; k < cells.length;) {
    const i = cells[k], y = (i / w) | 0; let e = k + 1;
    while (e < cells.length && cells[e] === cells[e - 1] + 1 && ((cells[e] / w) | 0) === y) e++;
    out.push({ x: i % w, y, len: e - k }); k = e;
  }
  return out;
}

// zones.json kat kaydı (Kaydet ve robota gönderimde ortak)
export function floorDoc(F, { zones, B, obs, suction, passes, obstacles, rects }) {
  const mm = (v) => Math.round(v * 1000);
  return {
    floor: F.name, mapId: F.mapId, units: 'mm', frame: F.live ? 'robotun güncel harita koordinatı' : 'eski kayıt (robota gönderilmez)',
    forbidden: zones.map((z) => ({ x1: mm(z.x1), y1: mm(z.y1), x2: mm(z.x2), y2: mm(z.y2), name: z.name || '' })),
    zoneClean: { suction, passes: +passes, blockSize: B, zones: rects },
    obstacles: obstacles.map((ob) => ({ n: ob.n, kind: ob.kind, name: (obs[ob.key] || {}).name || '', heightM: +(obs[ob.key]?.h ?? ob.defH).toFixed(2), sizeM: [+ob.sx.toFixed(2), +ob.sy.toFixed(2)], center: [mm(ob.cx), mm(ob.cy)] })),
    savedAt: new Date().toLocaleString('tr-TR'),
  };
}
