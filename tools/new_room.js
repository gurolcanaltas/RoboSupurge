#!/usr/bin/env node
// Yeni oda iskeleti: LIDAR haritasından (room-map.json) bir odanın dış hattını, kapı ve mobilya adaylarını çıkarır,
// rooms/<slug>/ altına room.json + room.js (ortak yapı taşlarıyla) + BRIEF.md + photos/ yazar ve oda kaydına ekler.
//
//   node tools/new_room.js --list                     LIDAR odalarını ve kayıtlı modelleri listeler
//   node tools/new_room.js <lidar> <slug> ["Ad"]      ör. node tools/new_room.js 2 yatak-odasi "Yatak odası"
//   ... --force                                       var olan room.json/room.js/BRIEF.md üzerine yazar
//
// Sonraki adım: docs/ODA_MODELLEME.md (fotoğraflardan ayrıntılı modelleme istemi ve kontrol listesi).
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const MENUBAR = path.join(ROOT, 'robo', 'server', 'static', 'menubar');
const ROOMS = path.join(MENUBAR, 'rooms');
const args = process.argv.slice(2), force = args.includes('--force'), pos = args.filter((a) => !a.startsWith('--'));

const map = JSON.parse(fs.readFileSync(path.join(MENUBAR, 'room-map.json'), 'utf8'));
const reg = fs.existsSync(path.join(ROOMS, 'index.json')) ? JSON.parse(fs.readFileSync(path.join(ROOMS, 'index.json'), 'utf8')) : { rooms: [] };
let device = '';   // odalar bu cihaza ait: başka cihazla bağlanan bu modelleri görmez, onunkilere de dokunulmaz
try { device = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8')).device?.id || ''; } catch { /* kurulum yok */ }
const mine = (r) => !r.device || r.device === device;
const { cell: C, x0: X0, yTop: YT, w: W, h: H, rows } = map;
const at = (i, j) => (i < 0 || j < 0 || i >= W || j >= H ? '.' : rows[j][i]);
const sx = (i) => +(X0 + i * C).toFixed(3), sz = (j) => +(-YT + j * C).toFixed(3);   // hücre köşesi -> sahne (x, z = -harita y)
const r2 = (v) => Math.round(v * 20) / 20;                                                // 5 cm
const isDigit = (c) => c >= '0' && c <= '9';
const roomName = (d) => { const r = (map.rooms || []).find((q) => String(q.id) === String(d)); return r ? String(r.name).replace(/^Room(\d+)$/, 'Oda $1') : `Oda ${d}`; };
const dockDigit = (() => { if (!map.path?.length) return null; const [x, y] = map.path[0]; const c = at(Math.floor((x - X0) / C), Math.floor((YT - y) / C)); return isDigit(c) ? c : null; })();

if (args.includes('--list') || pos.length < 2) {
  const cnt = {}; for (const r of rows) for (const c of r) if (isDigit(c)) cnt[c] = (cnt[c] || 0) + 1;
  console.log('LIDAR odaları (room-map.json):');
  for (const d of Object.keys(cnt).sort()) {
    const e = reg.rooms.find((r) => mine(r) && String(r.lidar) === d);
    console.log(`  ${d}  ${roomName(d).padEnd(10)} ~${(cnt[d] * C * C).toFixed(1)} m²  ${e ? `model: rooms/${e.slug} (${e.name})` : 'model yok (taslak gösterilir)'}${d === dockDigit ? '  [istasyon]' : ''}`);
  }
  if (pos.length < 2) console.log('\nKullanım: node tools/new_room.js <lidar> <slug> ["Ad"] [--force]');
  process.exit(0);
}

const [digit, slug, nameArg] = pos;
if (!/^[a-z0-9-]+$/.test(slug)) { console.error('slug yalnız küçük harf, rakam ve tire içermeli (ör. yatak-odasi)'); process.exit(1); }
const other = reg.rooms.find((r) => mine(r) && String(r.lidar) === String(digit) && r.slug !== slug);
if (other && !force) { console.error(`LIDAR oda ${digit} zaten rooms/${other.slug} olarak kayıtlı (--force ile yine de oluşturulur)`); process.exit(1); }

// ---- odanın en büyük bağlı parçası ----
let mask = new Uint8Array(W * H);
{ const lab = new Int32Array(W * H).fill(-1); let best = [], id = 0;
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    if (at(i, j) !== digit || lab[j * W + i] >= 0) continue;
    const st = [[i, j]], list = []; lab[j * W + i] = id;
    while (st.length) { const [a, b] = st.pop(); list.push(b * W + a); for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const p = a + dx, q = b + dy; if (at(p, q) === digit && lab[q * W + p] < 0) { lab[q * W + p] = id; st.push([p, q]); } } }
    if (list.length > best.length) best = list; id++;
  }
  if (!best.length) { console.error(`LIDAR haritasında oda ${digit} yok (--list)`); process.exit(1); }
  for (const k of best) mask[k] = 1;
}
// içindeki mobilya izlerini ('o') ve delikleri doldur, 2 hücrelik kapama ile LIDAR gürültüsünü yumuşat
const dil = (m, r) => { const o = new Uint8Array(W * H); for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { if (!m[j * W + i]) continue; for (let b = -r; b <= r; b++) for (let a = -r; a <= r; a++) { const p = i + a, q = j + b; if (p >= 0 && q >= 0 && p < W && q < H) o[q * W + p] = 1; } } return o; };
const ero = (m, r) => { const inv = m.map((v) => 1 - v); return dil(inv, r).map((v) => 1 - v); };
mask = ero(dil(mask, 2), 2);
{ const out = new Uint8Array(W * H), st = []; for (let i = 0; i < W; i++) st.push([i, 0], [i, H - 1]); for (let j = 0; j < H; j++) st.push([0, j], [W - 1, j]);
  while (st.length) { const [i, j] = st.pop(); if (i < 0 || j < 0 || i >= W || j >= H || out[j * W + i] || mask[j * W + i]) continue; out[j * W + i] = 1; st.push([i + 1, j], [i - 1, j], [i, j + 1], [i, j - 1]); }
  for (let k = 0; k < W * H; k++) if (!out[k]) mask[k] = 1; }
