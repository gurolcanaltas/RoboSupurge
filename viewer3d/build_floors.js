// Tuya/Arçelik RS 9231 kayıtlı kat arşivlerini (TAR'dan çıkarılmış) tek bir floors.js dosyasına çevirir.
// Kullanım: node build_floors.js  (data/maps/saved-*-files klasörlerini okur)
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..', 'data', 'maps');
const FLOORS = [
  { id: 'ust', name: 'Üst Kat', dir: 'saved-1537243150-files' },
  { id: 'alt', name: 'Alt Kat', dir: 'saved-1423379041-files' },
];

function lz4(src, size) { // ham LZ4 blok
  const out = Buffer.alloc(size + 64); let o = 0, p = 0;
  while (p < src.length) {
    const t = src[p++]; let L = t >> 4;
    if (L === 15) { let b; do { b = src[p++]; L += b; } while (b === 255); }
    src.copy(out, o, p, p + L); o += L; p += L; if (p >= src.length) break;
    const off = src[p] | (src[p + 1] << 8); p += 2;
    let M = t & 15; if (M === 15) { let b; do { b = src[p++]; M += b; } while (b === 255); } M += 4;
    if (!off || off > o) throw new Error('LZ4 offset');
    for (let i = 0; i < M; i++) { out[o] = out[o - off]; o++; }
  }
  return out.subarray(0, o);
}

// Grid.map: "GridMap2D Ver 1.5.0" — 0x14: 256 float olasılık tablosu; 0x4c0: W,H; 0x4d4: res, originX, originY;
// metin sonrası: [u32 csz][LZ4] katmanları. Katman 0 = W*H bayt, 127 bilinmiyor, yüksek = boş, düşük = engel.
function readGrid(buf) {
  const W = buf.readInt32LE(0x4c0), H = buf.readInt32LE(0x4c4);
  const res = buf.readFloatLE(0x4d4), ox = buf.readFloatLE(0x4d8), oy = buf.readFloatLE(0x4dc);
  let q = buf.indexOf(0, buf.indexOf('This is GridMap2D')) + 1;
  const csz = buf.readUInt32LE(q);
  const cells = lz4(buf.subarray(q + 4, q + 4 + csz), W * H);
  if (cells.length !== W * H) throw new Error('Grid boyutu');
  return { W, H, res, ox, oy, cells };
}
// segMapFram: 0x2a W, 0x2e H, 0x32 res/ox/oy, 0x3e: LZ4 (ilk token dosyada yok: 0x1f varsayılır) -> oda id (255 = yok)
function readSeg(buf) {
  const W = buf.readInt32LE(0x26), H = buf.readInt32LE(0x2a);
  const raw = lz4(Buffer.concat([Buffer.from([0x1f]), buf.subarray(0x3e)]), W * H + 1);
  return { W, H, ox: buf.readFloatLE(0x32), oy: buf.readFloatLE(0x36), ids: raw.subarray(raw.length - W * H) };
}
// path_map: u32 ts, u32 0, u32 W, u32 H, f32 res, f32 ox, f32 oy, sonra W*H bayt (geçiş yoğunluğu, 5'in katları)
function readCoverage(buf) {
  const W = buf.readUInt32LE(8), H = buf.readUInt32LE(12);
  return { W, H, ox: buf.readFloatLE(20), oy: buf.readFloatLE(24), v: buf.subarray(28, 28 + W * H) };
}
// PathAndPos: f32 x,y,theta (m/rad), f32 0, f32 1, u32 zaman, u32 n, n × (i32 x, i32 y) mm, sonda md5 metni
function readPath(buf) {
  const n = buf.readUInt32LE(24), pts = [];
  for (let i = 0; i < n; i++) pts.push([buf.readInt32LE(28 + i * 8) / 1000, buf.readInt32LE(32 + i * 8) / 1000]);
  return { pose: [buf.readFloatLE(0), buf.readFloatLE(4), buf.readFloatLE(8)], time: buf.readUInt32LE(20), pts };
}
// Charger: u8 bayrak, f64 x, f64 y, f64 theta
function readCharger(buf) { return [buf.readDoubleLE(1), buf.readDoubleLE(9), buf.readDoubleLE(17)]; }

