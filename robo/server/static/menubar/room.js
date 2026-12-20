// RoboBar 3B oda: gerçek LIDAR haritasından (room-map.json) kurulan çatı katı + animasyonlu robot süpürge.
// Harita: dünya x = harita x, dünya z = -harita y. Kamera kuzeyden bakar; kameraya dönük duvarlar otomatik alçalır (dollhouse).
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import * as BL from './blocks.js';
import { myRooms, setup } from './registry.js';

// Harita çerçevesi (metre, x sağa, y yukarı) <-> sahne: sahne x = harita x, sahne z = -harita y (dönüş/ayna yok).
export const mapToScene = (mx, my) => [mx, -my];
export const sceneToMap = (sx, sz) => [sx, -sz];

export function createRoom(container, opts = {}) {
  let impl = null, auto = opts.autoRotate !== false, visible = true;
  const queue = new Map();   // yükleme bitmeden gelen çağrıların son değeri
  const call = (name, ...args) => { if (impl) return impl[name]?.(...args); queue.set(name, args); };
  const api = {
    setActivity: (a) => call('setActivity', a),
    setLive: (d) => call('setLive', d),
    resetView: () => call('resetView'),
    setAutoRotate(v) { auto = !!v; call('setAutoRotate', v); },
    setVisible(v) { visible = !!v; call('setVisible', v); },
    setSelectMode: (m) => call('setSelectMode', m),
    highlightRooms: (ids) => call('highlightRooms', ids),
    setView: (k) => call('setView', k),
    setBlockSize: (B) => call('setBlockSize', B),
    selectRoomBlocks: (id) => call('selectRoomBlocks', id),
    undoBlocks: () => call('undoBlocks'),
    clearBlocks: () => call('clearBlocks'),
    setBlockSelection: (keys) => call('setBlockSelection', keys),
    setZones: (zones) => call('setZones', zones),
    setObstacleState: (s) => call('setObstacleState', s),
    setLighting: (m) => call('setLighting', m),
    setRouteVisible: (v) => call('setRouteVisible', v),
    setLabelsVisible: (v) => call('setLabelsVisible', v),
    reloadFloor: () => call('reloadFloor'),
    blockState: () => call('blockState'),
    selfCheck: () => impl?.selfCheck(),
    get debug() { return impl?.debug; },
    get lighting() { return impl?.lighting; },
    get room() { return current; },
    rooms: () => roomList,
    // başka odaya geç: oda kaydındaki slug ya da "lidar:<rakam>" (modeli olmayan oda taslak olarak kurulur)
    setRoom(key) { if (map && key !== current?.key) load(key); },
    dispose() { impl?.dispose(); },
  };
  let map = null, current = null, roomList = [];
  const replay = new Map();   // oda değişince yeniden uygulanacak son durum (seçim modu, ışık, görünürlük…)
  const keep = ['setActivity', 'setAutoRotate', 'setLighting', 'setRouteVisible', 'setLabelsVisible', 'setZones', 'setObstacleState'];
  async function load(key) {
    try {
      const room = await loadRoomDef(map, key);
      if (impl) { impl.dispose(); impl = null; }
      impl = build(container, { ...opts, autoRotate: auto }, map, room); impl.setVisible(visible);
      current = { key: room.key, slug: room.slug, lidar: room.lidar, name: room.name };
      for (const [name, args] of new Map([...replay, ...queue])) impl[name]?.(...args);
      queue.clear();
      roomList = await listRooms(map, current);
      opts.onRoom?.(current, roomList);
      opts.onReady?.(map);
    } catch (e) {
      console.error(e); const d = document.createElement('div'); d.className = 'loading'; d.textContent = '3B oda yüklenemedi: ' + e.message; container.appendChild(d);
    }
  }
  // bu çağrıların son değeri oda değişiminde yeni sahneye yeniden uygulanır
  for (const n of keep) { const f = api[n]; api[n] = (...a) => { replay.set(n, a); return f.apply(api, a); }; }
  // Harita henüz yoksa (yeni kullanıcı) açıklama gösterilir, sunucudan kurması istenir ve gelene kadar beklenir.
  let note = null, asked = false, gone = false, waitTimer = 0;
  async function start() {
    if (gone) return;
    let res = null;
    try { res = await fetch(new URL('room-map.json', import.meta.url), { cache: 'no-store' }); } catch (_) { /* sunucu kapalı */ }
    if (res?.ok) {
      try { map = await res.json(); } catch (e) { console.error(e); return say('3B harita okunamadı: ' + e.message); }
      note?.remove(); note = null;
      return load(opts.room || null);
    }
    const { configured } = await setup;
    if (configured === false) return say('Robot henüz bağlı değil. Ayarlar → Tuya hesabı bölümünden anahtarlarınızı girin.');
    let status = null;
    try {
      const r = await fetch('/api/mapedit/live', { method: asked ? 'GET' : 'POST' });
      if (r.ok) status = await r.json();
    } catch (_) { /* sunucu kapalı */ }
    asked = true;
    say(status?.error ? `Harita henüz alınamadı: ${status.error}` : 'Harita hazırlanıyor… Robotun en az bir temizlik kaydı olmalı.');
    waitTimer = setTimeout(start, 8000);
  }
  function say(text) {
    if (!note) { note = document.createElement('div'); note.className = 'loading'; note.style.cssText = 'padding:0 24px;text-align:center'; container.appendChild(note); }
    note.textContent = text;
  }
  api.dispose = () => { gone = true; clearTimeout(waitTimer); impl?.dispose(); };
  start();
  return api;
}

// ---------- oda kaydı (rooms/index.json, yalnız bağlı cihaza ait olanlar: registry.js) ----------
const ROOMS_URL = new URL('rooms/', import.meta.url);
const lidarDigits = (map) => { const s = new Set(); for (const r of map.rows) for (const c of r) if (c >= '0' && c <= '9') s.add(c); return s; };
function dockDigit(map) {   // istasyonun (rota başlangıcı) bulunduğu oda rakamı
  if (!map.path?.length) return null;
  const [x, y] = map.path[0], i = Math.floor((x - map.x0) / map.cell), j = Math.floor((map.yTop - y) / map.cell), c = map.rows[j]?.[i];
  return c >= '0' && c <= '9' ? c : null;
}
const lidarName = (map, d) => { const r = (map.rooms || []).find((q) => String(q.id) === String(d)); return r ? String(r.name).replace(/^Room(\d+)$/, 'Oda $1') : `Oda ${d}`; };
async function loadRoomDef(map, key) {
  const reg = await myRooms();
  // elle modellenmiş odası olmayan kullanıcı: varsayılan görünüm tüm ev (yalnız zemin + duvarlar)
  if (key === 'all' || (!reg.length && !key?.startsWith('lidar:'))) return { key: 'all', slug: null, lidar: null, whole: true, name: 'Tüm ev' };
  let entry = key ? reg.find((r) => r.slug === key) : null;
  let lidar = entry?.lidar ?? (key?.startsWith('lidar:') ? key.slice(6) : null);
  if (lidar == null) lidar = dockDigit(map);
  if (!entry && lidar != null) entry = reg.find((r) => String(r.lidar) === String(lidar));
  if (!entry) return { key: `lidar:${lidar}`, slug: null, lidar, name: lidarName(map, lidar) };
  const base = new URL(entry.slug + '/', ROOMS_URL);
  const def = await (await fetch(new URL('room.json', base), { cache: 'no-store' })).json();
  const mod = await import(new URL('room.js', base).href);
  return { ...def, key: entry.slug, slug: entry.slug, name: entry.name || def.name, lidar: def.lidar ?? entry.lidar, furnish: mod.default };
}
async function listRooms(map, current) {   // LIDAR'daki her oda + modeli olup olmadığı
  const reg = await myRooms(), digits = lidarDigits(map);
  const list = [...digits].sort().map((d) => {
    const e = reg.find((r) => String(r.lidar) === d);
    return { key: e ? e.slug : `lidar:${d}`, lidar: d, name: e?.name || lidarName(map, d), draft: !!reg.length && !e, current: current?.lidar != null && String(current.lidar) === d };
  });
  if (!reg.length && list.length > 1) list.unshift({ key: 'all', lidar: null, name: 'Tüm ev', draft: false, current: current?.key === 'all' });
  return list;
}

// ---------- modeli olmayan oda: LIDAR ızgarasından yalnız zemin + duvarlar + şarj istasyonu (mobilya yok) ----------
// Tasarım çerçevesi = harita çerçevesi (OX = OZ = 0). Ayrıntılı model için tools/new_room.js ve docs/ODA_MODELLEME.md.
function autoFurnish(k) {
  const { THREE, G, GW, GH, CELL, GX0, GZ0, isFloor, dockCell, inRoom, floorTex, makeWall, stubBox, rb, M, block, zone, zadd, gadd, useGroup, scene } = k;
  const fl = (i, j) => i >= 0 && j >= 0 && i < GW && j < GH && isFloor(G[j][i]);
  // zemin: satır koşuları -> dörtgenler (dünya koordinatlı parke UV)
  { const pos = [], uv = [], idx = []; let n = 0;
    for (let j = 0; j < GH; j++) for (let i = 0; i < GW;) {
      if (!fl(i, j)) { i++; continue; } let e = i + 1; while (e < GW && fl(e, j)) e++;
      const x0 = GX0 + i * CELL, x1 = GX0 + e * CELL, z0 = GZ0 + j * CELL, z1 = z0 + CELL;
      pos.push(x0, 0.003, z0, x1, 0.003, z0, x1, 0.003, z1, x0, 0.003, z1);
      for (const [x, z] of [[x0, z0], [x1, z0], [x1, z1], [x0, z1]]) uv.push(x / 2.4, z / 2.28);
      idx.push(n, n + 2, n + 1, n, n + 3, n + 2); n += 4; i = e;
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals();
    const floor = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.55 })); floor.receiveShadow = true; gadd(floor);
  }
  // duvarlar: zemin hücresinin zemin olmayan komşusuna bakan kenarları, sıra/sütun boyunca birleştirilir (0.2 m altı parçalar atlanır)
  // taslak: maket yüksekliğinde duvar (modellenen odada gerçek yükseklik); 0.2 m altı parçalar atlanır
  const H = 1.1, MIN = 2, runs = (len, test) => { const out = []; let s = -1; for (let t = 0; t <= len; t++) { if (t < len && test(t)) { if (s < 0) s = t; } else if (s >= 0) { if (t - s >= MIN) out.push([s, t]); s = -1; } } return out; };
  let n = 0;
  for (let j = 0; j < GH; j++) {
    for (const [a, b] of runs(GW, (i) => fl(i, j) && !fl(i, j - 1))) { const z = GZ0 + j * CELL, w = makeWall('auto' + n++, 0, 1, GX0 + a * CELL, z, (b - a) * CELL, H); stubBox(w, GX0 + a * CELL, GX0 + b * CELL, z - 0.12, z); }
    for (const [a, b] of runs(GW, (i) => fl(i, j) && !fl(i, j + 1))) { const z = GZ0 + (j + 1) * CELL, w = makeWall('auto' + n++, 0, -1, GX0 + b * CELL, z, (b - a) * CELL, H); stubBox(w, GX0 + a * CELL, GX0 + b * CELL, z, z + 0.12); }
  }
  for (let i = 0; i < GW; i++) {
    for (const [a, b] of runs(GH, (j) => fl(i, j) && !fl(i - 1, j))) { const x = GX0 + i * CELL, w = makeWall('auto' + n++, 1, 0, x, GZ0 + b * CELL, (b - a) * CELL, H); stubBox(w, x - 0.12, x, GZ0 + a * CELL, GZ0 + b * CELL); }
    for (const [a, b] of runs(GH, (j) => fl(i, j) && !fl(i + 1, j))) { const x = GX0 + (i + 1) * CELL, w = makeWall('auto' + n++, -1, 0, x, GZ0 + a * CELL, (b - a) * CELL, H); stubBox(w, x, x + 0.12, GZ0 + a * CELL, GZ0 + b * CELL); }
  }
  useGroup(scene); zone(0, 0, 0);
  // şarj istasyonu yalnız gösterilen alandaysa; değilse robot alanın ortasında bekler
  const DOCKB = M(0x101114, 0.35, 0.3);
  const dockLed = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.02, 0.006), new THREE.MeshStandardMaterial({ color: 0x2f7bff, emissive: 0x2f7bff, emissiveIntensity: 1.5 }));
  let DOCK;
  if (dockCell && inRoom(dockCell.c)) {
    const x = GX0 + (dockCell.i + 0.5) * CELL, z = GZ0 + (dockCell.j + 0.5) * CELL;
    rb(DOCKB, x - 0.16, x + 0.16, 0, 0.30, z - 0.42, z - 0.17); block(x - 0.16, z - 0.42, x + 0.16, z - 0.17);
    dockLed.position.set(x, 0.20, z - 0.168); zadd(dockLed);
    DOCK = { x, z, ax: x, az: z + 0.5, yaw: -Math.PI / 2 };
  } else {
    let sx = 0, sz = 0, c = 0; for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) if (G[j][i] >= '0' && G[j][i] <= '9') { sx += GX0 + (i + 0.5) * CELL; sz += GZ0 + (j + 0.5) * CELL; c++; }
    const x = c ? sx / c : 0, z = c ? sz / c : 0; DOCK = { x, z, ax: x, az: z, yaw: 0 };
  }
  return { DOCK, dockLed, hooks: {} };
}