const inM = (i, j) => i >= 0 && j >= 0 && i < W && j < H && mask[j * W + i] === 1;

// ---- dış hat: hücre kenarlarını zincirle (iç sağda), en uzun halka, sadeleştir ----
const edges = new Map();   // "x,y" köşe -> sonraki köşe (köşe ızgarası)
for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
  if (!inM(i, j)) continue;
  if (!inM(i, j - 1)) edges.set(`${i},${j}`, [i + 1, j]);
  if (!inM(i + 1, j)) edges.set(`${i + 1},${j}`, [i + 1, j + 1]);
  if (!inM(i, j + 1)) edges.set(`${i + 1},${j + 1}`, [i, j + 1]);
  if (!inM(i - 1, j)) edges.set(`${i},${j + 1}`, [i, j]);
}
let loop = [];
{ const seen = new Set();
  for (const k of edges.keys()) {
    if (seen.has(k)) continue; const pts = []; let cur = k;
    while (!seen.has(cur) && edges.has(cur)) { seen.add(cur); const [a, b] = cur.split(',').map(Number); pts.push([a, b]); const n = edges.get(cur); cur = `${n[0]},${n[1]}`; }
    if (pts.length > loop.length) loop = pts;
  } }
const dp = (pts, eps) => {   // Douglas-Peucker (kapalı halka iki yarıda)
  const rec = (a, b) => { let k = -1, dm = 0; const [x0, y0] = pts[a], [x1, y1] = pts[b], L = Math.hypot(x1 - x0, y1 - y0) || 1;
    for (let i = a + 1; i < b; i++) { const d = Math.abs((x1 - x0) * (y0 - pts[i][1]) - (x0 - pts[i][0]) * (y1 - y0)) / L; if (d > dm) { dm = d; k = i; } }
    return dm > eps ? [...rec(a, k).slice(0, -1), ...rec(k, b)] : [pts[a], pts[b]]; };
  const m = pts.length >> 1; return [...rec(0, m).slice(0, -1), ...rec(m, pts.length - 1).slice(0, -1)];
};
let poly = dp(loop, 1.2).map(([i, j]) => [sx(i), sz(j)]);
// neredeyse eksene paralel kenarları düzelt (±6°), 5 cm'ye yuvarla, ardışık tekrarları at
for (let pass = 0; pass < 2; pass++) for (let i = 0; i < poly.length; i++) {
  const a = poly[i], b = poly[(i + 1) % poly.length], dx = b[0] - a[0], dz = b[1] - a[1];
  if (Math.abs(dx) < Math.abs(dz) * 0.1) b[0] = a[0]; else if (Math.abs(dz) < Math.abs(dx) * 0.1) b[1] = a[1];
}
poly = poly.map(([x, z]) => [r2(x), r2(z)]).filter((p, i, a) => { const q = a[(i + a.length - 1) % a.length]; return p[0] !== q[0] || p[1] !== q[1]; });
let area = 0; for (let i = 0; i < poly.length; i++) { const [x0, z0] = poly[i], [x1, z1] = poly[(i + 1) % poly.length]; area += x0 * z1 - x1 * z0; }
area = Math.abs(area) / 2;
const xs = poly.map((p) => p[0]), zs = poly.map((p) => p[1]), bb = [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)];