const out = [];
for (const f of FLOORS.filter((q) => fs.existsSync(path.join(ROOT, q.dir, 'Grid.map')))) {   // elle çıkarılmış kat arşivleri isteğe bağlı
  const d = path.join(ROOT, f.dir);
  const g = readGrid(fs.readFileSync(path.join(d, 'Grid.map')));
  const seg = readSeg(fs.readFileSync(path.join(d, 'segMapFram')));
  const cov = readCoverage(fs.readFileSync(path.join(d, 'path_map')));
  const route = readPath(fs.readFileSync(path.join(d, 'PathAndPos')));
  const area = JSON.parse(fs.readFileSync(path.join(d, 'AreaSetting'), 'utf8'));
  const info = JSON.parse(fs.readFileSync(path.join(d, 'CleanInfo.json'), 'utf8'));
  const charger = readCharger(fs.readFileSync(path.join(d, 'Charger')));
  const cls = v => v === 127 ? 0 : v >= 150 ? 1 : v <= 100 ? 2 : 0; // 0 bilinmiyor, 1 zemin, 2 duvar

  // y yönünü doğrula: rota noktaları zemin hücrelerine düşmeli
  const hit = flip => route.pts.reduce((a, [x, y]) => {
    const cx = Math.round((x - g.ox) / g.res), cy0 = Math.round((y - g.oy) / g.res), cy = flip ? g.H - 1 - cy0 : cy0;
    return a + (cx >= 0 && cy >= 0 && cx < g.W && cy < g.H && cls(g.cells[cy * g.W + cx]) === 1 ? 1 : 0);
  }, 0);
  const hA = hit(false), hB = hit(true);
  if (hB > hA) throw new Error('Beklenmeyen y yönü');

  // bilinen hücrelerin sınır kutusuna kırp
  let x0 = g.W, y0 = g.H, x1 = 0, y1 = 0;
  for (let y = 0; y < g.H; y++) for (let x = 0; x < g.W; x++) if (cls(g.cells[y * g.W + x])) {
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  x0 = Math.max(0, x0 - 4); y0 = Math.max(0, y0 - 4); x1 = Math.min(g.W - 1, x1 + 4); y1 = Math.min(g.H - 1, y1 + 4);
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  const cell = Buffer.alloc(w * h), heat = Buffer.alloc(w * h);
  const sdx = Math.round((g.ox - seg.ox) / g.res), sdy = Math.round((g.oy - seg.oy) / g.res);
  const cdx = Math.round((g.ox - cov.ox) / g.res), cdy = Math.round((g.oy - cov.oy) / g.res);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const gx = x + x0, gy = y + y0;
    const c = cls(g.cells[gy * g.W + gx]);
    const sx = gx + sdx, sy = gy + sdy;
    let room = (sx >= 0 && sy >= 0 && sx < seg.W && sy < seg.H) ? seg.ids[sy * seg.W + sx] : 255;
    if (room === 255 || room > 31) room = 0;
    cell[y * w + x] = (room << 2) | c;
    const kx = gx + cdx, ky = gy + cdy;
    heat[y * w + x] = (kx >= 0 && ky >= 0 && kx < cov.W && ky < cov.H) ? cov.v[ky * cov.W + kx] : 0;
  }
  out.push({
    id: f.id, name: f.name, mapId: f.dir.split('-')[1], res: g.res, w, h,
    ox: g.ox + x0 * g.res, oy: g.oy + y0 * g.res, // hücre (0,0)'ın dünya köşesi (m)
    cells: cell.toString('base64'), heat: heat.toString('base64'),
    rooms: area.autoAreaValue.map(a => ({ id: a.id, name: a.name, pos: [a.pos[0] / 1000, a.pos[1] / 1000], type: a.cleanType })),
    path: route.pts.map(([x, y]) => [+x.toFixed(3), +y.toFixed(3)]), pose: route.pose, pathTime: route.time,
    charger, stats: { area: info.AllClean.AllArea, count: info.AllClean.CleanCounts, time: info.AllClean.AllTime, last: info.SingleClean },
  });
  console.log(f.name, `${w}x${h}`, 'rota', route.pts.length, `zemin isabeti ${hA}/${route.pts.length}`, 'oda', area.autoAreaValue.length);
}
// --- Güncel harita: robotun şu an kullandığı harita (Tuya v2 app_map, tools/fetch_live_map.py indirir) ---
// Koordinatlar robotun komut çerçevesiyle aynı: ham birim 5 mm; metre = ham / 200.
// Piksel (px,py) -> x = (px*10 - originX)/200, y = (originY - py*10)/200; pikseller 5 cm.
function readV2(buf) {
  const u16 = o => buf.readUInt16BE(o), s16 = o => buf.readInt16BE(o);
  if (buf[0] !== 2) throw new Error('v2 harita değil');
  const W = u16(4), H = u16(6), ox = s16(8), oy = s16(10), pile = [s16(14), s16(16)];
  const usz = buf.readUInt32BE(18), csz = u16(22);
  const raw = lz4(buf.subarray(24, 24 + csz), usz);
  const px = raw.subarray(0, W * H);
  // odalar: [?][sayı] + 47 baytlık kayıt + köşeler (robo/mapdata.py ile aynı)
  const rb = raw.subarray(W * H), rooms = [];
  if (rb.length >= 2) {
    let o = 2;
    for (let i = 0; i < rb[1] && o + 47 <= rb.length; i++) {
      const r = rb.subarray(o, o + 47), nl = r[26];
      rooms.push({ id: r.readUInt16BE(0), name: r.subarray(27, 27 + nl).toString('utf8') });
      o += 47 + r[46] * 4;
    }
  }
  const p = buf.subarray(24 + csz), pts = [];
  if (p.length >= 13) {
    const n = p.readUIntBE(0, 3);
    for (let i = 0; i < n && 13 + i * 4 + 4 <= p.length; i++) pts.push([p.readInt16BE(13 + i * 4) / 200, p.readInt16BE(15 + i * 4) / 200]);
  }
  return { W, H, ox, oy, pile, px, rooms, pts };
}
const liveFile = path.join(ROOT, 'live-map.bin');
if (fs.existsSync(liveFile)) {
  const L = readV2(fs.readFileSync(liveFile));
  const P = readV2(fs.readFileSync(path.join(ROOT, 'live-path.bin')));
  const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'live-meta.json'), 'utf8'));
  // piksel sınıfları: 241 duvar, (id<<3)|7 oda zemini, 231 odaya atanmamış zemin, 224 dış/bilinmiyor
  const clsOf = v => v === 241 ? 2 : v === 224 || v === 255 ? 0 : 1;
  const roomOf = v => (v & 7) === 7 && v < 224 ? v >> 3 : 0;
  const w = L.W, h = L.H, cell = Buffer.alloc(w * h), acc = {};
  for (let py = 0; py < h; py++) for (let x = 0; x < w; x++) {
    const v = L.px[py * w + x], fy = h - 1 - py, c = clsOf(v), r = c === 1 ? roomOf(v) : 0;
    cell[fy * w + x] = (Math.min(r, 31) << 2) | c;
    if (r) { const a = acc[r] ||= { n: 0, sx: 0, sy: 0 }; a.n++; a.sx += x; a.sy += fy; }
  }
  // oda sınırı temizliği: başka bir odanın içine gömülü küçük oda parçaları (sınırdaki birkaç piksellik
  // karışma) en çok temas ettiği komşu odaya verilir; böylece her oda tek, düzgün bir zemin olur
  const N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]], SMALL = 80; // 80 hücre = 0,2 m²
  let moved = 0;
  for (let pass = 0; pass < 3; pass++) {
    const seen = new Uint8Array(w * h);
    for (let s = 0; s < w * h; s++) {
      if (seen[s] || (cell[s] & 3) !== 1) continue;
      const rid = cell[s] >> 2, comp = [s], touch = {}; seen[s] = 1;
      for (let k = 0; k < comp.length; k++) {
        const i = comp[k], x = i % w, y = (i / w) | 0;
        for (const [dx, dy] of N4) {
          const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
          const j = Y * w + X; if ((cell[j] & 3) !== 1) continue;
          const r2 = cell[j] >> 2;
          if (r2 === rid) { if (!seen[j]) { seen[j] = 1; comp.push(j); } } else touch[r2] = (touch[r2] || 0) + 1;
        }
      }
      const best = Object.entries(touch).sort((a, b) => b[1] - a[1])[0];
      if (comp.length >= SMALL || !best) continue;
      for (const i of comp) cell[i] = (+best[0] << 2) | 1;
      moved += comp.length;
    }
  }
  for (const k in acc) delete acc[k];
  for (let i = 0; i < w * h; i++) {
    const r = cell[i] >> 2; if ((cell[i] & 3) !== 1 || !r) continue;
    const a = acc[r] ||= { n: 0, sx: 0, sy: 0 }; a.n++; a.sx += i % w; a.sy += (i / w) | 0;
  }
  const res = 0.05, fox = -L.ox / 200, foy = (L.oy - h * 10) / 200;
  // şarj: bazı kayıtlarda piksel, bazılarında ham (piksel×10) birimde
  const pileRaw = (L.pile[0] < w && L.pile[1] < h) ? [L.pile[0] * 10, L.pile[1] * 10] : L.pile;
  const charger = [(pileRaw[0] - L.ox) / 200, (L.oy - pileRaw[1]) / 200, 0];
  const onFloor = P.pts.filter(([x, y]) => {
    const cx = Math.floor((x - fox) / res), cy = Math.floor((y - foy) / res);
    return cx >= 0 && cy >= 0 && cx < w && cy < h && (cell[cy * w + cx] & 3) === 1;
  }).length;
  out.unshift({
    id: 'live', name: 'Güncel harita', mapId: 'live', live: true, res, w, h, ox: fox, oy: foy,
    cells: cell.toString('base64'), heat: Buffer.alloc(w * h).toString('base64'),
    rooms: L.rooms.filter(r => acc[r.id]).map(r => ({ id: r.id, name: r.name, pos: [fox + (acc[r.id].sx / acc[r.id].n + 0.5) * res, foy + (acc[r.id].sy / acc[r.id].n + 0.5) * res] })),
    path: P.pts.map(([x, y]) => [+x.toFixed(3), +y.toFixed(3)]), pose: [...charger], pathTime: meta.pathTime,
    charger, record: meta.mapRecord,
    stats: { area: meta.totals.area, count: meta.totals.count, time: (meta.totals.time || 0) * 60, last: { CleanArea: '?' } },
  });
  console.log('Güncel harita', `${w}x${h}`, 'rota', P.pts.length, `zemin isabeti ${onFloor}/${P.pts.length}`, 'oda', L.rooms.length, 'sınırda düzeltilen hücre', moved, 'şarj', charger.map(v => v.toFixed(2)));
}
{ const dst = path.join(__dirname, 'floors.js'), tmp = dst + '.tmp'; fs.writeFileSync(tmp, 'window.FLOORS = ' + JSON.stringify(out) + ';\n'); fs.renameSync(tmp, dst); }
console.log('floors.js', fs.statSync(path.join(__dirname, 'floors.js')).size, 'bayt');
