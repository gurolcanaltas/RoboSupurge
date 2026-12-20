#!/usr/bin/env node
// viewer3d/floors.js ("live" haritası) -> robo/server/static/menubar/room-map.json
// Kullanım: node tools/build_room.js
// Çıktı 0.1 m ızgara: '.' bilinmeyen, '0'/'1'/'2' oda zemini, '#' duvar, 'o' mobilya engeli (zemin üstü).
const fs = require('fs');
const path = require('path');
global.window = {};
// eslint-disable-next-line no-eval
eval(fs.readFileSync(path.join(__dirname, '..', 'viewer3d', 'floors.js'), 'utf8'));
const F = window.FLOORS.find((f) => f.id === 'live');
if (!F) throw new Error('live harita yok');
const { w, h, res, ox, oy } = F;
const cells = Buffer.from(F.cells, 'base64');
const cls = (i) => cells[i] & 3, room = (i) => cells[i] >> 2;

// --- engel kümeleri (viewer3d ile aynı mantık): duvar dışı, zeminle çevrili sınıf-2 öbekleri ---
const seen = new Uint8Array(w * h), N8 = [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]], N4 = N8.slice(0, 4);
const blobCell = new Uint8Array(w * h), blobs = [];
for (let s = 0; s < w * h; s++) {
  if (cls(s) !== 2 || seen[s]) continue;
  const st = [s], list = []; seen[s] = 1;
  while (st.length) {
    const i = st.pop(); list.push(i); const x = i % w, y = (i / w) | 0;
    for (const [dx, dy] of N8) { const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= w || Y >= h) continue; const j = Y * w + X; if (!seen[j] && cls(j) === 2) { seen[j] = 1; st.push(j); } }
  }
  if (list.length < 3 || list.length > 3000) continue;
  const inC = new Set(list); let free = 0, unk = 0, edge = false;
  for (const i of list) { const x = i % w, y = (i / w) | 0; for (const [dx, dy] of N4) { const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= w || Y >= h) { edge = true; continue; } const j = Y * w + X; if (inC.has(j)) continue; const c = cls(j); if (c === 1) free++; else if (c === 0) unk++; } }
  if (edge || free / (free + unk + 1e-9) < 0.85) continue;
  let x0 = w, y0 = h, x1 = 0, y1 = 0;
  for (const i of list) { const x = i % w, y = (i / w) | 0; blobCell[i] = 1; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  blobs.push({ x0: +(ox + x0 * res).toFixed(2), x1: +(ox + (x1 + 1) * res).toFixed(2), y0: +(oy + y0 * res).toFixed(2), y1: +(oy + (y1 + 1) * res).toFixed(2), n: list.length });
}

// --- 0.1 m ızgara (2x2 blok) ---
const K = 2, cw = Math.ceil(w / K), ch = Math.ceil(h / K);
const kind = Array.from({ length: ch }, () => new Array(cw).fill('.'));
for (let cy = 0; cy < ch; cy++) for (let cx = 0; cx < cw; cx++) {
  let wall = 0, floor = 0, blob = 0; const rc = {};
  for (let dy = 0; dy < K; dy++) for (let dx = 0; dx < K; dx++) {
    const x = cx * K + dx, y = cy * K + dy; if (x >= w || y >= h) continue; const i = y * w + x;
    if (cls(i) === 2) { if (blobCell[i]) blob++; else wall++; } else if (cls(i) === 1) { floor++; rc[room(i)] = (rc[room(i)] || 0) + 1; }
  }
  if (wall >= 2) kind[cy][cx] = '#';
  else if (blob >= 2) kind[cy][cx] = 'o';
  else if (floor >= 1 || wall + blob >= 1) {
    if (!floor) continue;
    kind[cy][cx] = Object.entries(rc).sort((a, b) => b[1] - a[1])[0][0];
  }
}
// tek başına duvar gürültüsünü ele
const get = (x, y) => (kind[y] && kind[y][x]) || '.';
for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) if (kind[y][x] === '#') {
  let n = 0; for (const [dx, dy] of N8) if (get(x + dx, y + dy) === '#') n++;
  if (n < 2) kind[y][x] = '.';
}
// y (harita) yukarı büyür: satır 0 = kuzey (en büyük y)
const rows = []; for (let cy = ch - 1; cy >= 0; cy--) rows.push(kind[cy].join(''));
let r0 = 0, r1 = rows.length - 1, c0 = cw, c1 = 0;
const nonEmpty = (s) => /[^.]/.test(s);
while (r0 < r1 && !nonEmpty(rows[r0])) r0++; while (r1 > r0 && !nonEmpty(rows[r1])) r1--;
for (let r = r0; r <= r1; r++) { const a = rows[r].search(/[^.]/), b = rows[r].length - 1 - [...rows[r]].reverse().findIndex((c) => c !== '.'); if (a >= 0) { c0 = Math.min(c0, a); c1 = Math.max(c1, b); } }
const out = rows.slice(r0, r1 + 1).map((s) => s.slice(c0, c1 + 1));
const cell = res * K;
const x0 = +(ox + c0 * cell).toFixed(3), yTop = +(oy + (ch - r0) * cell).toFixed(3);
const pathPts = F.path.filter((_, i) => i % 6 === 0).map(([x, y]) => [+x.toFixed(2), +y.toFixed(2)]);
const json = {
  cell, x0, yTop, w: out[0].length, h: out.length, rows: out,
  rooms: F.rooms.map((r) => ({ id: r.id, name: r.name, pos: r.pos.map((v) => +v.toFixed(2)) })),
  charger: F.charger, blobs, path: pathPts,
  _note: 'Dünya x = harita x, dünya z = -harita y. Satır 0 kuzey (en büyük y).',
};
{ const dst = path.join(__dirname, '..', 'robo', 'server', 'static', 'menubar', 'room-map.json'), tmp = dst + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(json)); fs.renameSync(tmp, dst); }
console.log('ok', json.w, 'x', json.h, 'blobs', blobs.length, 'path', pathPts.length);
console.log(out.join('\n'));
console.log(JSON.stringify({ x0, yTop, charger: F.charger }), JSON.stringify(blobs.filter((b) => b.y1 > -1.6 && b.x0 < 2.6)));