// hizalama: motorla aynı yöntem (her satırın ilk / her sütunun ilk zemin hücresinin en sık görülen değeri) -> OX = OZ = 0
const modeOf = (arr) => { const m = new Map(); arr.forEach((v) => m.set(v, (m.get(v) || 0) + 1)); return [...m.entries()].sort((a, b) => b[1] - a[1])[0][0]; };
const rowW = [], colN = [];
for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) if (at(i, j) === digit) { rowW.push(+(X0 + i * C).toFixed(2)); break; }
for (let i = 0; i < W; i++) for (let j = 0; j < H; j++) if (at(i, j) === digit) { colN.push(+(-YT + j * C).toFixed(2)); break; }
const anchor = { west: modeOf(rowW), north: modeOf(colN) };

// kapı adayları: başka bir odanın zeminine komşu sınır hücreleri (kümelenir)
const doorCells = [];
for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) if (at(i, j) === digit) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const c = at(i + dx, j + dy); if (isDigit(c) && c !== digit) { doorCells.push({ i, j, to: c }); break; } }
const doors = [];
for (const d of doorCells) { const g = doors.find((q) => q.to === d.to && q.cells.some((c) => Math.abs(c.i - d.i) <= 2 && Math.abs(c.j - d.j) <= 2)); if (g) g.cells.push(d); else doors.push({ to: d.to, cells: [d] }); }
const doorOut = doors.filter((d) => d.cells.length >= 3).map((d) => { const is = d.cells.map((c) => c.i), js = d.cells.map((c) => c.j);
  const cx_ = (Math.min(...is) + Math.max(...is) + 1) / 2, cz_ = (Math.min(...js) + Math.max(...js) + 1) / 2;
  return { to: d.to, toName: roomName(d.to), at: [r2(X0 + cx_ * C), r2(-YT + cz_ * C)], width: r2(Math.max(Math.max(...is) - Math.min(...is) + 1, Math.max(...js) - Math.min(...js) + 1) * C) }; });

// mobilya adayları: LIDAR engel kümeleri (map.blobs, harita çerçevesi) -> sahne çerçevesi, oda sınır kutusu içinde
const blobs = (map.blobs || []).map((b) => ({ x0: b.x0, x1: b.x1, z0: -b.y1, z1: -b.y0, n: b.n }))
  .filter((b) => b.x0 >= bb[0] - 0.05 && b.x1 <= bb[2] + 0.05 && b.z0 >= bb[1] - 0.05 && b.z1 <= bb[3] + 0.05)
  .map((b) => ({ x0: r2(b.x0), z0: r2(b.z0), x1: r2(b.x1), z1: r2(b.z1), size: `${(b.x1 - b.x0).toFixed(2)} × ${(b.z1 - b.z0).toFixed(2)} m` }));