// room: { slug, name, lidar, outline, anchor, lights, furnish } (rooms/index.json + rooms/<slug>/room.json + room.js)
// Modeli olmayan oda için furnish yok: autoFurnish LIDAR ızgarasından taslak kurar.
function build(container, opts, map, room) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  container.prepend(renderer.domElement);

  // ---------- harita ızgarası (0.1 m) ----------
  const CELL = map.cell, GX0 = map.x0, GZ0 = -map.yTop, GW = map.w, GH = map.h;
  const G = map.rows.map((r) => r.split(''));
  const isFloor = (c) => (c >= '0' && c <= '9') || c === 'o';
  const chAt = (i, j) => (i < 0 || j < 0 || i >= GW || j >= GH ? '.' : G[j][i]);
  const ci = (x) => Math.floor((x - GX0) / CELL), cj = (z) => Math.floor((z - GZ0) / CELL);
  const cx = (i) => GX0 + (i + 0.5) * CELL, cz = (j) => GZ0 + (j + 0.5) * CELL;
  const floorAt = (x, z) => isFloor(chAt(ci(x), cj(z)));
  const modeOf = (arr) => { if (!arr.length) return 0; const m = new Map(); arr.forEach((v) => m.set(v, (m.get(v) || 0) + 1)); return [...m.entries()].sort((a, b) => b[1] - a[1])[0][0]; };

  // Oda dış hattı (iç duvar yüzleri, tasarım çerçevesi, metre); modeli olmayan odada yok (LIDAR bileşeni yeterli)
  const ROOM_OUT = room.outline || null;
  const inPoly = (x, z) => { if (!ROOM_OUT) return true; let c = false; for (let a = 0, b = ROOM_OUT.length - 1; a < ROOM_OUT.length; b = a++) { const [xa, za] = ROOM_OUT[a], [xb, zb] = ROOM_OUT[b]; if ((za > z) !== (zb > z) && x < (xb - xa) * (z - za) / (zb - za) + xa) c = !c; } return c; };

  // gösterilen oda: room.lidar (oda rakamı); yoksa süpürgenin odası (dock = path[0])
  const whole = !!room.whole;   // tüm ev: bütün oda rakamları tutulur
  let KEEP = !whole && room.lidar != null ? String(room.lidar) : null, seedI = -1, seedJ = -1;
  const dockCell = (() => { if (!map.path?.length) return null; const [sx, sz] = mapToScene(map.path[0][0], map.path[0][1]); const i = ci(sx), j = cj(sz); return { i, j, c: chAt(i, j) }; })();
  if (!whole && !KEEP && dockCell && dockCell.c >= '0' && dockCell.c <= '9') KEEP = dockCell.c;
  if (dockCell && dockCell.c === KEEP) { seedI = dockCell.i; seedJ = dockCell.j; }
  if (!whole && !KEEP) { const cnt = {}; for (const r of G) for (const c of r) if (c >= '0' && c <= '9') cnt[c] = (cnt[c] || 0) + 1; KEEP = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0] || '1'; }
  const inRoom = (c) => (whole ? c >= '0' && c <= '9' : c === KEEP);
  if (!whole && seedI < 0) {   // istasyon bu odada değil: odanın en büyük bağlı parçasından başla (LIDAR kırıntıları değil)
    const lab = new Int32Array(GW * GH).fill(-1); let best = 0;
    for (let j0 = 0; j0 < GH; j0++) for (let i0 = 0; i0 < GW; i0++) {
      if (G[j0][i0] !== KEEP || lab[j0 * GW + i0] >= 0) continue;
      const st = [[i0, j0]]; lab[j0 * GW + i0] = 1; let n = 0;
      while (st.length) { const [i, j] = st.pop(); n++; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const a = i + dx, b = j + dy; if (a < 0 || b < 0 || a >= GW || b >= GH || lab[b * GW + a] >= 0 || G[b][a] !== KEEP) continue; lab[b * GW + a] = 1; st.push([a, b]); } }
      if (n > best) { best = n; seedI = i0; seedJ = j0; }
    }
  }
  for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) { const c = G[j][i]; if ((c >= '0' && c <= '9' && !inRoom(c)) || c === '#') G[j][i] = '.'; }
  if (whole) {   // tüm ev: 1 m²'den küçük kopuk parçalar (ayna/kapı yansımaları, gürültü) atılır
    const seen = new Uint8Array(GW * GH);
    for (let s = 0; s < GW * GH; s++) {
      if (seen[s] || !isFloor(G[(s / GW) | 0][s % GW])) continue;
      const comp = [s]; seen[s] = 1;
      for (let n = 0; n < comp.length; n++) { const i = comp[n] % GW, j = (comp[n] / GW) | 0; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const a = i + dx, b = j + dy; if (a < 0 || b < 0 || a >= GW || b >= GH || seen[b * GW + a] || !isFloor(G[b][a])) continue; seen[b * GW + a] = 1; comp.push(b * GW + a); } }
      if (comp.length < 100) for (const c of comp) G[(c / GW) | 0][c % GW] = '.';
    }
  } else {   // tohumdan 4-komşu doldurma: erişilemeyen zemin hücreleri silinir
    const seen = new Uint8Array(GW * GH), st = seedI >= 0 ? [[seedI, seedJ]] : [];
    if (st.length) seen[seedJ * GW + seedI] = 1;
    while (st.length) { const [i, j] = st.pop(); for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const a = i + dx, b = j + dy; if (a < 0 || b < 0 || a >= GW || b >= GH || seen[b * GW + a] || !isFloor(G[b][a])) continue; seen[b * GW + a] = 1; st.push([a, b]); } }
    for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) if (isFloor(G[j][i]) && !seen[j * GW + i]) G[j][i] = '.';
  }
  // küçük delikleri (LIDAR boşlukları) doldur
  for (let pass = 0; pass < 2; pass++) for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) {
    if (G[j][i] !== '.') continue;
    const nb = [chAt(i + 1, j), chAt(i - 1, j), chAt(i, j + 1), chAt(i, j - 1)].filter((c) => c >= '0' && c <= '9');
    if (nb.length >= 3) G[j][i] = nb[0];
  }
  // harita hizası: taranan batı/kuzey iç yüz <-> tasarım çerçevesindeki karşılığı (room.anchor; yoksa hizasız)
  const rowW = [], colN = [];
  for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) if (isFloor(G[j][i])) { rowW.push(+(GX0 + i * CELL).toFixed(2)); break; }
  for (let i = 0; i < GW; i++) for (let j = 0; j < GH; j++) if (isFloor(G[j][i])) { colN.push(+(GZ0 + j * CELL).toFixed(2)); break; }
  const westFace = modeOf(rowW), northFace = modeOf(colN);
  const ANC = room.anchor;
  const OX = ANC ? +(Math.round((westFace - ANC.west) / 0.05) * 0.05).toFixed(2) : 0, OZ = ANC ? +(Math.round((northFace - ANC.north) / 0.05) * 0.05).toFixed(2) : 0;
  // dış hat çokgeninin dışında kalan hücreler silinir
  for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) if (isFloor(G[j][i]) && !inPoly(cx(i) - OX, cz(j) - OZ)) G[j][i] = '.';
  const dbg = { OX, OZ, KEEP, westFace, northFace, ROOM_OUT };

  // ---------- sahne ----------
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 120);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true; controls.dampingFactor = 0.08;
  controls.maxPolarAngle = Math.PI / 2 - 0.06; controls.minPolarAngle = 0.12;
  controls.autoRotateSpeed = 0.5;
  // sınırlar
  let bx0 = 1e9, bx1 = -1e9, bz0 = 1e9, bz1 = -1e9;
  for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) if (G[j][i] !== '.') { bx0 = Math.min(bx0, cx(i)); bx1 = Math.max(bx1, cx(i)); bz0 = Math.min(bz0, cz(j)); bz1 = Math.max(bz1, cz(j)); }
  const MID = new THREE.Vector3((bx0 + bx1) / 2, 0.2, (bz0 + bz1) / 2);
  const SPANX = bx1 - bx0 + 1, SPANZ = bz1 - bz0 + 1;
  const HOME_TGT = MID.clone(), HOME_POS = new THREE.Vector3();
  function fitCamera(aspect) {
    const t = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const distV = (SPANZ * 0.46 + 0.6) / t, distH = (SPANX * 0.58) / (t * aspect);
    const d = Math.max(distV, distH);
    HOME_POS.set(MID.x, MID.y + d * 0.74, MID.z - d * 0.68);       // kuzeyden, yüksekten
    controls.minDistance = 1.2; controls.maxDistance = Math.max(d * 3.5, 26);
    controls.zoomSpeed = 1.1; controls.zoomToCursor = true;   // tekerlek imlece doğru yaklaşır
  }
  fitCamera(1.58); camera.position.copy(HOME_POS); controls.target.copy(HOME_TGT); controls.update();

  // ---------- ışıklar ----------
  // Katmanlar: ortam yansıması (IBL) + gök/zemin dolgusu + güneş (gölgeli) + pencerelerden gün ışığı +
  // yapay ışık (tavan panelleri, niş spotları, abajur, monitör). Hepsi günün saatine göre karışır (LIGHT_KEYS).
  const hemi = new THREE.HemisphereLight(0xfff1de, 0x8a6a4a, 0.9); scene.add(hemi);
  const amb = new THREE.AmbientLight(0xffffff, 0.25); scene.add(amb);
  const sun = new THREE.DirectionalLight(0xfff0dd, 1.5);
  sun.position.set(MID.x + 3, 14, MID.z - 8);
  sun.target.position.copy(MID);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera; const R = Math.max(SPANX, SPANZ) * 0.6; sc.left = -R; sc.right = R; sc.top = R * 0.8; sc.bottom = -R * 0.8; sc.near = 2; sc.far = 40;
  sun.shadow.radius = 4; sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.03;
  scene.add(sun, sun.target);
  // Işık konumları oda tanımından (room.json "lights", tasarım çerçevesi); modeli olmayan odada tavan ızgarası
  const RL = room.lights || {};
  const ceilPts = RL.ceiling || (() => {   // ~2.7 m aralıklı tavan ışıkları, odanın sınır kutusuna yayılmış
    let step = 2.7, nx, nz; const out = [];
    do { nx = Math.max(1, Math.round((bx1 - bx0) / step)); nz = Math.max(1, Math.round((bz1 - bz0) / step)); step += 0.3; } while (nx * nz > 8);   // büyük evde ışık sayısı sınırlı (gölgelendirici maliyeti)
    for (let a = 0; a < nx; a++) for (let b = 0; b < nz; b++) out.push([bx0 + (a + 0.5) * (bx1 - bx0) / nx - OX, bz0 + (b + 0.5) * (bz1 - bz0) / nz - OZ]);
    return out;
  })();
  const ceil = ceilPts.map(([x, z]) => {   // tavan panelleri (sıcak)
    const p = new THREE.PointLight(0xffe2b8, 5, 7, 1.6); p.position.set(x + OX, RL.ceilingY ?? 2.3, z + OZ); scene.add(p); return p;
  });
  const monitorGlow = new THREE.PointLight(0xff3a56, 3.2, 3.2, 1.6); scene.add(monitorGlow);
  // pencerelerden gün ışığı: [x, y, z (pencere iç yüzü), dx, dz (içeri doğru, metre)]; zeminde aydınlık alan
  const winLights = (RL.windows || []).map(([x, y, z, dx, dz]) => {
    const s = new THREE.SpotLight(0xdfeaff, 0, 7.5, 0.62, 0.9, 1.3);
    s.position.set(x + OX, y, z + OZ); s.target.position.set(x + dx + OX, 0, z + dz + OZ);
    scene.add(s, s.target); return s;
  });
  // niş spotları: [x, y, z, hedefX, hedefZ] (aşağı bakar) ve abajurlar: [x, y, z]
  const nicheLights = (RL.niches || []).map(([x, y, z, tx, tz]) => {
    const s = new THREE.SpotLight(0xffe2b8, 0, 3.2, 0.78, 0.95, 1.6);
    s.position.set(x + OX, y, z + OZ); s.target.position.set(tx + OX, 0.6, tz + OZ);
    scene.add(s, s.target); return s;
  });
  const lampLights = (RL.lamps || []).map(([x, y, z]) => { const p = new THREE.PointLight(0xffc98a, 0, 2.4, 1.8); p.position.set(x + OX, y, z + OZ); scene.add(p); return p; });
  // ortam yansıması: yordamsal oda (sıcak tavan panelleri, soğuk pencere, ahşap zemin) -> PMREM
  scene.environment = (() => {
    const env = new THREE.Scene(), bm = (c, k = 1) => new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(k), side: THREE.BackSide });
    env.add(new THREE.Mesh(new THREE.BoxGeometry(12, 4, 9), bm(0x8a8580)));
    const panel = (w, h, c, k, x, y, z, rx = 0, ry = 0) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(k), side: THREE.DoubleSide })); m.position.set(x, y, z); m.rotation.set(rx, ry, 0); env.add(m); };
    panel(12, 9, 0x6b4a30, 1, 0, -1.98, 0, -Math.PI / 2);                                         // parke
    for (const x of [-3.5, 0, 3.5]) panel(1.2, 0.6, 0xfff0dc, 6, x, 1.98, 0, Math.PI / 2);         // tavan panelleri
    panel(2.2, 2.4, 0xdfe9ff, 7, -1.5, 0.2, -4.48); panel(1.2, 1.4, 0xdfe9ff, 6, 2.2, 0.4, -4.48);  // pencereler
    const pm = new THREE.PMREMGenerator(renderer), rt = pm.fromScene(env, 0.04); pm.dispose();
    env.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
    return rt.texture;
  })();

  // ---------- malzemeler ----------
  const matCache = new Map();
  const M = (color, rough = 0.75, metal = 0, extra = {}) => {
    const k = [color, rough, metal, JSON.stringify(extra)].join('|');
    if (!matCache.has(k)) matCache.set(k, new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, ...extra }));
    return matCache.get(k);
  };
  const tex = (w, h, draw, rx = 1, ry = 1) => {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    draw(c.getContext('2d'), w, h);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
    if (rx !== 1 || ry !== 1) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rx, ry); }
    return t;
  };
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

  // ---------- bölge (zone) dönüşümü + birleştirilmiş geometri toplayıcı ----------
  // zone(tx,tz,ry): tasarım çerçevesi (+OX/OZ harita hizası). ry=π: yerel +z -> dünya -z; ry=+π/2: +z -> +x; ry=-π/2: +z -> -x.
  let Z = new THREE.Matrix4(), zc = 1, zs = 0, ztx = 0, ztz = 0;
  function zone(tx, tz, ry = 0) { zc = Math.cos(ry); zs = Math.sin(ry); ztx = tx + OX; ztz = tz + OZ; Z = new THREE.Matrix4().makeRotationY(ry).setPosition(ztx, 0, ztz); }
  const zp = (x, y, z) => new THREE.Vector3(x, y, z).applyMatrix4(Z);
  let cur = scene;                       // geometri/mesh'lerin gideceği grup (varsayılan: sahne)
  const useGroup = (g) => { cur = g; };
  const buckets = new Map();             // grup -> (malzeme -> geometri listesi)
  const tmp = new THREE.Object3D();
  function addGeo(mat, g) {
    if (g.index) g = g.toNonIndexed();
    let m = buckets.get(cur); if (!m) buckets.set(cur, m = new Map());
    if (!m.has(mat)) m.set(mat, []);
    m.get(mat).push(g);
  }
  function put(mat, geo, x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
    tmp.position.set(x, y, z); tmp.rotation.set(rx, ry, rz); tmp.scale.set(sx, sy, sz); tmp.updateMatrix();
    addGeo(mat, geo.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(Z, tmp.matrix)));
  }
  const bx = (mat, w, h, d, x, y, z, ry = 0, rx = 0, rz = 0) => put(mat, new THREE.BoxGeometry(w, h, d).translate(0, h / 2, 0), x, y, z, rx, ry, rz);
  const rb = (mat, x0, x1, y0, y1, z0, z1, ry = 0, rx = 0, rz = 0) => bx(mat, x1 - x0, y1 - y0, z1 - z0, (x0 + x1) / 2, y0, (z0 + z1) / 2, ry, rx, rz);   // min/max köşeli kutu
  const cy = (mat, r, h, x, y, z, rt = r, seg = 18, rx = 0, rz = 0) => put(mat, new THREE.CylinderGeometry(rt, r, h, seg).translate(0, h / 2, 0), x, y, z, rx, 0, rz);
  const sp = (mat, r, x, y, z, sx = 1, sy = 1, sz = 1) => put(mat, new THREE.SphereGeometry(r, 14, 10), x, y, z, 0, 0, 0, sx, sy, sz);
  const _Y = new THREE.Vector3(0, 1, 0), _q = new THREE.Quaternion(), _one = new THREE.Vector3(1, 1, 1);
  function rod(mat, a, b, r = 0.008, seg = 6) {   // yerel iki nokta [x,y,z] arası ince silindir
    const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), d = B.clone().sub(A), L = d.length(); if (L < 1e-5) return;
    _q.setFromUnitVectors(_Y, d.multiplyScalar(1 / L));
    const m = new THREE.Matrix4().compose(A.add(B).multiplyScalar(0.5), _q, _one);
    addGeo(mat, new THREE.CylinderGeometry(r, r, L, seg).applyMatrix4(new THREE.Matrix4().multiplyMatrices(Z, m)));
  }
  const wire = (mat, pts, r = 0.006) => { for (let i = 0; i < pts.length - 1; i++) rod(mat, pts[i], pts[i + 1], r, 5); };
  const blockers = [];
  const block = (x0, z0, x1, z1) => {   // yerel dikdörtgen -> dünya AABB
    const xs = [], zs_ = [];
    for (const [a, b] of [[x0, z0], [x1, z0], [x0, z1], [x1, z1]]) { xs.push(zc * a + zs * b + ztx); zs_.push(-zs * a + zc * b + ztz); }
    blockers.push([Math.min(...xs), Math.min(...zs_), Math.max(...xs), Math.max(...zs_)]);
  };
  const stat = (mesh) => { mesh.matrixAutoUpdate = false; mesh.updateMatrix(); return mesh; };
  const zadd = (...ms) => ms.forEach((m) => { m.updateMatrix(); m.applyMatrix4(Z); cur.add(stat(m)); });
  const gadd = (...ms) => ms.forEach((m) => cur.add(stat(m)));
  function flush() {   // toplanan geometriyi grup+malzeme başına tek mesh'e birleştir
    for (const [grp, m] of buckets) for (const [mat, list] of m) {
      const geo = mergeGeometries(list, false);
      if (geo) { const mesh = new THREE.Mesh(geo, mat); mesh.castShadow = !mat.transparent; mesh.receiveShadow = true; grp.add(stat(mesh)); } else console.warn('room: geometri birleştirilemedi', mat.color?.getHexString());
      list.forEach((g) => g.dispose());
    }
    buckets.clear();
  }

  // ---------- renkler ----------
  const WHITE = M(0xf1f0ec, 0.8), BLACK = M(0x1a1b1e, 0.55, 0.2), BLACK2 = M(0x26272b, 0.6, 0.1);
  const STEEL = M(0x8d9096, 0.35, 0.8), WALNUT = M(0x6b4025, 0.55), WALNUT_D = M(0x4a2c18, 0.6);
  const OAKB = M(0xc8975e, 0.6), RED = M(0xc4252d, 0.6), SILV = M(0xc9ccd2, 0.35, 0.8);
  const FACEM = M(0xe9e9ea, 0.9), SIDEM = M(0x34363d, 0.9), STUBM = M(0xc7c8cb, 0.9);
  const LINER = M(0xf4f4f2, 0.9, 0, { side: THREE.DoubleSide });
  const GLASS = M(0x9fc4d8, 0.1, 0.1, { transparent: true, opacity: 0.28, depthWrite: false });
  const LIGHTM = M(0xfff3d0, 0.5, 0, { emissive: 0xffe9b0, emissiveIntensity: 1.6 });
  const sheer = M(0xfbfbf8, 1, 0, { transparent: true, opacity: 0.78, depthWrite: false, side: THREE.DoubleSide });
  const ROPE = M(0xcfcfca, 0.9);

  // ---------- zemin: parke dokusu, dünya koordinatlı UV ----------
  const floorTex = tex(1024, 1024, (g, w, h) => {
    const rows = 12;
    for (let r = 0; r < rows; r++) {
      const y0 = r * h / rows; let x = -rnd() * 700;
      while (x < w) {
        const len = 520 + rnd() * 380, tone = 0.93 + rnd() * 0.14;
        const Rr = Math.min(255, 224 * tone), Gg = Math.min(255, 182 * tone), Bb = Math.min(255, 126 * tone);
        g.fillStyle = `rgb(${Rr | 0},${Gg | 0},${Bb | 0})`; g.fillRect(x, y0, len, h / rows);
        for (let k = 0; k < 7; k++) { g.fillStyle = `rgba(${150 + rnd() * 40 | 0},100,50,${0.05 + rnd() * 0.07})`; g.fillRect(x, y0 + rnd() * h / rows, len, 1 + rnd() * 2); }
        g.fillStyle = 'rgba(80,50,25,.55)'; g.fillRect(x, y0, 2, h / rows);
        x += len;
      }
      g.fillStyle = 'rgba(80,50,25,.5)'; g.fillRect(0, y0, w, 2);
    }
  }, 1, 1);
  floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping;

  // ======================= DUVARLAR (her biri kendi grubunda; kameraya dönük olan otomatik gizlenir) =======================
  // makeWall: u = duvar boyunca, y = yükseklik; iç yüz (içe bakan normal n) w=0, kalınlık dışa doğru (w<0). u yönü = yukarı × n.
  const WT = 0.12, WALLS = [], UPV = new THREE.Vector3(0, 1, 0);
  function makeWall(name, nx, nz, ax, az, len, h, top, holes = [], notches = [], into = null) {
    const tall = into ? into.tall : new THREE.Group(), stub = into ? into.stub : new THREE.Group();
    if (!into) { stub.visible = false; scene.add(tall, stub); }
    const nv = new THREE.Vector3(nx, 0, nz), dv = new THREE.Vector3().crossVectors(UPV, nv);
    const M4 = new THREE.Matrix4().makeBasis(dv, UPV, nv).setPosition(ax + OX, 0, az + OZ);
    const s = new THREE.Shape(); s.moveTo(0, 0);
    for (const nt of notches) for (const p of nt) s.lineTo(p[0], p[1]);
    s.lineTo(len, 0);
    const tp = top || [[0, h], [len, h]];
    for (let i = tp.length - 1; i >= 0; i--) s.lineTo(tp[i][0], tp[i][1]);
    for (const hp of holes) s.holes.push(hp);
    const g = new THREE.ExtrudeGeometry(s, { depth: WT, bevelEnabled: false, curveSegments: 20 });
    g.translate(0, 0, -WT); g.applyMatrix4(M4);
    const m = new THREE.Mesh(g, [FACEM, SIDEM]); m.castShadow = m.receiveShadow = true; tall.add(stat(m));
    const w = { name, tall, stub, M: M4, ox: -nx, oz: -nz, px: ax + OX, pz: az + OZ, ax, az, dx: dv.x, dz: dv.z, u: (x, z) => (x - ax) * dv.x + (z - az) * dv.z };
    if (!into) WALLS.push(w);
    return w;
  }
  const pathOf = (pts) => { const p = new THREE.Path(); pts.forEach(([a, b], i) => (i ? p.lineTo(a, b) : p.moveTo(a, b))); return p; };
  const stubBox = (w, x0, x1, z0, z1) => { const m = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, 0.22, z1 - z0), STUBM); m.position.set((x0 + x1) / 2 + OX, 0.11, (z0 + z1) / 2 + OZ); m.castShadow = m.receiveShadow = true; w.stub.add(stat(m)); };
  function zoneWall(w) { Z = w.M; zc = 1; zs = 0; ztx = ztz = 0; }     // duvara yerel çerçeve: x=u, y=yükseklik, z=duvardan odaya mesafe (block() çağırma)


  // ---------- nişler için yardımcılar (duvara yerel çerçevede) ----------
  function lining(pts, depth, mat = LINER) {   // niş iç kaplaması: kenar şeridi + arka yüz (w=0 -> -depth)
    pts = pts.slice(); { const f = pts[0], l = pts[pts.length - 1]; if (pts.length > 2 && Math.abs(f[0] - l[0]) < 1e-6 && Math.abs(f[1] - l[1]) < 1e-6) pts.pop(); }
    const P = [], n = pts.length;
    for (let i = 0; i < n; i++) { const a = pts[i], b = pts[(i + 1) % n]; P.push(a[0], a[1], 0, b[0], b[1], 0, b[0], b[1], -depth, a[0], a[1], 0, b[0], b[1], -depth, a[0], a[1], -depth); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(P.length / 3 * 2), 2)); g.computeVertexNormals();
    addGeo(mat, g.applyMatrix4(Z));
    const sh = new THREE.ShapeGeometry(new THREE.Shape(pts.map((p) => new THREE.Vector2(p[0], p[1])))); sh.translate(0, 0, -depth);
    addGeo(mat, sh.applyMatrix4(Z));
  }
  function nicheRect(u0, u1, y0, y1, depth) {   // dikdörtgen niş: gerçek girinti + beyaz çok basamaklı pervaz + 3 spot
    const e = 0.004;
    lining([[u0 + e, y0 + e], [u1 - e, y0 + e], [u1 - e, y1 - e], [u0 + e, y1 - e]], depth);
    for (const [gap, wd, pr] of [[0.03, 0.03, 0.015], [0, 0.03, 0.03]]) {
      const a0 = u0 - gap, a1 = u1 + gap, b0 = y0 - gap, b1 = y1 + gap;
      rb(WHITE, a0 - wd, a1 + wd, b1, b1 + wd, 0, pr); rb(WHITE, a0 - wd, a1 + wd, b0 - wd, b0, 0, pr); rb(WHITE, a0 - wd, a0, b0, b1, 0, pr); rb(WHITE, a1, a1 + wd, b0, b1, 0, pr);
    }
    for (let k = 1; k <= 3; k++) { sp(LIGHTM, 0.012, u0 + (u1 - u0) * k / 4, y1 - 0.02, -0.05); cy(BLACK2, 0.016, 0.012, u0 + (u1 - u0) * k / 4, y1 - 0.012, -0.05, 0.016, 8); }
  }
  const leanPlane = (map_, w, h, x, y, z, tilt, face = Math.PI) => {   // duvara yaslı resim düzlemi (taban ekseni etrafında eğik)
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h).translate(0, h / 2, 0).rotateY(face), new THREE.MeshStandardMaterial({ map: map_, roughness: 0.6 }));
    m.position.set(x, y, z); m.rotation.x = tilt; zadd(m);
  };

  // ---------- ortak oda yapı taşları (her oda modülü bunları kullanır: aynı zemin, duvar ve istasyon) ----------
  // floorPoly(outline): dış hat çokgeni [[x,z],…] (tasarım çerçevesi) -> parke zemin (dünya koordinatlı UV, odalar arası kesintisiz)
  function floorPoly(outline, mat = null) {
    const g = new THREE.ShapeGeometry(new THREE.Shape(outline.map(([x, z]) => new THREE.Vector2(x + OX, -(z + OZ))))).rotateX(-Math.PI / 2).translate(0, 0.003, 0);
    const p = g.attributes.position, uv = new Float32Array(p.count * 2);
    for (let i = 0; i < p.count; i++) { uv[i * 2] = p.getX(i) / 2.4; uv[i * 2 + 1] = p.getZ(i) / 2.28; }
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    const m = new THREE.Mesh(g, mat || new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.55 })); m.receiveShadow = true; gadd(m); return m;
  }
  // wallsFromOutline(outline, { h, openings }): her kenara iç yüzü odaya bakan duvar + alçak "stub".
  // openings: [{ at: [x, z], width, height, sill = 0 }] -> en yakın kenarda kapı/pencere deliği. Dönüş: duvar listesi (kenar sırasıyla).
  function wallsFromOutline(outline, { h = 2.3, openings = [] } = {}) {
    let area = 0; for (let i = 0; i < outline.length; i++) { const [x0, z0] = outline[i], [x1, z1] = outline[(i + 1) % outline.length]; area += x0 * z1 - x1 * z0; }
    const s = area > 0 ? 1 : -1, out = [];
    outline.forEach(([x0, z0], i) => {
      const [x1, z1] = outline[(i + 1) % outline.length], len = Math.hypot(x1 - x0, z1 - z0); if (len < 0.05) return;
      const dx = (x1 - x0) / len, dz = (z1 - z0) / len, nx = -dz * s, nz = dx * s;   // iç normal
      const ux = nz, uz = -nx, fwd = ux * dx + uz * dz > 0, ax = fwd ? x0 : x1, az = fwd ? z0 : z1;   // makeWall u = yukarı × n
      const holes = openings.filter((o) => Math.abs((o.at[0] - ax) * nx + (o.at[1] - az) * nz) < 0.3).map((o) => {
        const u = (o.at[0] - ax) * ux + (o.at[1] - az) * uz, a = u - o.width / 2, b = u + o.width / 2, y0 = o.sill || 0.001, y1 = y0 + o.height;
        return (a > 0.02 && b < len - 0.02) ? pathOf([[a, y0], [b, y0], [b, y1], [a, y1]]) : null;
      }).filter(Boolean);
      const w = makeWall('E' + i, nx, nz, ax, az, len, h, null, holes);
      const xs = [x0, x1, x0 - nx * WT, x1 - nx * WT], zs_ = [z0, z1, z0 - nz * WT, z1 - nz * WT];   // iç yüz + dışa WT kadar
      stubBox(w, Math.min(...xs), Math.max(...xs), Math.min(...zs_), Math.max(...zs_));
      out.push(w);
    });
    return out;
  }
  // dockStation(x, z, yaw): standart otomatik boşaltma istasyonu (tasarım çerçevesi); robot önünde park eder
  function dockStation(x, z, yaw = 0) {
    zone(x, z, yaw);
    const DB = M(0x101114, 0.35, 0.3);
    rb(DB, -0.16, 0.16, 0, 0.30, -0.25, 0); put(DB, new THREE.CylinderGeometry(0.125, 0.125, 0.32, 18), 0, 0.30, -0.125, 0, 0, Math.PI / 2, 0.3, 1, 1);   // yuvarlatılmış üst
    rb(M(0x16171b, 0.5), -0.14, 0.14, 0, 0.012, 0, 0.30);
    const led = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.02, 0.006).translate(0, 0.20, 0.002), new THREE.MeshStandardMaterial({ color: 0x2f7bff, emissive: 0x2f7bff, emissiveIntensity: 1.5 }));
    zadd(led); block(-0.16, -0.25, 0.16, 0);
    const p = zp(0, 0, 0.18), a = zp(0, 0, 0.7); zone(0, 0, 0);
    return { DOCK: { x: p.x, z: p.z, ax: a.x, az: a.z, yaw: Math.atan2(a.z - p.z, a.x - p.x) + Math.PI }, dockLed: led };
  }

  // ======================= ODA MODÜLÜ (rooms/<oda>/room.js): zemin, duvarlar, mobilya, şarj istasyonu =======================
  const curM = () => Z;   // modüller geçerli bölge matrisini her çağrıda buradan okur
  const kit = { room, G, GW, GH, CELL, GX0, GZ0, cx, cz, isFloor, chAt, dockCell, KEEP, inRoom, floorPoly, wallsFromOutline, dockStation, THREE, mergeGeometries, M, tex, rnd, zone, zp, curM, put, bx, rb, cy, sp, rod, wire, block, zadd, gadd, stat, addGeo, useGroup, flush, scene, OX, OZ, monitorGlow, dbg, _Y, _q, _one, WT, WALLS, UPV, makeWall, zoneWall, pathOf, stubBox, lining, nicheRect, leanPlane, floorTex, WHITE, BLACK, BLACK2, STEEL, WALNUT, WALNUT_D, OAKB, RED, SILV, FACEM, SIDEM, STUBM, LINER, GLASS, LIGHTM, sheer, ROPE };
  const furnished = (room.furnish || autoFurnish)(kit);
  const { DOCK, dockLed } = furnished, { SHUT = null, glow = null, monitor = false } = furnished.hooks || {};
  if (!monitor) monitorGlow.visible = false;
  flush();
  zone(0, 0, 0);
  // temas gölgeleri: her mobilya ayak izinin altında kenarları yumuşak koyu iz (ortam örtmesi taklidi); mobilya zemine oturur
  {
    const cv = document.createElement('canvas'); cv.width = cv.height = 64;
    const g = cv.getContext('2d'), img = g.createImageData(64, 64);
    for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
      const e = Math.min(x, 63 - x, y, 63 - y) / 14, a = Math.max(0, Math.min(1, e));   // kenara 14 px kala sönümlenir
      const v = Math.round(255 * a * a * (3 - 2 * a)), o = (y * 64 + x) * 4;   // alphaMap yeşil kanalı okur
      img.data[o] = img.data[o + 1] = img.data[o + 2] = v; img.data[o + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    const aoTex = new THREE.CanvasTexture(cv), geos = [], PAD = 0.16;
    for (const [x0, z0, x1, z1] of blockers) {
      if (x1 - x0 > 4 || z1 - z0 > 4) continue;
      geos.push(new THREE.PlaneGeometry(x1 - x0 + 2 * PAD, z1 - z0 + 2 * PAD).rotateX(-Math.PI / 2).translate((x0 + x1) / 2, 0.005, (z0 + z1) / 2));
    }
    if (geos.length) {
      const ao = new THREE.Mesh(mergeGeometries(geos, false), new THREE.MeshBasicMaterial({ color: 0x000000, alphaMap: aoTex, transparent: true, opacity: 0.42, depthWrite: false }));
      ao.renderOrder = 1; scene.add(stat(ao)); geos.forEach((q) => q.dispose());
    }
  }


  // ======================= ROBOT SÜPÜRGE =======================
  const robot = new THREE.Group();
  const S = 1.4;
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.07, 36), M(0xf6f6f6, 0.35, 0.05));
  body.position.y = 0.045; body.castShadow = true;
  const topPlate = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.16, 0.012, 36), M(0x232428, 0.25, 0.4)); topPlate.position.y = 0.085;
  const bumper = new THREE.Mesh(new THREE.TorusGeometry(0.168, 0.012, 8, 28, Math.PI * 0.8), M(0x2a2b30, 0.5)); bumper.rotation.x = Math.PI / 2; bumper.rotation.z = -Math.PI * 0.4; bumper.position.y = 0.05;
  const lidar = new THREE.Group(); lidar.position.set(-0.02, 0.09, 0);
  const lbase = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.055, 0.035, 20), M(0x2b2c31, 0.4, 0.3)); lbase.position.y = 0.0175;
  const lhead = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.02, 16), M(0x111214, 0.3, 0.5)); lhead.position.y = 0.045;
  lidar.add(lbase, lhead);
  const ledMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 1 });
  const led = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.008, 12), ledMat); led.position.set(0.1, 0.094, 0);
  const ledRing = new THREE.Mesh(new THREE.TorusGeometry(0.115, 0.004, 6, 40), ledMat); ledRing.rotation.x = Math.PI / 2; ledRing.position.y = 0.092;
  const brush = new THREE.Group(); brush.position.set(0.15, 0.012, 0.09);
  for (let i = 0; i < 3; i++) { const b = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.004, 0.008), M(0xd23a3a, 0.8)); b.position.x = 0.025; const p = new THREE.Group(); p.rotation.y = i * 2.094; p.add(b); brush.add(p); }
  robot.add(body, topPlate, bumper, lidar, led, ledRing, brush);
  robot.scale.setScalar(S);
  robot.position.set(DOCK.x, 0, DOCK.z);
  scene.add(robot);


  // ---------- planlama ızgarası: gerçek zemin hücreleri + mobilya ayak izleri ----------
  const INFL = 3;   // hücre (0.3 m) güvenlik payı
  const bad = new Uint8Array(GW * GH);
  for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) {
    const c = G[j][i]; let b = !(c >= '0' && c <= '9');
    if (!b) { const x = cx(i), z = cz(j); for (const [x0, z0, x1, z1] of blockers) if (x > x0 && x < x1 && z > z0 && z < z1) { b = true; break; } }
    bad[j * GW + i] = b ? 1 : 0;
  }
  const blk = new Uint8Array(GW * GH);
  for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) {
    let b = 0;
    for (let dj = -INFL; dj <= INFL && !b; dj++) for (let di = -INFL; di <= INFL; di++) { if (di * di + dj * dj > INFL * INFL + 1) continue; const a = i + di, c = j + dj; if (a < 0 || c < 0 || a >= GW || c >= GH || bad[c * GW + a]) { b = 1; break; } }
    blk[j * GW + i] = b;
  }
  const inB = (i, j) => i >= 0 && j >= 0 && i < GW && j < GH;
  const free = (i, j) => inB(i, j) && !blk[j * GW + i];
  const cellOf = (x, z) => [Math.min(GW - 1, Math.max(0, ci(x))), Math.min(GH - 1, Math.max(0, cj(z)))];
  function nearestFree(i, j) {
    if (free(i, j)) return [i, j];
    for (let r = 1; r < 40; r++) for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) if (Math.max(Math.abs(di), Math.abs(dj)) === r && free(i + di, j + dj)) return [i + di, j + dj];
    return [i, j];
  }
  // dock'tan ulaşılabilir bölge (robot yalnızca burada gezer)
  const reach = new Uint8Array(GW * GH);
  const N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  function floodReach() {
    reach.fill(0);
    const [si, sj] = nearestFree(...cellOf(DOCK.ax, DOCK.az)); const st = [[si, sj]]; reach[sj * GW + si] = 1;
    while (st.length) { const [i, j] = st.pop(); for (const [dx, dy] of N4) { const a = i + dx, b = j + dy; if (free(a, b) && !reach[b * GW + a]) { reach[b * GW + a] = 1; st.push([a, b]); } } }
  }
  floodReach();
  const rfree = (i, j) => inB(i, j) && reach[j * GW + i] === 1;
  function astar(a, b) {   // a,b: [x,z] metre -> [x,z] noktaları
    const [si, sj] = nearestFree(...cellOf(a[0], a[1])), [ei, ej] = nearestFree(...cellOf(b[0], b[1]));
    const key = (i, j) => j * GW + i, gs = new Float32Array(GW * GH).fill(1e9), from = new Int32Array(GW * GH).fill(-1), closed = new Uint8Array(GW * GH);
    const open = [[0, si, sj]]; gs[key(si, sj)] = 0;
    const h = (i, j) => Math.hypot(i - ei, j - ej);
    while (open.length) {
      let bi = 0; for (let k = 1; k < open.length; k++) if (open[k][0] < open[bi][0]) bi = k;
      const [, ci_, cj_] = open.splice(bi, 1)[0];
      if (closed[key(ci_, cj_)]) continue; closed[key(ci_, cj_)] = 1;
      if (ci_ === ei && cj_ === ej) break;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue; const ni = ci_ + di, nj = cj_ + dj;
        if (!free(ni, nj) || closed[key(ni, nj)]) continue;
        if (di && dj && (!free(ci_ + di, cj_) || !free(ci_, cj_ + dj))) continue;
        const g = gs[key(ci_, cj_)] + Math.hypot(di, dj);
        if (g < gs[key(ni, nj)]) { gs[key(ni, nj)] = g; from[key(ni, nj)] = key(ci_, cj_); open.push([g + h(ni, nj), ni, nj]); }
      }
    }
    const pts = []; let k = key(ei, ej);
    if (from[k] < 0 && !(ei === si && ej === sj)) return [b];
    while (k >= 0) { pts.push([cx(k % GW), cz((k / GW) | 0)]); k = from[k]; }
    pts.reverse();
    const out = [pts[0]];
    for (let i = 1; i < pts.length - 1; i++) { const p = pts[i - 1], q = pts[i], r = pts[i + 1]; if (Math.abs((q[0] - p[0]) * (r[1] - q[1]) - (q[1] - p[1]) * (r[0] - q[0])) > 1e-6) out.push(q); }
    out.push(pts[pts.length - 1]);
    return out;
  }
  let cleanRoute = null, cleanRouteKey = '';
  // seçili kareler: benzetim yalnız seçilen yerleri süpürsün (robotun gerçek bölge temizliğiyle aynı alan)
  const selBoxes = () => ed && ed.sel.size
    ? [...ed.sel].map((k) => ed.byKey.get(k)).filter((bi) => bi !== undefined).map((bi) => ed.blocks[bi])
    : null;
  function buildCleanRoute() {
    const boxes = selBoxes();
    const ok = (i, j) => {
      if (!rfree(i, j)) return false;
      if (!boxes) return true;
      const x = cx(i), z = cz(j);
      return boxes.some((b) => x >= b.x1 && x <= b.x2 && z >= -b.y2 && z <= -b.y1);
    };
    const route = []; let k = 0;
    for (let j = 2; j < GH; j += 4, k++) {
      const runs = []; let s = -1;
      for (let i = 0; i <= GW; i++) {
        if (i < GW && ok(i, j)) { if (s < 0) s = i; } else if (s >= 0) { if (i - s >= (boxes ? 1 : 3)) runs.push([cx(s), cx(i - 1)]); s = -1; }
      }
      if (k % 2) runs.reverse();
      for (const [a, b] of runs) { const zz = cz(j); route.push(k % 2 ? [b, zz] : [a, zz], k % 2 ? [a, zz] : [b, zz]); }
    }
    if (!route.length) return [[DOCK.ax, DOCK.az], [DOCK.ax + 0.5, DOCK.az]];
    const full = [route[0]];
    for (let i = 1; i < route.length; i++) { const last = full[full.length - 1]; const seg = (i % 2 === 1) ? [route[i]] : astar(last, route[i]).slice(1); full.push(...seg); }
    return full;
  }
  // mobilyanın gerçek zemin dışına taşıp taşmadığını denetle (geliştirici aracı)
  function audit() {
    return blockers.map((b, n) => { let tot = 0, off = 0; for (let x = b[0] + 0.05; x < b[2]; x += 0.1) for (let z = b[1] + 0.05; z < b[3]; z += 0.1) { tot++; if (!floorAt(x, z) || chAt(ci(x), cj(z)) === 'o') off++; } return { n, rect: b.map((v) => +v.toFixed(2)), off, tot }; }).filter((r) => r.off > 0);
  }

  // ---------- robot durum makinesi ----------
  let activity = null, mode = 'park', path = [], pi = 0, speed = 0, yaw = DOCK.yaw, loops = 0;
  let rx = DOCK.x, rz = DOCK.z, atDock = true;
  const trail = []; let trailAcc = 0;
  const TMAX = 360;
  const trailGeo = new THREE.BufferGeometry();
  trailGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(TMAX * 2 * 3), 3).setUsage(THREE.DynamicDrawUsage));
  trailGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(TMAX * 2 * 4), 4).setUsage(THREE.DynamicDrawUsage));
  const idxs = []; for (let i = 0; i < TMAX - 1; i++) { const a = i * 2; idxs.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  trailGeo.setIndex(idxs); trailGeo.setDrawRange(0, 0);
  const trailMesh = new THREE.Mesh(trailGeo, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2 }));
  trailMesh.frustumCulled = false; trailMesh.renderOrder = 2; scene.add(trailMesh);

  function setPath(p) { path = p; pi = 0; }
  function planTo(tx, tz) { setPath(astar([rx, rz], [tx, tz]).slice(1)); }

  function setActivity(a) {
    if (a === activity) return;
    const first = activity === null; activity = a;
    if (['cleaning'].includes(a)) {
      mode = 'clean'; atDock = false;
      const key = ed && ed.sel.size ? [...ed.sel].sort().join('|') : '';
      if (!cleanRoute || key !== cleanRouteKey) { cleanRoute = buildCleanRoute(); cleanRouteKey = key; }
      if (first) { const m = Math.floor(cleanRoute.length * 0.35); rx = cleanRoute[m][0]; rz = cleanRoute[m][1]; setPath(cleanRoute.slice(m + 1)); }
      else {
        // en yakın rota noktasından devam et (istasyondaysa başa dön)
        let best = 0, bd = 1e9; cleanRoute.forEach((p, i) => { const d = Math.hypot(p[0] - rx, p[1] - rz); if (d < bd) { bd = d; best = i; } });
        const start = atDockPose() ? 0 : best; setPath([...astar([rx, rz], cleanRoute[start]).slice(1), ...cleanRoute.slice(start + 1)]);
      }
    } else if (a === 'returning' || a === 'charging' || a === 'docked') {
      if (first || (atDockPose() && Math.hypot(rx - DOCK.x, rz - DOCK.z) < 0.05)) { snapDock(); mode = 'docked'; }
      else { mode = 'return'; setPath([...astar([rx, rz], [DOCK.ax, DOCK.az]).slice(1), [DOCK.ax, DOCK.az], [DOCK.x, DOCK.z]]); }
    } else if (a === 'paused') { mode = 'hold'; }
    else if (a === 'error') { mode = 'hold'; }
    else { // idle / offline
      if (first) { snapDock(); mode = 'docked'; } else mode = 'hold';
    }
  }
  const atDockPose = () => Math.hypot(rx - DOCK.x, rz - DOCK.z) < 0.4;
  function snapDock() { rx = DOCK.x; rz = DOCK.z; yaw = DOCK.yaw; path = []; atDock = true; speed = 0; }

  const clock = new THREE.Clock(); let shadowTick = 0, tAcc = 0;
  const colors = { cleaning: 0x34d399, paused: 0xfbbf24, returning: 0x60a5fa, charging: 0xa78bfa, docked: 0xa78bfa, error: 0xff453a, idle: 0xffffff };

  function stepRobot(dt) {
    if (live) {   // gerçek konum: son bilinen noktaya yumuşak yaklaş, yönü theta'dan al
      const dx = live.sx - rx, dz = live.sz - rz, d = Math.hypot(dx, dz);
      if (d > 3) { rx = live.sx; rz = live.sz; } else { const k = 1 - Math.exp(-dt * 1.4); rx += dx * k; rz += dz * k; }
      speed = Math.min(1, d * 1.4);
      if (live.yaw != null) { let dy = live.yaw - yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); yaw += dy * (1 - Math.exp(-dt * 6)); }
      else if (d > 0.03) { const want = Math.atan2(dz, dx); let dy = want - yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); yaw += dy * (1 - Math.exp(-dt * 6)); }
      robot.position.set(rx, 0, rz); robot.rotation.y = -yaw;
      lidar.rotation.y += dt * 9; brush.rotation.y += dt * 14 * (speed > 0.05 ? 1 : 0.3);
      return;
    }
    const moving = mode === 'clean' || mode === 'return';
    if (moving && path.length) {
      const tgt = path[pi]; const dx = tgt[0] - rx, dz = tgt[1] - rz, dist = Math.hypot(dx, dz);
      const want = Math.atan2(dz, dx); let dy = want - yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      const turn = 4.5 * dt; yaw += Math.max(-turn, Math.min(turn, dy));
      const align = Math.max(0, Math.cos(dy)), vmax = mode === 'return' ? 1.0 : 0.9;
      speed += ((Math.abs(dy) > 0.5 ? 0.05 : vmax * Math.min(1, 0.3 + align)) - speed) * Math.min(1, dt * 5);
      const stepLen = Math.min(dist, speed * dt);
      if (dist > 1e-4 && Math.abs(dy) < 1.2) { rx += dx / dist * stepLen; rz += dz / dist * stepLen; }
      if (dist < 0.04) { pi++; if (pi >= path.length) { path = []; onPathEnd(); } }
    } else speed *= 0.8;
    robot.position.set(rx, 0, rz); robot.rotation.y = -yaw;
    const spin = moving ? 1 : 0;
    lidar.rotation.y += dt * (mode === 'clean' ? 9 : spin * 4);
    brush.rotation.y += dt * 14 * spin;
  }
  function onPathEnd() {
    if (mode === 'clean') { loops++; trail.length = 0; setPath([...astar([rx, rz], cleanRoute[0]).slice(1), ...cleanRoute.slice(1)]); }
    else if (mode === 'return') { mode = 'docked'; atDock = true; yaw = DOCK.yaw; }
  }
  function updateTrail() {
    if (live) { trailGeo.setDrawRange(0, 0); return; }
    const moving = (mode === 'clean' || mode === 'return') && speed > 0.05;
    if (moving) { const l = trail[trail.length - 1]; if (!l || Math.hypot(l[0] - rx, l[1] - rz) > 0.07) { trail.push([rx, rz]); if (trail.length > TMAX) trail.shift(); } }
    else if (mode === 'docked' && trail.length) trail.shift();
    const n = trail.length; if (n < 2) { trailGeo.setDrawRange(0, 0); return; }
    const pos = trailGeo.attributes.position.array, col = trailGeo.attributes.color.array;
    for (let i = 0; i < n; i++) {
      const p = trail[i], q = trail[Math.min(n - 1, i + 1)], r0 = trail[Math.max(0, i - 1)];
      let dx = q[0] - r0[0], dz = q[1] - r0[1]; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
      const w = 0.11; pos.set([p[0] - dz * w, 0.012, p[1] + dx * w, p[0] + dz * w, 0.012, p[1] - dx * w], i * 6);
      const a = Math.pow(i / (n - 1), 1.6) * 0.5; col.set([1, 0.42, 0.45, a, 1, 0.42, 0.45, a], i * 8);
    }
    trailGeo.attributes.position.needsUpdate = trailGeo.attributes.color.needsUpdate = true;
    trailGeo.setDrawRange(0, (n - 1) * 6);
  }
  function updateLed(t) {
    const a = activity || 'idle'; let c = colors[a] ?? 0xffffff, k = 1;
    if (a === 'error') k = Math.sin(t * 9) > 0 ? 2.5 : 0.1;
    else if (mode === 'docked' && (a === 'charging' || a === 'docked' || a === 'returning')) k = 1.2 + Math.sin(t * 2.5) * 0.9;
    else if (a === 'paused') k = 1.2 + Math.sin(t * 4) * 0.3;
    else if (a === 'idle') k = 0.5;
    ledMat.color.setHex(c); ledMat.emissive.setHex(c); ledMat.emissiveIntensity = Math.max(0, k);
    dockLed.material.emissive.setHex(mode === 'docked' ? 0x2f7bff : 0x202838); dockLed.material.emissiveIntensity = mode === 'docked' ? 1.2 + Math.sin(t * 2.5) * 0.8 : 0.2;
  }


  // ======================= GERÇEK KONUM (setLive) =======================
  let live = null, liveTarget = null;
  const LMAX = 420;
  const liveGeo = new THREE.BufferGeometry();
  liveGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(LMAX * 2 * 3), 3).setUsage(THREE.DynamicDrawUsage));
  { const ix = []; for (let i = 0; i < LMAX - 1; i++) { const a = i * 2; ix.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); } liveGeo.setIndex(ix); liveGeo.setDrawRange(0, 0); }
  const liveMesh = new THREE.Mesh(liveGeo, new THREE.MeshBasicMaterial({ color: 0xff6b73, transparent: true, opacity: 0.42, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2 }));
  liveMesh.frustumCulled = false; liveMesh.renderOrder = 2; scene.add(liveMesh);
  function setLive(d) {
    if (!d || d.x == null) {
      if (live) { live = null; liveGeo.setDrawRange(0, 0); const a = activity; activity = '__resume'; setActivity(a); }   // tahmini hareket
      return;
    }
    const [sx, sz] = mapToScene(d.x, d.y);
    const first = !live;
    live = { sx, sz, yaw: d.theta == null ? null : -d.theta };
    if (first) { mode = 'live'; atDock = false; path = []; trail.length = 0; if (!d.keep) { rx = sx; rz = sz; } }
    const pts = (d.path || []).slice(-LMAX);
    const pos = liveGeo.attributes.position.array, n = pts.length;
    for (let i = 0; i < n; i++) {
      const [px, pz] = mapToScene(pts[i][0], pts[i][1]), [qx, qz] = mapToScene(pts[Math.min(n - 1, i + 1)][0], pts[Math.min(n - 1, i + 1)][1]), [ox, oz] = mapToScene(pts[Math.max(0, i - 1)][0], pts[Math.max(0, i - 1)][1]);
      let dx = qx - ox, dz = qz - oz; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
      const w = 0.07; pos.set([px - dz * w, 0.016, pz + dx * w, px + dz * w, 0.016, pz - dx * w], i * 6);
    }
    liveGeo.attributes.position.needsUpdate = true;
    liveGeo.setDrawRange(0, Math.max(0, (n - 1) * 6));
    kick();
  }

  // ======================= ALAN SEÇİMİ (oda vurgusu + KARE seçimi) =======================
  const MAPB = { x0: GX0, x1: GX0 + GW * CELL, y0: map.yTop - GH * CELL, y1: map.yTop };   // harita çerçevesi sınırları (m)
  const clampX = (v) => Math.max(MAPB.x0, Math.min(MAPB.x1, v)), clampY = (v) => Math.max(MAPB.y0, Math.min(MAPB.y1, v));
  let selMode = 'none';
  const selGroup = new THREE.Group(); scene.add(selGroup);
  const CORAL = 0xff5a5f;
  const fillMat = new THREE.MeshBasicMaterial({ color: CORAL, transparent: true, opacity: 0.33, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3 });
  let roomMesh = null;
  function highlightRooms(ids) {
    if (roomMesh) { selGroup.remove(roomMesh); roomMesh.geometry.dispose(); roomMesh = null; }
    const want = new Set((ids || []).map(String)); if (!want.size) return;
    const geos = [];
    for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) if (want.has(G[j][i])) geos.push(new THREE.PlaneGeometry(CELL, CELL).rotateX(-Math.PI / 2).translate(cx(i), 0.03, cz(j)));
    if (!geos.length) return;
    roomMesh = new THREE.Mesh(mergeGeometries(geos, false), fillMat); roomMesh.renderOrder = 3; selGroup.add(roomMesh);
    geos.forEach((g) => g.dispose()); kick();
  }

  // ---- Güncel kat verisi (gerçek zemin hücreleri, 5 cm) ----
  const PX = 4;   // kaplama dokusunda hücre başına piksel
  let FL = null, ed = null, BS = 0.5, floorInfo = null, labelEls = [], routeLine = null, routeOn = true, labelsOn = true, ovMesh = null, ovCv = null, ovBase = null, ovTex = null, wantMode = null;
  let covMesh = null, covTex = null, covOn = false;   // son temizliğin gerçekten süpürdüğü alan (rota + 17 cm gövde yarıçapı)
  // düzenleyici: yasak alanlar (harita m), bekleyen seçim, oda içi engeller
  let zones = [], zoneDraft = null, pendingSel = null, OBS = null, obView = { obs: {}, sel: null }, obHover = null;
  const EDIT_MODES = new Set(['blocks', 'zones', 'obstacles']);
  const isEdit = (m) => EDIT_MODES.has(m);
  const banned = (b) => zones.length > 0 && BL.inZone(zones, b.x, b.y);
  const emitBlocks = () => {
    if (!FL) {
      const empty = { ready: false, count: 0, area: 0, rects: [], canUndo: false, B: BS, rooms: [], keys: [] };
      opts.onBlocks?.(empty); return empty;
    }
    const rects = BL.selRects(FL, ed), st = BL.selStats(FL, ed);
    const rooms = (FL.F.rooms || []).filter((r) => ed.blocks.some((b, i) => b.room === r.id && ed.kept[i])).map((r) => ({ id: r.id, name: r.name }));   // yalnız süpürgenin odası
    if (ed.blocks.some((b, i) => b.room === 0 && ed.kept[i])) rooms.push({ id: 0, name: 'Odasız alan' });
    const out = { ready: true, count: ed.sel.size, area: st.area, rects, canUndo: ed.undo.length > 0, B: ed.B, rooms, floor: FL, keys: [...ed.sel] };
    opts.onBlocks?.(out); return out;
  };
  function drawBase() {
    const { w, h } = FL.F, ctx = ovBase.getContext('2d'), img = ctx.createImageData(w * PX, h * PX), d = img.data;
    const ban = ed.blocks.map(banned);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const bi = ed.blockOf[y * w + x]; if (bi < 0 || !ed.kept[bi]) continue;
      const Y0 = (h - 1 - y) * PX, X0 = x * PX;
      const other = (X, Y) => X < 0 || Y < 0 || X >= w || Y >= h || ed.blockOf[Y * w + X] !== bi;
      const L = other(x - 1, y), R = other(x + 1, y), T = other(x, y + 1), Bm = other(x, y - 1);
      for (let py = 0; py < PX; py++) for (let px = 0; px < PX; px++) {
        const edge = (L && px === 0) || (R && px === PX - 1) || (T && py === 0) || (Bm && py === PX - 1);
        const o = ((Y0 + py) * w * PX + X0 + px) * 4;
        if (ban[bi]) { d[o] = 229; d[o + 1] = 51; d[o + 2] = 42; d[o + 3] = edge ? 200 : 70; }
        else { d[o] = 255; d[o + 1] = 255; d[o + 2] = 255; d[o + 3] = edge ? 200 : 30; }
      }
    }
    ctx.putImageData(img, 0, 0);
  }
  function drawOverlay() {
    if (!ed) return;
    const { w, h } = FL.F, ctx = ovCv.getContext('2d');
    ctx.clearRect(0, 0, ovCv.width, ovCv.height);
    const show = selMode === 'blocks';
    ovMesh.visible = show;
    if (show) {
      ctx.drawImage(ovBase, 0, 0);
      ctx.fillStyle = 'rgba(255,90,95,.62)';
      for (const key of ed.sel) { const bi = ed.byKey.get(key); if (bi === undefined) continue; for (const i of ed.blocks[bi].cells) ctx.fillRect((i % w) * PX, (h - 1 - ((i / w) | 0)) * PX, PX, PX); }
      const b = ed.blocks[ed.hover];
      if (b) { ctx.fillStyle = 'rgba(0,179,199,.6)'; for (const i of b.cells) ctx.fillRect((i % w) * PX, (h - 1 - ((i / w) | 0)) * PX, PX, PX); }
    }
    ovTex.needsUpdate = true; kick();
  }
  // yalnız süpürgenin odasındaki bloklar gösterilir/seçilebilir (blok merkezi temiz ızgarada zemin hücresine denk gelmeli)
  const maskBlocks = () => { ed.kept = ed.blocks.map((b) => floorAt(b.x, -b.y)); };
  function rebuildBlocks(B) {
    BS = B; Object.assign(ed, BL.buildBlocks(FL, B)); maskBlocks(); ed.sel.clear(); drawBase(); drawOverlay(); emitBlocks();
  }
  // son temizlik rotasından kapsama: robotun 17 cm gövde yarıçapıyla süpürdüğü hücreler
  // (bulut temizlik kaydındaki rota; rota çizgisiyle aynı kaynak)
  function buildCoverage(P) {
    if (covMesh) { scene.remove(covMesh); covMesh.geometry.dispose(); covTex?.dispose(); covMesh = null; covTex = null; }
    covOn = P.length > 10;
    if (!covOn) { if (FL) FL.F.clean = null; return; }
    const { w, h, res, ox, oy } = FL.F, S = 2, R = 0.17, STEP = 0.05;
    const c = document.createElement('canvas'); c.width = w * S; c.height = h * S;
    const ctx = c.getContext('2d'); ctx.fillStyle = '#30d158';
    const cells = new Set();
    for (let i = 0; i < P.length; i++) {
      const [x, y] = P[i], [px, py] = i ? P[i - 1] : [x, y];
      const n = Math.max(1, Math.ceil(Math.hypot(x - px, y - py) / 0.04));
      for (let k = 0; k <= n; k++) {
        const xx = px + (x - px) * k / n, yy = py + (y - py) * k / n;
        ctx.beginPath(); ctx.arc((xx - ox) / res * S, (h - (yy - oy) / res) * S, R / res * S, 0, Math.PI * 2); ctx.fill();
        const g0 = Math.floor((xx - R - ox) / STEP), g1 = Math.floor((xx + R - ox) / STEP);
        const h0 = Math.floor((yy - R - oy) / STEP), h1 = Math.floor((yy + R - oy) / STEP);
        for (let gx = g0; gx <= g1; gx++) for (let gy = h0; gy <= h1; gy++) {
          const mx = ox + (gx + 0.5) * STEP, my = oy + (gy + 0.5) * STEP;
          if (Math.hypot(mx - xx, my - yy) <= R) cells.add(gy * 100000 + gx);
        }
      }
    }
    FL.F.clean = { area: cells.size * STEP * STEP, points: P.length };
    covTex = new THREE.CanvasTexture(c); covTex.colorSpace = THREE.SRGBColorSpace;
    covMesh = new THREE.Mesh(new THREE.PlaneGeometry(w * res, h * res),
      new THREE.MeshBasicMaterial({ map: covTex, transparent: true, opacity: 0.3, depthWrite: false, depthTest: true }));
    covMesh.rotation.x = -Math.PI / 2; covMesh.renderOrder = 5; covMesh.visible = routeOn;
    const [mx, mz] = mapToScene(ox + w * res / 2, oy + h * res / 2); covMesh.position.set(mx, 0.035, mz);
    scene.add(covMesh);
  }
  function initFloor(F) {
    FL = BL.prepFloor(F);
    const { w, h, res } = F;
    if (ovMesh) { scene.remove(ovMesh); ovMesh.geometry.dispose(); ovTex.dispose(); }
    ovCv = document.createElement('canvas'); ovCv.width = w * PX; ovCv.height = h * PX;
    ovBase = document.createElement('canvas'); ovBase.width = w * PX; ovBase.height = h * PX;
    ovTex = new THREE.CanvasTexture(ovCv); ovTex.colorSpace = THREE.SRGBColorSpace;
    ovMesh = new THREE.Mesh(new THREE.PlaneGeometry(w * res, h * res), new THREE.MeshBasicMaterial({ map: ovTex, transparent: true, depthWrite: false, depthTest: false }));
    ovMesh.rotation.x = -Math.PI / 2; ovMesh.renderOrder = 7; ovMesh.visible = false;
    const [px, pz] = mapToScene(F.ox + w * res / 2, F.oy + h * res / 2); ovMesh.position.set(px, 0.06, pz);
    scene.add(ovMesh);
    const prevSel = pendingSel ?? (ed ? [...ed.sel] : []); pendingSel = null;
    ed = { undo: [], hover: -1, sel: new Set(), ...BL.buildBlocks(FL, BS) }; maskBlocks();
    for (const k of prevSel) { const bi = ed.byKey.get(k); if (bi !== undefined && ed.kept[bi] && !banned(ed.blocks[bi])) ed.sel.add(k); }
    drawBase(); drawOverlay();
    buildObstacles();
    // rota (kayıtlı son temizlik) ve oda etiketleri (m²)
    if (routeLine) { scene.remove(routeLine); routeLine.geometry.dispose(); }
    const P = (F.path || []).length > 10 ? F.path : [];
    routeLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints(P.map(([x, y]) => { const [sx, sz] = mapToScene(x, y); return new THREE.Vector3(sx, 0.05, sz); })), new THREE.LineBasicMaterial({ color: 0x00d6e8, transparent: true, opacity: 0.85, depthTest: false }));
    routeLine.renderOrder = 6; routeLine.visible = routeOn && P.length > 0; scene.add(routeLine);
    buildCoverage(P);
    labelEls.forEach((l) => l.el.remove()); labelEls = [];
    const acc = {};
    for (let i = 0; i < w * h; i++) { if (FL.cls(i) === 1) { const r = FL.room(i); if (r) acc[r] = (acc[r] || 0) + 1; } }
    for (const r of F.rooms || []) {
      if (!acc[r.id]) continue;
      { const [lx, lz] = mapToScene(r.pos[0], r.pos[1]); if (!floorAt(lx, lz)) continue; }   // yalnız süpürgenin odası
      const el = document.createElement('div'); el.className = 'rlabel';
      el.append(String(r.name).replace(/^Room(\d+)$/, 'Oda $1')); const sm = document.createElement('small'); sm.textContent = `${(acc[r.id] * res * res).toFixed(1).replace('.', ',')} m²`; el.append(sm);
      el.hidden = !labelsOn; container.appendChild(el);
      const [sx, sz] = mapToScene(r.pos[0], r.pos[1]);
      labelEls.push({ el, v: new THREE.Vector3(sx, 0.35, sz) });
    }
    floorInfo = F; opts.onFloor?.(F);
    if (wantMode) { const m = wantMode; wantMode = null; setSelectMode(m, true); }
    emitBlocks(); kick();
  }
  function loadFloor() {
    fetch('/api/mapedit/live-floor', { cache: 'no-store' }).then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(initFloor).catch((e) => { console.warn('güncel kat alınamadı', e.message); opts.onFloorError?.(e.message); });
  }
  loadFloor();
  function updateLabels() {
    const list = labelsOn ? labelEls.concat(zoneLabels) : zoneLabels;
    if (!list.length) return;
    const w = renderer.domElement.clientWidth, h = renderer.domElement.clientHeight;
    for (const l of list) {
      const p = l.v.clone().project(camera);
      l.el.style.display = p.z > 1 ? 'none' : '';
      l.el.style.transform = `translate(-50%,-100%) translate(${(p.x * 0.5 + 0.5) * w}px,${(-p.y * 0.5 + 0.5) * h}px)`;
    }
  }
  const snap = () => { ed.undo.push(JSON.stringify([...ed.sel])); if (ed.undo.length > 60) ed.undo.shift(); };
  const blocksChanged = () => { drawOverlay(); emitBlocks(); };
  function selectRoomBlocks(id) {
    if (!ed) return; snap();
    ed.blocks.forEach((b, i) => { if (b.room === id && ed.kept[i]) ed.sel.add(b.key); });
    blocksChanged();
  }
  function undoBlocks() { if (!ed || !ed.undo.length) return; ed.sel = new Set(JSON.parse(ed.undo.pop()).filter((k) => ed.byKey.has(k))); blocksChanged(); }
  function clearBlocks() { if (!ed || !ed.sel.size) return; snap(); ed.sel.clear(); blocksChanged(); }
  function setBlockSelection(keys) {
    if (!ed) { pendingSel = [...(keys || [])]; return; }
    ed.sel = new Set((keys || []).filter((k) => { const bi = ed.byKey.get(k); return bi !== undefined && ed.kept[bi] && !banned(ed.blocks[bi]); }));
    blocksChanged();
  }

  // ---- yasak alanlar: kırmızı yarı saydam kutu + ad etiketi (harita metresi) ----
  const ZONE_H = 0.3, zoneGroup = new THREE.Group(); scene.add(zoneGroup);
  const zoneMat = new THREE.MeshBasicMaterial({ color: 0xe5332a, transparent: true, opacity: 0.28, depthWrite: false });
  const draftMat = new THREE.MeshBasicMaterial({ color: 0xe5332a, transparent: true, opacity: 0.16, depthWrite: false });
  const zoneEdge = new THREE.LineBasicMaterial({ color: 0xff5a4f });
  let zoneLabels = [];
  function renderZones() {
    zoneGroup.children.forEach((c) => c.children.forEach((o) => o.geometry?.dispose()));
    zoneGroup.clear(); zoneLabels.forEach((l) => l.el.remove()); zoneLabels = [];
    for (const z of zoneDraft ? [...zones, zoneDraft] : zones) {
      const sx = z.x2 - z.x1, sy = z.y2 - z.y1, g = new THREE.BoxGeometry(sx, ZONE_H, sy);
      const c = new THREE.Group(), m = new THREE.Mesh(g, z === zoneDraft ? draftMat : zoneMat);
      m.renderOrder = 8; c.add(m, new THREE.LineSegments(new THREE.EdgesGeometry(g), zoneEdge));
      const [px, pz] = mapToScene((z.x1 + z.x2) / 2, (z.y1 + z.y2) / 2); c.position.set(px, ZONE_H / 2, pz);
      zoneGroup.add(c);
      if (z.name && z !== zoneDraft) {
        const el = document.createElement('div'); el.className = 'zlabel'; el.textContent = z.name; container.appendChild(el);
        zoneLabels.push({ el, v: new THREE.Vector3(px, ZONE_H + 0.1, pz) });
      }
    }
    kick();
  }
  function setZones(list) {
    zones = (list || []).map((z) => ({ x1: z.x1, y1: z.y1, x2: z.x2, y2: z.y2, name: z.name || '' }));
    renderZones();
    if (!ed) return;
    let drop = false;
    for (const k of [...ed.sel]) { const b = ed.blocks[ed.byKey.get(k)]; if (b && banned(b)) { ed.sel.delete(k); drop = true; } }
    drawBase(); drawOverlay(); if (drop) emitBlocks();
  }

  // ---- oda içi engeller (LIDAR kümeleri): yalnız "obstacles" modunda, yükseklikleri düzenleyiciden ----
  const obGroup = new THREE.Group(); obGroup.visible = false; scene.add(obGroup);
  const unitBox = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), obDummy = new THREE.Object3D();
  function buildObstacles() {
    obGroup.children.forEach((g) => g.children.forEach((m) => m.dispose?.()));
    obGroup.clear();
    const det = BL.detectObstacles(FL), { w, res, ox, oy } = FL.F;
    // yalnız tasarlanmış odanın içindekiler seçilebilir (merkez, oda dış hattında)
    const kept = det.obstacles.filter((ob) => { const [sx, sz] = mapToScene(ob.cx, ob.cy); return inPoly(sx - OX, sz - OZ); });
    for (const ob of kept) {
      const runs = BL.cellRuns(ob.cells, w);
      ob.mat = new THREE.MeshStandardMaterial({ color: ob.kind === 'engel' ? 0xe0a84f : 0xb68a55, roughness: 0.6, transparent: true, opacity: 0.78, emissive: 0x00b3c7, emissiveIntensity: 0 });
      const m = new THREE.InstancedMesh(unitBox, ob.mat, runs.length);
      runs.forEach((r, n) => {
        const [px, pz] = mapToScene(ox + (r.x + r.len / 2) * res, oy + (r.y + 0.5) * res);
        obDummy.position.set(px, 0, pz); obDummy.scale.set(r.len * res, 1, res); obDummy.updateMatrix(); m.setMatrixAt(n, obDummy.matrix);
      });
      m.renderOrder = 9;
      const g = new THREE.Group(); g.add(m); ob.group = g; obGroup.add(g);
    }
    OBS = { all: det.obstacles, kept, obId: det.obId, keptSet: new Set(kept) };
    applyObView();
    opts.onObstacles?.({ all: det.obstacles, kept });
  }
  function applyObView() {
    if (!OBS) return;
    for (const ob of OBS.kept) {
      const s = obView.obs[ob.key] || {};
      ob.group.scale.y = s.h ?? ob.defH;
      ob.mat.emissiveIntensity = ob.key === obView.sel ? 0.6 : ob === obHover ? 0.28 : 0;
    }
    kick();
  }
  function setObstacleState(s) { obView = { obs: s?.obs || {}, sel: s?.sel ?? null }; applyObView(); }
  // işaretçinin altındaki (ya da 15 cm yakınındaki) oda içi engel
  function obstacleAt(e) {
    const p = floorPoint(e); if (!p || !OBS) return null;
    const { w, h, res, ox, oy } = FL.F, X = Math.floor((p[0] - ox) / res), Y = Math.floor((p[1] - oy) / res);
    let best = null, bd = 1e9;
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
      const x = X + dx, y = Y + dy; if (x < 0 || y < 0 || x >= w || y >= h) continue;
      const id = OBS.obId[y * w + x]; if (id < 0) continue;
      const ob = OBS.all[id]; if (!OBS.keptSet.has(ob)) continue;
      const d = dx * dx + dy * dy; if (d < bd) { bd = d; best = ob; }
    }
    return best;
  }

  // kamera: üstten bakış animasyonu
  let camAnim = null, topView = false;
  function topDown() {
    const t = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)), asp = camera.aspect;
    const d = Math.max((SPANZ / 2 + 1.0) / t, (SPANX / 2 + 1.3) / (t * asp));
    return new THREE.Vector3(MID.x, d, MID.z + 0.001);   // güneyden hafif kayık: ekranın üstü = kuzey
  }
  function flyTo(pos, tgt, after) { camAnim = { t: 0, p0: camera.position.clone(), t0: controls.target.clone(), p1: pos, t1: tgt, after }; kick(); }
  // Eğik / Üstten kamera düğmeleri (kare seçerken üstten bakış zorunlu)
  function setView(k) {
    if (k === 'top') { topView = true; controls.minPolarAngle = 0; userMoved = true; lastInteract = performance.now() + 1e9; flyTo(topDown(), MID.clone()); }
    else {
      if (isEdit(selMode)) return;
      topView = false; lastInteract = performance.now();
      flyTo(HOME_POS.clone(), HOME_TGT.clone(), () => { controls.minPolarAngle = 0.12; userMoved = false; });
    }
  }
  function setSelectMode(m, force) {
    if (m === selMode && !force) return;
    if (isEdit(m) && !FL) { wantMode = m; selMode = m; renderer.domElement.style.cursor = 'crosshair'; return; }   // kat verisi gelince açılır
    const was = selMode; selMode = m; wantMode = null;
    renderer.domElement.style.cursor = m === 'blocks' || m === 'zones' ? 'crosshair' : '';
    if (isEdit(m)) {
      controls.minPolarAngle = 0; controls.enableRotate = false; controls.enablePan = false; controls.autoRotate = false; userMoved = true; lastInteract = performance.now() + 1e9;
      if (!isEdit(was) || force) flyTo(topDown(), MID.clone());
    } else {
      controls.enableRotate = true; controls.enablePan = true; lastInteract = performance.now();
      if (isEdit(was) && !topView) flyTo(HOME_POS.clone(), HOME_TGT.clone(), () => { controls.minPolarAngle = 0.12; userMoved = false; });
      else if (isEdit(was)) lastInteract = performance.now() + 1e9;
    }
    if (m !== 'room') highlightRooms([]);
    obGroup.visible = m === 'obstacles';
    if (m !== 'obstacles' && obHover) { obHover = null; applyObView(); }
    drawOverlay();
  }
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), hit = new THREE.Vector3();
  function floorPoint(e) {
    const r = renderer.domElement.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    if (!ray.ray.intersectPlane(plane, hit)) return null;
    const [mx, my] = sceneToMap(hit.x, hit.z); return [clampX(mx), clampY(my)];
  }
  const blockAt = (e) => {
    const p = floorPoint(e); if (!p || !FL) return -1;
    const { w, h, res, ox, oy } = FL.F, cx0 = Math.floor((p[0] - ox) / res), cy0 = Math.floor((p[1] - oy) / res);
    const bi = cx0 >= 0 && cy0 >= 0 && cx0 < w && cy0 < h ? ed.blockOf[cy0 * w + cx0] : -1;
    return bi >= 0 && ed.kept[bi] ? bi : -1;
  };
  let drag = null, zdrag = null;
  const applyBlock = (bi) => { const b = ed.blocks[bi]; if (!b) return; if (drag.val) { if (!banned(b)) ed.sel.add(b.key); } else ed.sel.delete(b.key); };
  const cv = renderer.domElement;
  // yasak alan çizimi: basılı tutup sürükle; 20 cm'den küçükse yok sayılır
  cv.addEventListener('pointerdown', (e) => {
    if (!FL || e.button !== 0) return;
    if (selMode === 'zones') {
      const p = floorPoint(e); if (!p) return;
      e.preventDefault(); cv.setPointerCapture(e.pointerId);
      zdrag = { x0: p[0], y0: p[1] }; zoneDraft = { x1: p[0], y1: p[1], x2: p[0], y2: p[1] }; renderZones();
    } else if (selMode === 'obstacles') {
      e.preventDefault(); opts.onObstaclePick?.(obstacleAt(e)?.key ?? null);
    }
  });
  cv.addEventListener('pointermove', (e) => {
    if (!FL) return;
    if (selMode === 'zones' && zdrag) {
      const p = floorPoint(e); if (!p) return;
      zoneDraft = { x1: Math.min(zdrag.x0, p[0]), y1: Math.min(zdrag.y0, p[1]), x2: Math.max(zdrag.x0, p[0]), y2: Math.max(zdrag.y0, p[1]) };
      renderZones();
    } else if (selMode === 'obstacles') {
      const ob = obstacleAt(e);
      if (ob !== obHover) { obHover = ob; cv.style.cursor = ob ? 'pointer' : ''; applyObView(); }
    }
  });
  const endZone = () => {
    if (!zdrag) return;
    const z = zoneDraft; zdrag = null; zoneDraft = null; renderZones();
    if (z && z.x2 - z.x1 >= 0.2 && z.y2 - z.y1 >= 0.2) opts.onZoneDrawn?.({ x1: +z.x1.toFixed(3), y1: +z.y1.toFixed(3), x2: +z.x2.toFixed(3), y2: +z.y2.toFixed(3) });
  };
  cv.addEventListener('pointerup', endZone); cv.addEventListener('pointercancel', endZone);
  cv.addEventListener('pointerdown', (e) => {
    if (selMode !== 'blocks' || !FL || e.button !== 0) return;
    const bi = blockAt(e); e.preventDefault();
    cv.setPointerCapture(e.pointerId); snap();
    const b = ed.blocks[bi];
    drag = { val: !(b && ed.sel.has(b.key)), last: { clientX: e.clientX, clientY: e.clientY }, moved: false };
    applyBlock(bi); drawOverlay();
  });
  cv.addEventListener('pointermove', (e) => {
    if (selMode !== 'blocks' || !FL) return;
    const bi = blockAt(e);
    if (drag) {
      const last = drag.last, steps = Math.ceil(Math.hypot(e.clientX - last.clientX, e.clientY - last.clientY) / 4);
      for (let s = 1; s < steps; s++) applyBlock(blockAt({ clientX: last.clientX + (e.clientX - last.clientX) * s / steps, clientY: last.clientY + (e.clientY - last.clientY) * s / steps }));
      applyBlock(bi); drag.last = { clientX: e.clientX, clientY: e.clientY }; drag.moved = true;
      ed.hover = bi; drawOverlay();
    } else if (bi !== ed.hover) { ed.hover = bi; drawOverlay(); }
  });
  const endDrag = () => { if (!drag) return; drag = null; blocksChanged(); };
  cv.addEventListener('pointerup', endDrag); cv.addEventListener('pointercancel', endDrag);
  cv.addEventListener('pointerleave', () => { if (ed && !drag && ed.hover !== -1) { ed.hover = -1; drawOverlay(); } });

  // dönüşüm doğrulaması: sahne -> harita -> sahne gidiş-dönüş + ekran projeksiyonu üzerinden ışın
  function selfCheck() {
    const out = { ok: true, checks: [] };
    const add = (name, ok, info) => { out.checks.push({ name, ok, info }); if (!ok) out.ok = false; };
    for (const [mx, my] of [[-3.47, 0.62], [DOCK.x, -DOCK.z], [MAPB.x0, MAPB.y1]]) {
      const [sx, sz] = mapToScene(mx, my), [bx, by] = sceneToMap(sx, sz);
      add(`yuvarlak ${mx},${my}`, Math.abs(bx - mx) < 1e-9 && Math.abs(by - my) < 1e-9);
    }
    // ekran piksel -> yer ışını -> harita; sonra harita -> sahne -> ekran piksel
    const r = renderer.domElement.getBoundingClientRect();
    for (const [fx, fy] of [[0.5, 0.5], [0.3, 0.6], [0.7, 0.4]]) {
      const e = { clientX: r.left + r.width * fx, clientY: r.top + r.height * fy }, p = floorPoint(e);
      if (!p) { add('ışın', false, 'zemini kesmedi'); continue; }
      const [sx, sz] = mapToScene(p[0], p[1]), v = new THREE.Vector3(sx, 0, sz).project(camera);
      const px = (v.x * 0.5 + 0.5) * r.width, py = (-v.y * 0.5 + 0.5) * r.height;
      add(`ekran ${fx},${fy}`, Math.abs(px - r.width * fx) < 0.5 && Math.abs(py - r.height * fy) < 0.5, { px, py, map: p });
    }
    // yalnız tutulan odanın merkezi gerçekten o odanın zemin hücresinde mi?
    for (const rm of (map.rooms || []).filter((q) => inRoom(String(q.id)))) {
      const i = Math.floor((rm.pos[0] - map.x0) / CELL), j = Math.floor((map.yTop - rm.pos[1]) / CELL);
      add(`oda ${rm.id} merkezi`, isFloor(G[j]?.[i] ?? '.'), G[j]?.[i]);
    }
    out.dockScene = [DOCK.x, DOCK.z]; out.offset = [OX, OZ]; out.keptRoom = KEEP;
    add('dock zeminde', floorAt(DOCK.ax, DOCK.az) || floorAt(DOCK.x + 0.3, DOCK.z), [DOCK.ax, DOCK.az]);
    console.log('[room.selfCheck]', out.ok ? 'OK' : 'HATA', out);
    return out;
  }

  // ---------- günün saatine göre ışık ----------
  // Anahtar kareler (saat -> değerler); aradaki saatler doğrusal karışır. Gündüz tavan lambaları kapalı, pencereler
  // ve jaluziler parlak; akşam güneş alçalıp turuncuya döner, lambalar yanar; gece ay ışığı + sıcak iç mekân.
  const NIGHT = { sun: 0.06, sunCol: 0x8ea4ff, el: 35, hemi: 0.14, sky: 0x5a6a9a, amb: 0.05, win: 0.5, winCol: 0x8fa8ff, ceil: 1.1, niche: 5.5, lamp: 3.4, mon: 6.5, env: 0.12, exp: 1.0, blinds: 0.04, bloom: 0.35 };
  const DAWN = { sun: 1.0, sunCol: 0xffc08a, el: 12, hemi: 0.6, sky: 0xffe0c4, amb: 0.16, win: 7, winCol: 0xffe2c4, ceil: 1.2, niche: 1.4, lamp: 0.9, mon: 3.0, env: 0.32, exp: 1.04, blinds: 0.6, bloom: 0.08 };
  const DAY = { sun: 2.0, sunCol: 0xfffaf2, el: 55, hemi: 1.15, sky: 0xf2f6ff, amb: 0.28, win: 16, winCol: 0xe6efff, ceil: 0, niche: 0.5, lamp: 0, mon: 2.0, env: 0.6, exp: 1.12, blinds: 1, bloom: 0 };
  // Akşam üstü (varsayılan görünüm): alçak altın güneş uzun gölge düşürür, dolgu kısık -> ışık/gölge kontrastı ve derinlik
  const DUSK = { sun: 2.3, sunCol: 0xffa458, el: 17, hemi: 0.3, sky: 0xffc08c, amb: 0.05, win: 6, winCol: 0xffb070, ceil: 1.3, niche: 2.8, lamp: 1.9, mon: 3.6, env: 0.2, exp: 1.0, blinds: 0.55, bloom: 0.3 };
  const LIGHT_KEYS = [[0, NIGHT], [5.5, NIGHT], [7, DAWN], [9, DAY], [16, DAY], [18.5, DUSK], [20.5, NIGHT], [24, NIGHT]];
  const LIGHT_FIXED = { day: 12, evening: 18.5, night: 23 };
  const COLS = ['sunCol', 'sky', 'winCol'], cA = new THREE.Color(), cB = new THREE.Color();
  let lightMode = opts.lighting || 'evening', lightTimer = 0, lightHour = 12;
  if (SHUT) { SHUT.emissiveMap = SHUT.map; SHUT.needsUpdate = true; }   // jaluziler gündüz dışarıdan gelen ışıkla parlar
  const glowBase = glow ? glow.material.opacity ?? 1 : 1;
  function lightAt(h) {
    let i = 0; while (i < LIGHT_KEYS.length - 2 && h >= LIGHT_KEYS[i + 1][0]) i++;
    const [h0, a] = LIGHT_KEYS[i], [h1, b] = LIGHT_KEYS[i + 1], t = h1 > h0 ? Math.min(1, Math.max(0, (h - h0) / (h1 - h0))) : 0;
    const out = {};
    for (const k in a) out[k] = COLS.includes(k) ? cA.setHex(a[k]).lerp(cB.setHex(b[k]), t).getHex() : a[k] + (b[k] - a[k]) * t;
    return out;
  }
  function applyLight() {
    const now = new Date();
    lightHour = LIGHT_FIXED[lightMode] ?? now.getHours() + now.getMinutes() / 60;
    const L = lightAt(lightHour);
    // güneş: öğlen en yüksekte, sabah doğudan akşam batıdan (temel yön etrafında ±0.9 rad)
    const az = THREE.MathUtils.clamp((lightHour - 12) / 7, -1, 1) * 0.9, el = THREE.MathUtils.degToRad(L.el);
    const bx = 3 / Math.hypot(3, 8), bz = -8 / Math.hypot(3, 8), hx = bx * Math.cos(az) - bz * Math.sin(az), hz = bx * Math.sin(az) + bz * Math.cos(az);
    sun.position.set(MID.x + hx * 15 * Math.cos(el), 15 * Math.sin(el) + 1, MID.z + hz * 15 * Math.cos(el));
    sun.intensity = L.sun; sun.color.setHex(L.sunCol);
    hemi.intensity = L.hemi; hemi.color.setHex(L.sky); amb.intensity = L.amb;
    for (const s of winLights) { s.intensity = L.win; s.color.setHex(L.winCol); }
    for (const p of ceil) p.intensity = L.ceil;
    for (const s of nicheLights) s.intensity = L.niche;
    for (const p of lampLights) p.intensity = L.lamp;
    monitorGlow.intensity = L.mon;
    LIGHTM.emissiveIntensity = 0.25 + Math.min(1, L.ceil / 4.2) * 1.45;                  // tavan/niş armatürleri ışıkla birlikte yanar
    if (SHUT) { SHUT.emissive.setHex(L.winCol); SHUT.emissiveIntensity = L.blinds * 0.85; }
    if (glow) glow.material.opacity = glowBase * Math.min(1.2, L.mon / 3.2);
    scene.environmentIntensity = L.env; renderer.toneMappingExposure = L.exp;
    bloom.strength = L.bloom;
    renderer.shadowMap.needsUpdate = true; kick();
  }
  function setLighting(mode) {
    lightMode = LIGHT_FIXED[mode] != null ? mode : 'auto';
    clearInterval(lightTimer); lightTimer = 0;
    if (lightMode === 'auto') lightTimer = setInterval(applyLight, 60000);
    applyLight();
  }

  // ---------- bloom (parlama) ----------
  // HalfFloat + MSAA hedef: eşik (1.0) üstündeki ışık kaynakları taşar, ton eşleme en sonda (OutputPass) uygulanır.
  const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 }));
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(4, 4), 0.3, 0.5, 1.0);
  // Tuval saydam (arkada CSS zemin): parlama yalnız rengi toplar, alfaya dokunmaz; yoksa boş alan opaklaşır.
  Object.assign(bloom.blendMaterial, { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor });
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  // ---------- döngü ----------
  let raf = 0, running = true, lastInteract = performance.now(), autoRot = opts.autoRotate !== false;
  let userMoved = false;
  controls.addEventListener('start', () => { userMoved = true; lastInteract = performance.now(); controls.autoRotate = false; });
  controls.addEventListener('end', () => { lastInteract = performance.now(); });
  renderer.shadowMap.needsUpdate = true;
  function resize() {
    const w = container.clientWidth || 600, h = container.clientHeight || 380;
    renderer.setSize(w, h, false); composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(w, h); renderer.domElement.style.width = '100%'; renderer.domElement.style.height = '100%';
    camera.aspect = w / h; fitCamera(w / h); if (!userMoved) { camera.position.copy(HOME_POS); controls.target.copy(HOME_TGT); controls.update(); } camera.updateProjectionMatrix();
  }
  new ResizeObserver(resize).observe(container); resize();
  // kameraya dönük (dış tarafında kalınan) duvarlar alçalır: tall gizlenir, 0.22'lik kütük görünür; üstten bakışta hepsi alçak
  function updateWallVis() {
    const down = topView || isEdit(selMode); let ch = false;
    for (const w of WALLS) {
      const v = !(down || w.ox * (camera.position.x - w.px) + w.oz * (camera.position.z - w.pz) > 0.3);
      if (w.tall.visible !== v) { w.tall.visible = v; w.stub.visible = !v; ch = true; }
    }
    if (ch) renderer.shadowMap.needsUpdate = true;
  }
  function frame() {
    raf = 0;
    if (document.hidden || !visible) return;       // sayfa gizliyken döngü durur
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.05, clock.getDelta()); tAcc += dt;
    if (camAnim) {
      camAnim.t = Math.min(1, camAnim.t + dt / 0.75); const e = camAnim.t * camAnim.t * (3 - 2 * camAnim.t);
      camera.position.lerpVectors(camAnim.p0, camAnim.p1, e); controls.target.lerpVectors(camAnim.t0, camAnim.t1, e);
      if (camAnim.t >= 1) { const a = camAnim.after; camAnim = null; a?.(); }
    }
    stepRobot(dt); updateTrail(); updateLed(tAcc);
    controls.autoRotate = autoRot && selMode === 'none' && !topView && performance.now() - lastInteract > 12000;
    controls.update();
    updateWallVis();
    if ((speed > 0.02 || camAnim) && ++shadowTick % 4 === 0) renderer.shadowMap.needsUpdate = true;
    bloom.enabled = bloom.strength > 0 && !topView && !isEdit(selMode);   // gündüz beyaz yüzeyler patlamasın; kuşbakışı/düzenlemede net görüntü
    composer.render(); updateLabels();
  }
  let visible = true;
  const kick = () => { if (!raf && visible && !document.hidden) { clock.getDelta(); raf = requestAnimationFrame(frame); } };
  const onVis = () => kick();
  document.addEventListener('visibilitychange', onVis);
  setLighting(lightMode);
  kick();

  return {
    setActivity, setLive, setSelectMode, highlightRooms, selfCheck, setView, selectRoomBlocks, undoBlocks, clearBlocks,
    setBlockSelection, setZones, setObstacleState, setLighting,
    setBlockSize(B) { BS = B; if (ed) rebuildBlocks(B); },
    reloadFloor: loadFloor,
    setRouteVisible(v) { routeOn = !!v; if (routeLine) routeLine.visible = routeOn && routeLine.geometry.attributes.position.count > 0; if (covMesh) covMesh.visible = routeOn && covOn; liveMesh.visible = routeOn; kick(); },
    setLabelsVisible(v) { labelsOn = !!v; labelEls.forEach((l) => { l.el.hidden = !labelsOn; }); kick(); },
    blockState: emitBlocks,
    resetView() { topView = false; if (isEdit(selMode)) return; controls.minPolarAngle = 0.12; userMoved = false; camera.position.copy(HOME_POS); controls.target.copy(HOME_TGT); controls.update(); lastInteract = performance.now(); },
    setAutoRotate(v) { autoRot = !!v; },
    setVisible(v) { visible = !!v; if (visible) kick(); },
    debug: { sim(n, dt = 0.05) { for (let i = 0; i < n; i++) stepRobot(dt); }, get pos() { return [rx, rz, yaw, mode, path.length]; }, blockers, renderer, bloom, camera, controls, setActivity, dbg, DOCK, grid: () => ({ GW, GH, GX0, GZ0, CELL, G, free }), audit },
    get lighting() { return { mode: lightMode, hour: +lightHour.toFixed(2) }; },
    dispose() { visible = false; clearInterval(lightTimer); cancelAnimationFrame(raf); document.removeEventListener('visibilitychange', onVis); bloom.dispose(); composer.dispose(); renderer.dispose(); renderer.domElement.remove(); labelEls.forEach((l) => l.el.remove()); zoneLabels.forEach((l) => l.el.remove()); },
  };
}