const dock = dockDigit === String(digit) ? (() => { const [x, y] = map.path[0]; return [r2(x), r2(-y)]; })() : null;

// tavan ışıkları: ~2.7 m ızgara (fotoğraflardaki gerçek armatürlerle değiştirilecek)
const nx = Math.max(1, Math.round((bb[2] - bb[0]) / 2.7)), nz = Math.max(1, Math.round((bb[3] - bb[1]) / 2.7)), ceiling = [];
for (let a = 0; a < nx; a++) for (let b = 0; b < nz; b++) ceiling.push([r2(bb[0] + (a + 0.5) * (bb[2] - bb[0]) / nx), r2(bb[1] + (b + 0.5) * (bb[3] - bb[1]) / nz)]);

// ---- yaz ----
const dir = path.join(ROOMS, slug), name = nameArg || roomName(digit);
fs.mkdirSync(path.join(dir, 'photos'), { recursive: true });
const write = (f, s) => { const p = path.join(dir, f); if (fs.existsSync(p) && !force) { console.log(`  atlandı (var): rooms/${slug}/${f}`); return; } fs.writeFileSync(p, s); console.log(`  yazıldı: rooms/${slug}/${f}`); };
const fmt = (a) => JSON.stringify(a);
write('room.json', `{
  "name": ${JSON.stringify(name)},
  "lidar": ${Number(digit)},
  "notes": "tools/new_room.js ile üretildi; dış hat LIDAR'dan, fotoğraf ölçüleriyle doğrulanmalı.",
  "anchor": ${fmt(anchor)},
  "outline": ${fmt(poly)},
  "lights": {
    "ceiling": ${fmt(ceiling)},
    "ceilingY": 2.3,
    "windows": [],
    "niches": [],
    "lamps": []
  }
}
`);
write('room.js', `// Oda modülü: "${name}" (LIDAR oda ${digit}). Kurallar ve istem: docs/ODA_MODELLEME.md
// Koordinatlar TASARIM ÇERÇEVESİNDE (metre): x doğuya, z güneye (sahne z = -harita y). Ölçüler: rooms/${slug}/BRIEF.md
// Bu iskelet ortak yapı taşlarıyla zemin + duvar + (varsa) istasyon kurar; mobilyalar aşağıdaki bölümlere eklenir.
export default function furnish(k) {
  const def = k.room;   // room.json (motor yükler)
  const { THREE, M, tex, rnd, zone, zp, put, bx, rb, cy, sp, rod, wire, block, zadd, gadd, useGroup, scene,
    floorPoly, wallsFromOutline, dockStation, makeWall, zoneWall, nicheRect, leanPlane, monitorGlow,
    WHITE, BLACK, BLACK2, STEEL, WALNUT, WALNUT_D, OAKB, RED, SILV, GLASS, LIGHTM, sheer, ROPE } = k;

  // ---- zemin ve duvarlar (dış hat room.json'da) ----
  useGroup(scene); zone(0, 0, 0);
  floorPoly(def.outline);
  // Kapı/pencere açıklıkları: BRIEF.md'deki kapı adaylarından ve fotoğraflardan (at: iç yüzdeki orta nokta)
  const OPENINGS = [
${doorOut.map((d) => `    { at: ${fmt(d.at)}, width: ${Math.max(0.8, d.width)}, height: 2.05 },   // -> ${d.toName}`).join('\n')}
  ];
  wallsFromOutline(def.outline, { h: 2.3, openings: OPENINGS });
  useGroup(scene); zone(0, 0, 0);

  // ---- mobilyalar (her biri: zone(x, z, yön) -> yerel modelleme -> block(...) -> zone(0, 0, 0)) ----
  // LIDAR mobilya adayları BRIEF.md'de. Örnek:
  // zone(1.20, -0.50, 0); rb(WALNUT, -0.80, 0.80, 0.72, 0.75, -0.40, 0.40); block(-0.80, -0.40, 0.80, 0.40); zone(0, 0, 0);

  // ---- şarj istasyonu ----
${dock ? `  const st = dockStation(${dock[0]}, ${dock[1]}, 0);   // yön fotoğraftan düzeltilmeli (robot kuleye bakar)
  return { DOCK: st.DOCK, dockLed: st.dockLed, hooks: {} };` : `  // istasyon bu odada değil: robot odanın ortasında bekler
  const c = [${r2((bb[0] + bb[2]) / 2)}, ${r2((bb[1] + bb[3]) / 2)}], p = zp(c[0], 0, c[1]);
  const dockLed = new THREE.Mesh(new THREE.BoxGeometry(0.01, 0.01, 0.01), new THREE.MeshStandardMaterial()); dockLed.visible = false;
  return { DOCK: { x: p.x, z: p.z, ax: p.x, az: p.z, yaw: 0 }, dockLed, hooks: {} };`}
}
`);
write('BRIEF.md', `# ${name} — modelleme özeti

Üretildi: \`node tools/new_room.js ${digit} ${slug}\` (${new Date().toISOString().slice(0, 10)}). Yöntem ve istem: \`docs/ODA_MODELLEME.md\`.

## LIDAR ölçüleri (tasarım çerçevesi, metre; x doğuya, z güneye)

- Alan: **~${area.toFixed(1)} m²**, sınır kutusu x ${bb[0]}…${bb[2]} (${(bb[2] - bb[0]).toFixed(2)} m), z ${bb[1]}…${bb[3]} (${(bb[3] - bb[1]).toFixed(2)} m)
- Dış hat (${poly.length} köşe, room.json \`outline\`): \`${fmt(poly)}\`
- Hizalama: batı iç yüz x=${anchor.west}, kuzey iç yüz z=${anchor.north}
- Şarj istasyonu: ${dock ? `bu odada, yaklaşık ${fmt(dock)}` : 'bu odada değil'}

## Kapı adayları (başka odaya açılan sınır)

${doorOut.length ? doorOut.map((d) => `- ${d.toName} yönüne: orta ${fmt(d.at)}, genişlik ~${d.width} m`).join('\n') : '- bulunamadı (kapı kapalıyken tarandıysa fotoğraftan eklenir)'}

## Mobilya adayları (LIDAR engel kümeleri; robotun gördüğü ayak/taban izleri)

${blobs.length ? blobs.map((b) => `- x ${b.x0}…${b.x1}, z ${b.z0}…${b.z1} (${b.size})`).join('\n') : '- yok'}

## Fotoğraf listesi (\`rooms/${slug}/photos/\`)

- [ ] Her duvar karşıdan, düz (4+ kare); kapı ve pencereler tam görünür
- [ ] Dört köşeden çapraz genel görünüm
- [ ] Her büyük mobilya önden ve yandan; mümkünse yanında metre ya da bilinen ölçülü nesne
- [ ] Zemin (parke/halı deseni), tavan armatürleri, lambalar
- [ ] Şarj istasyonu ve çevresi
- [ ] Ölçü notları: tavan yüksekliği, kapı/pencere genişlik-yükseklik-denizlik, büyük mobilya en×derinlik×yükseklik
`);
if (!reg.rooms.find((r) => r.slug === slug)) {
  reg.rooms = reg.rooms.filter((r) => !(force && mine(r) && String(r.lidar) === String(digit)));
  reg.rooms.push({ slug, name, lidar: Number(digit), ...(device && { device }) });
  fs.writeFileSync(path.join(ROOMS, 'index.json'), JSON.stringify(reg, null, 2) + '\n');
  console.log(`  kayda eklendi: rooms/index.json (${slug})`);
}
console.log(`\n${name}: ~${area.toFixed(1)} m², ${poly.length} köşe, ${doorOut.length} kapı adayı, ${blobs.length} mobilya adayı.`);
console.log(`Önizleme: menü çubuğu paneli ya da http://127.0.0.1:8787/menubar/index.html?room=${slug}`);
