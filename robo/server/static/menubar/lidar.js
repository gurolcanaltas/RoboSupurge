
import * as THREE from 'three';
import { api, toast } from './common.js';
import * as BL from './blocks.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
{
const $ = id => document.getElementById(id);
const ROOM_COLORS = ['#d9dadc','#9cc5e8','#f2c38b','#a9d8b0','#e8a5b5','#c7b6e6','#f0e08a','#8fd3d0','#f4b59a','#b9c98e','#a7b4ef','#e9c4dd','#9fd6f2','#d8c09a','#c4e3a1','#f1a7a0'];
const STACK_GAP = 7;
const b64 = BL.b64, roomName = BL.roomName;

// --- sahne ---
const stage = $('stage');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
stage.appendChild(renderer.domElement);
const labelR = new CSS2DRenderer();
labelR.domElement.style.cssText = 'position:absolute;inset:0;pointer-events:none';
stage.appendChild(labelR.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 500);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true; controls.maxPolarAngle = Math.PI * 0.49; controls.minDistance = 3; controls.maxDistance = 80;
scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8f99, 1.3));
const sun = new THREE.DirectionalLight(0xffffff, 1.9);
sun.position.set(-8, 18, 10); sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -14, right: 14, top: 14, bottom: -14, near: 1, far: 60 });
sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.02;
scene.add(sun, sun.target);

scene.background = new THREE.Color('#15161a');

// --- kat kurulumu ---
function buildFloor(F) {
  const { w, h, res } = F, cells = b64(F.cells), heat = b64(F.heat);
  const cls = i => cells[i] & 3, room = i => cells[i] >> 2;
  // hücre merkezi -> sahne (x, -y); kat kendi merkezine taşınır
  const cx0 = F.ox + w * res / 2, cy0 = F.oy + h * res / 2;
  const toX = x => x - cx0, toZ = y => -(y - cy0);
  const group = new THREE.Group();

  // oda alanları ve merkezleri
  const acc = {};
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, r = room(i);
    if (cls(i) !== 1 || !r) continue;
    const a = acc[r] ||= { n: 0, sx: 0, sy: 0 };
    a.n++; a.sx += x; a.sy += y;
  }

  // zemin dokusu
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d'), img = ctx.createImageData(w, h);
  const rgb = ROOM_COLORS.map(c => new THREE.Color(c));
  const paint = heatOn => {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x, o = ((h - 1 - y) * w + x) * 4;
      if (cls(i) === 0) { img.data[o + 3] = 0; continue; }
      let c = cls(i) === 2 ? new THREE.Color('#8d9097') : rgb[room(i) % rgb.length].clone();
      if (border[i]) c.multiplyScalar(0.55);
      if (heatOn && heat[i]) c.lerp(new THREE.Color(heat[i] > 60 ? '#d7301f' : '#fdae61'), Math.min(0.85, 0.25 + heat[i] / 90));
      img.data[o] = c.r * 255; img.data[o + 1] = c.g * 255; img.data[o + 2] = c.b * 255; img.data[o + 3] = 255;
    }
    ctx.putImageData(img, 0, 0); tex.needsUpdate = true;
  };
  // oda sınırı: zemin hücresinin 4 komşusundan biri başka odanın zeminiyse (duvarsız geçiş)
  const border = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; if (cls(i) !== 1) continue;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
      const j = Y * w + X; if (cls(j) === 1 && room(j) !== room(i)) { border[i] = 1; break; }
    }
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.magFilter = THREE.NearestFilter; tex.colorSpace = THREE.SRGBColorSpace;
  paint(false);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(w * res, h * res),
    new THREE.MeshStandardMaterial({ map: tex, alphaTest: 0.5, roughness: 0.9 }));
  floor.rotation.x = -Math.PI / 2; floor.position.y = 0.001; floor.receiveShadow = true;
  group.add(floor);

  const { obstacles, obId } = BL.detectObstacles({ F, cls, room });

  // satır koşuları -> kutular (taban plakası ve duvarlar)
  const runs = (test, key) => {
    const out = [];
    for (let y = 0; y < h; y++) {
      let x = 0;
      while (x < w) {
        const i = y * w + x;
        if (!test(i)) { x++; continue; }
        const k = key(x, y); let e = x + 1;
        while (e < w && test(y * w + e) && key(e, y) === k) e++;
        out.push({ x, y, len: e - x, k }); x = e;
      }
    }
    return out;
  };
  const nearRoom = (x, y) => {
    for (let d = 1; d <= 3; d++) for (let dy = -d; dy <= d; dy++) for (let dx = -d; dx <= d; dx++) {
      const X = x + dx, Y = y + dy;
      if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
      const r = room(Y * w + X); if (r && cls(Y * w + X) === 1) return r;
    }
    return 0;
  };
  const box = new THREE.BoxGeometry(1, 1, 1); box.translate(0, 0.5, 0);
  const dummy = new THREE.Object3D();
  const inst = (list, mat, height, y0, color) => {
    const m = new THREE.InstancedMesh(box, mat, list.length);
    list.forEach((r, n) => {
      dummy.position.set(toX(F.ox + (r.x + r.len / 2) * res), y0, toZ(F.oy + (r.y + 0.5) * res));
      dummy.scale.set(r.len * res, height, res); dummy.updateMatrix();
      m.setMatrixAt(n, dummy.matrix);
      if (color) m.setColorAt(n, color(r));
    });
    return m;
  };
  const slab = inst(runs(i => cls(i) !== 0 || obId[i] >= 0, () => 0), new THREE.MeshStandardMaterial({ color: '#5c6068', roughness: 1 }), 0.12, -0.12);
  slab.receiveShadow = true; group.add(slab);
  const wallCol = rgb.map(c => c.clone().lerp(new THREE.Color('#ffffff'), 0.55));
  wallCol[0] = new THREE.Color('#f3f3f1');
  // tek başına kalan engel hücreleri (LIDAR gürültüsü) duvar olarak yükseltilmez
  const isWall = i => {
    if (cls(i) !== 2 || obId[i] >= 0) return false;
    const x = i % w, y = (i / w) | 0; let n = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const X = x + dx, Y = y + dy;
      if ((dx || dy) && X >= 0 && Y >= 0 && X < w && Y < h && cls(Y * w + X) === 2) n++;
    }
    return n >= 2;
  };
  const walls = inst(runs(isWall, nearRoom), new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.75 }), 1, 0,
    r => wallCol[r.k % wallCol.length]);
  walls.castShadow = walls.receiveShadow = true;
  const sill = inst(runs(i => border[i] === 1, () => 0), new THREE.MeshStandardMaterial({ color: '#2b2f36', roughness: 0.8 }), 0.03, 0);
  sill.receiveShadow = true; group.add(sill);
  const wallGroup = new THREE.Group(); wallGroup.add(walls); group.add(wallGroup);

  // engel kütleleri: her biri kendi grubunda, yüksekliği ayrı ayrı ayarlanır (group.scale.y)
  const obGroup = new THREE.Group(), obMeshes = [];
  for (const ob of obstacles) {
    const list = BL.cellRuns(ob.cells, w);
    ob.mat = new THREE.MeshStandardMaterial({ color: ob.kind === 'engel' ? '#c8ad7f' : '#a98f6a', roughness: 0.7, emissive: '#00b3c7', emissiveIntensity: 0 });
    const m = inst(list, ob.mat, 1, 0); m.castShadow = m.receiveShadow = true; m.userData.ob = ob;
    const g = new THREE.Group(); g.add(m); g.scale.y = ob.defH; ob.group = g; obMeshes.push(m); obGroup.add(g);
  }
  group.add(obGroup);

  // rota
  const P = F.path.length > 10 ? F.path : [];
  const pos = new Float32Array(P.length * 3), col = new Float32Array(P.length * 3);
  const cA = new THREE.Color('#00b3c7'), cB = new THREE.Color('#3b4cc0'), tmp = new THREE.Color();
  P.forEach(([x, y], n) => {
    pos.set([toX(x), 0.035, toZ(y)], n * 3);
    tmp.copy(cA).lerp(cB, n / P.length); col.set([tmp.r, tmp.g, tmp.b], n * 3);
  });
  const pg = new THREE.BufferGeometry();
  pg.setAttribute('position', new THREE.BufferAttribute(pos, 3)); pg.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const pathLine = new THREE.Line(pg, new THREE.LineBasicMaterial({ vertexColors: true }));
  group.add(pathLine);

  // robot (disk + LIDAR kulesi) ve şarj istasyonu
  const robot = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.09, 40), new THREE.MeshStandardMaterial({ color: '#f5f5f3', roughness: 0.4 }));
  body.position.y = 0.045; body.castShadow = true;
  const turret = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.035, 24), new THREE.MeshStandardMaterial({ color: '#ff4f00' }));
  turret.position.set(0.06, 0.105, 0);
  const bumper = new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.012, 8, 40, Math.PI), new THREE.MeshStandardMaterial({ color: '#2a2d33' }));
  bumper.rotation.set(Math.PI / 2, 0, -Math.PI / 2); bumper.position.y = 0.05;
  robot.add(body, turret, bumper);
  const [rx, ry, rt] = P.length ? [...P[P.length - 1], F.pose[2]] : F.pose;
  robot.position.set(toX(rx), 0, toZ(ry)); robot.rotation.y = rt;
  group.add(robot);
  const dock = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.12, 0.26), new THREE.MeshStandardMaterial({ color: '#2a2d33', emissive: '#00b3c7', emissiveIntensity: 0.25 }));
  dock.position.set(toX(F.charger[0]), 0.06, toZ(F.charger[1])); dock.rotation.y = F.charger[2]; dock.castShadow = true;
  group.add(dock);

  // oda etiketleri
  const labels = [];
  let total = 0;
  for (const r of F.rooms) {
    const a = acc[r.id]; if (!a) continue;
    const m2 = a.n * res * res; total += m2;
    const gx = Math.round((r.pos[0] - F.ox) / res), gy = Math.round((r.pos[1] - F.oy) / res);
    const inside = gx >= 0 && gy >= 0 && gx < w && gy < h && room(gy * w + gx) === r.id;
    const [lx, ly] = inside ? r.pos : [F.ox + (a.sx / a.n + 0.5) * res, F.oy + (a.sy / a.n + 0.5) * res];
    const el = document.createElement('div'); el.className = 'lbl';
    el.append(roomName(r.name)); const sm = document.createElement('small'); sm.textContent = `${m2.toFixed(1)} m²`; el.append(sm);
    const o = new CSS2DObject(el); o.position.set(toX(lx), 0.25, toZ(ly)); group.add(o); labels.push(o);
  }
  return { F, group, wallGroup, pathLine, robot, labels, paint, P, toX, toZ, total, size: Math.max(w, h) * res,
    floorMesh: floor, walls, slab, cls, room, cx0, cy0, obstacles, obMeshes, inst };
}

// --- durum ---
const floors = window.FLOORS.map(buildFloor);
floors.forEach(f => scene.add(f.group));
let mode = 'live', heatOn = false, playing = false, prog = 1;
const active = () => mode === 'both' ? floors.filter(f => !f.F.live) : floors.filter(f => f.F.id === mode);
const routeFloor = () => active().find(f => f.P.length);

function setMode(m) {
  mode = m;
  ['live', 'ust', 'alt', 'both'].forEach(k => $('f-' + k).setAttribute('aria-pressed', k === m));
  floors.forEach(f => {
    const on = m === 'both' ? !f.F.live : f.F.id === m;
    f.group.visible = on;
    f.group.position.y = m === 'both' && f.F.id === 'ust' ? STACK_GAP : 0;
  });
  if (m === 'both' && edMode !== 'gez') setEdMode('gez');
  applyToggles(); updateHud(); view('iso'); refreshEditor();
}
function applyToggles() {
  const showPath = $('t-path').checked, showLbl = $('t-lbl').checked;
  floors.forEach(f => {
    const on = f.group.visible;
    f.pathLine.visible = showPath && !!f.P.length;
    f.labels.forEach(l => l.visible = on && showLbl);
    f.wallGroup.scale.y = +$('wall').value;
  });
}
function updateHud() {
  const list = active();
  const fmtH = s => `${Math.round(s / 3600)} sa`;
  $('title').textContent = mode === 'both' ? 'İki kat üst üste (eski kayıt)' : list[0].F.live ? 'Güncel harita' : list[0].F.name + ' (eski kayıt)';
  const rooms = list.reduce((a, f) => a + f.F.rooms.length, 0), area = list.reduce((a, f) => a + f.total, 0);
  const one = list[0].F.stats;
  $('nums').innerHTML = [
    [rooms, 'oda'], [`${Math.round(area)} m²`, 'ölçülen zemin'],
    mode === 'both' ? [list.reduce((a, f) => a + f.F.stats.count, 0), 'temizlik'] : [one.count, 'temizlik'],
  ].map(([v, l]) => `<div><b>${v}</b><span>${l}</span></div>`).join('');
  const rf = routeFloor();
  $('sub').textContent = list[0].F.live ? 'Robotun en yeni temizlik kaydındaki harita (Tuya v2 app_map)' : 'Grid.map, segMapFram, path_map, PathAndPos ve AreaSetting dosyalarından';
  $('note').textContent = list[0].F.live
    ? `Robotun şu an kullandığı harita (kayıt ${list[0].F.record}, ${new Date(list[0].F.pathTime * 1000).toLocaleDateString('tr-TR')}). Seçimler robotla aynı koordinatta gönderilir.`
    : mode === 'both'
    ? 'Katların hizası tahmini; her harita kendi şarj istasyonuna göre ölçülmüş.'
    : rf ? `Son rota: ${rf.P.length.toLocaleString('tr-TR')} nokta, ${new Date(rf.F.pathTime * 1000).toLocaleDateString('tr-TR')}. Son temizlik ${one.last.CleanArea} m², toplam çalışma ${fmtH(one.time)}.`
         : `Bu katın arşivinde rota kaydı yok. Son temizlik ${one.last.CleanArea} m², toplam çalışma ${fmtH(one.time)}.`;
  $('play').disabled = $('scrub').disabled = !rf;
}
function view(kind) {
  const list = active(), size = Math.max(...list.map(f => f.size)) * 0.62;
  const cy = mode === 'both' ? STACK_GAP / 2 : 0;
  // görüş alanına sığdır: dar ekranda yatay açı belirleyici olur
  const half = THREE.MathUtils.degToRad(camera.fov / 2);
  const dist = size / Math.tan(half) / Math.min(1, camera.aspect) * 0.9;
  controls.target.set(0, cy, 0);
  if (kind === 'top') camera.position.set(0, cy + dist, 0.01);
  else if (mode === 'both') camera.position.set(-dist * 0.55, cy + dist * 0.42, dist * 0.85);
  else camera.position.set(-dist * 0.38, cy + dist * 0.72, dist * 0.62);
  controls.update();
}
function setProgress(p) {
  prog = p; $('scrub').value = Math.round(p * 1000);
  floors.forEach(f => {
    if (!f.P.length) return;
    const n = Math.max(2, Math.round(p * (f.P.length - 1)) + 1);
    f.pathLine.geometry.setDrawRange(0, n);
    const a = f.P[n - 1], b = f.P[Math.max(0, n - 4)];
    f.robot.position.set(f.toX(a[0]), 0, f.toZ(a[1]));
    if (a[0] !== b[0] || a[1] !== b[1]) f.robot.rotation.y = Math.atan2(a[1] - b[1], a[0] - b[0]);
  });
}

// --- 3B düzenleyici: blok seçimi + yasak alan + engeller ---
const ZONE_H = 0.3, STORE = 'robomap3d:v2:', PX = 4; // PX: kaplama dokusunda hücre başına piksel
let edMode = 'gez';
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const edFloor = () => mode === 'both' ? null : floors.find(f => f.F.id === mode);
const SEL_MAT = new THREE.MeshStandardMaterial({ color: '#00b3c7', emissive: '#00b3c7', emissiveIntensity: 0.35, roughness: 0.5, transparent: true, opacity: 0.9 });
const enc = new TextEncoder();
// robot ad alanı 19 bayt: UTF-8 karakter bölünmeden kırp
const clipName = s => { let t = s.trim(); while (enc.encode(t).length > 19) t = t.slice(0, -1); return t; };

function loadEd(f) {
  try { return JSON.parse(localStorage.getItem(STORE + f.F.id)) || {}; } catch { return {}; }
}
function saveEd(f) {
  const e = f.ed;
  try { localStorage.setItem(STORE + f.F.id, JSON.stringify({ B: e.B, sel: [...e.sel], zones: e.zones, obs: e.obs, suction: $('suction').value, passes: $('passes').value })); } catch {}
}
const inZone = BL.inZone;
const cellXY = (f, i) => [f.F.ox + (i % f.F.w + 0.5) * f.F.res, f.F.oy + (((i / f.F.w) | 0) + 0.5) * f.F.res];

// Bloklar: B×B karenin içindeki, AYNI ODAYA ait zemin hücreleri. Kare iki odaya taşıyorsa iki ayrı blok olur;
// duvar, engel ve dış alan hiçbir bloğa girmez. Böylece blok şekli zemini birebir izler.
function buildBlocks(f, B) {
  const { w, h, res } = f.F;
  const e = f.ed;
  Object.assign(e, BL.buildBlocks(f, B));
  if (!e.ov) {
    e.ovCv = document.createElement('canvas'); e.ovCv.width = w * PX; e.ovCv.height = h * PX;
    e.ovBase = document.createElement('canvas'); e.ovBase.width = w * PX; e.ovBase.height = h * PX;
    e.ovTex = new THREE.CanvasTexture(e.ovCv); e.ovTex.colorSpace = THREE.SRGBColorSpace;
    e.ov = new THREE.Mesh(new THREE.PlaneGeometry(w * res, h * res), new THREE.MeshBasicMaterial({ map: e.ovTex, transparent: true, depthWrite: false }));
    e.ov.rotation.x = -Math.PI / 2; e.ov.position.y = 0.012; e.ov.renderOrder = 2;
    f.group.add(e.ov);
  }
}
// kaplama: blok sınırları (yalnız zemin üzerinde), yasak alandaki bloklar kırmızı; üzerine gelinen blok camgöbeği
function drawBase(f) {
  const e = f.ed, { w, h } = f.F, ctx = e.ovBase.getContext('2d');
  const img = ctx.createImageData(w * PX, h * PX), d = img.data;
  const put = (X, Y, c) => { const o = (Y * w * PX + X) * 4; d[o] = c[0]; d[o + 1] = c[1]; d[o + 2] = c[2]; d[o + 3] = c[3]; };
  const FILL = [255, 255, 255, 34], BAN = [229, 51, 42, 110], EDGE = [255, 255, 255, 200];
  const banned = e.blocks.map(b => inZone(e.zones, b.x, b.y));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const bi = e.blockOf[y * w + x]; if (bi < 0) continue;
    const fill = banned[bi] ? BAN : FILL, Y0 = (h - 1 - y) * PX, X0 = x * PX;
    const other = (X, Y) => X < 0 || Y < 0 || X >= w || Y >= h || e.blockOf[Y * w + X] !== bi;
    const L = other(x - 1, y), R = other(x + 1, y), T = other(x, y + 1), Bm = other(x, y - 1);
    for (let py = 0; py < PX; py++) for (let px = 0; px < PX; px++) {
      const edge = (L && px === 0) || (R && px === PX - 1) || (T && py === 0) || (Bm && py === PX - 1);
      put(X0 + px, Y0 + py, edge ? EDGE : fill);
    }
  }
  ctx.putImageData(img, 0, 0);
}
function drawOverlay(f) {
  const e = f.ed, { w, h } = f.F, ctx = e.ovCv.getContext('2d');
  ctx.clearRect(0, 0, e.ovCv.width, e.ovCv.height);
  const show = edMode === 'blok' && f === edFloor();
  e.ov.visible = show;
  if (show) {
    ctx.drawImage(e.ovBase, 0, 0);
    const b = e.blocks[e.hover];
    if (b) { ctx.fillStyle = 'rgba(0,179,199,.6)'; for (const i of b.cells) ctx.fillRect((i % w) * PX, (h - 1 - ((i / w) | 0)) * PX, PX, PX); }
  }
  e.ovTex.needsUpdate = true;
}
// seçili bloklar: hücrelerinin satır koşularından yükseltilmiş, zemini birebir izleyen 3B dolgu
function renderSel(f) {
  const e = f.ed, { w, h } = f.F, on = new Uint8Array(w * h);
  for (const key of e.sel) { const bi = e.byKey.get(key); if (bi !== undefined) for (const i of e.blocks[bi].cells) on[i] = 1; }
  const list = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w;) {
    if (!on[y * w + x]) { x++; continue; }
    let k = x + 1; while (k < w && on[y * w + k]) k++;
    list.push({ x, y, len: k - x }); x = k;
  }
  if (e.selMesh) { f.group.remove(e.selMesh); e.selMesh.dispose(); }
  e.selMesh = f.inst(list, SEL_MAT, 0.05, 0.004);
  f.group.add(e.selMesh);
  drawOverlay(f);
}
function renderZones(f) {
  const e = f.ed;
  e.zoneGroup.traverse(o => { if (o.isCSS2DObject) o.element.remove(); });
  e.zoneGroup.clear();
  const list = e.draft ? [...e.zones, e.draft] : e.zones;
  for (const z of list) {
    const sx = z.x2 - z.x1, sy = z.y2 - z.y1;
    const g = new THREE.BoxGeometry(sx, ZONE_H, sy);
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: '#e5332a', transparent: true, opacity: z === e.draft ? 0.2 : 0.32, depthWrite: false }));
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(g), new THREE.LineBasicMaterial({ color: '#ff5a4f' }));
    const c = new THREE.Group(); c.add(m, edges);
    c.position.set(f.toX((z.x1 + z.x2) / 2), ZONE_H / 2, f.toZ((z.y1 + z.y2) / 2));
    if (z.name) {
      const el = document.createElement('div'); el.className = 'zl'; el.textContent = z.name;
      const lb = new CSS2DObject(el); lb.position.y = ZONE_H / 2 + 0.12; c.add(lb);
    }
    e.zoneGroup.add(c);
  }
}
function applyObstacles(f) {
  const e = f.ed;
  for (const ob of f.obstacles) {
    const s = e.obs[ob.key] || {};
    ob.group.scale.y = s.h ?? ob.defH;
    ob.mat.emissiveIntensity = ob === e.obSel ? 0.55 : ob === e.obHover ? 0.25 : 0;
  }
}
function setupEditor(f) {
  const saved = loadEd(f);
  f.ed = { sel: new Set(saved.sel || []), zones: saved.zones || [], obs: saved.obs || {}, undo: [], zoneGroup: new THREE.Group(), hover: -1, obSel: null, obHover: null };
  f.group.add(f.ed.zoneGroup);
  buildBlocks(f, saved.B || 0.5);
  for (const k of [...f.ed.sel]) if (!f.ed.byKey.has(k)) f.ed.sel.delete(k);
  drawBase(f); renderSel(f); renderZones(f); applyObstacles(f);
  return saved;
}
const savedSettings = floors.map(setupEditor).find(s => s.suction) || {};
if (savedSettings.suction) $('suction').value = savedSettings.suction;
if (savedSettings.passes) $('passes').value = savedSettings.passes;

function snapshot(f) { f.ed.undo.push(JSON.stringify({ sel: [...f.ed.sel], zones: f.ed.zones, obs: f.ed.obs })); if (f.ed.undo.length > 60) f.ed.undo.shift(); }
function changed(f) { drawBase(f); renderSel(f); renderZones(f); applyObstacles(f); saveEd(f); refreshEditor(); }

// seçimi robot bölgelerine çevir: blok ızgarasında dikdörtgenlere birleştir, sonra her dikdörtgeni
// içindeki seçili zemin hücrelerinin sınırına daralt (bölge duvarın dışına taşmasın)
function selRects(f) { return BL.selRects(f, f.ed); }
function commandJson(f) {
  return BL.floorDoc(f.F, { zones: f.ed.zones, B: f.ed.B, obs: f.ed.obs, suction: $('suction').value, passes: $('passes').value, obstacles: f.obstacles, rects: selRects(f) });
}

const HINTS = {
  gez: 'Sol tuşla döndür, tekerlekle yakınlaş. Düzenlemek için bir mod seç.',
  blok: 'Bloklar odanın zeminine göre kesilir. Tıkla ya da basılı tutup sürükle; seçili bloktan başlarsan siler. Sağ tuşla döndür.',
  yasak: 'Zemine basılı tutup sürükleyerek yasak alan çiz; adını listeden değiştir. Sağ tuşla döndür.',
  engel: 'Oda içindeki bir engele tıkla: boyutu görünür, adını ve yüksekliğini ayrı ayrı ayarla. Sağ tuşla döndür.',
};
function setEdMode(m) {
  edMode = m;
  ['gez', 'blok', 'yasak', 'engel'].forEach(k => $('m-' + k).setAttribute('aria-pressed', k === m));
  const editing = m !== 'gez';
  controls.mouseButtons = editing ? { LEFT: null, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE } : { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
  controls.touches = editing ? { ONE: null, TWO: THREE.TOUCH.DOLLY_ROTATE } : { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
  stage.classList.toggle('edit', editing);
  renderer.domElement.style.touchAction = editing ? 'none' : '';
  if (editing) autoSpin = false;
  floors.forEach(g => { if (g.ed) { if (m !== 'engel') { g.ed.obSel = g.ed.obHover = null; applyObstacles(g); } drawOverlay(g); } });
  refreshEditor();
}
function refreshEditor() {
  const f = edFloor();
  floors.forEach(g => { if (g.ed) drawOverlay(g); });
  ['m-blok', 'm-yasak', 'm-engel', 'undo', 'clear', 'copy', 'save', 'roomAdd', 'bsize', 'roomSel'].forEach(id => $(id).disabled = !f);
  const live = f && f.F.live;
  ['r-read', 'r-ban', 'r-clean'].forEach(id => { $(id).disabled = !live || busy; $(id).title = live ? '' : 'Robota yalnız Güncel harita üzerinden gönderilir'; });
  $('obPanel').hidden = !f || edMode !== 'engel';
  if (!f) { $('hint').textContent = 'Düzenlemek için tek bir kat seç.'; $('sum').textContent = ''; $('zlist').innerHTML = ''; return; }
  $('hint').textContent = HINTS[edMode];
  const e = f.ed, rects = selRects(f);
  let cells = 0; for (const k of e.sel) { const bi = e.byKey.get(k); if (bi !== undefined) cells += e.blocks[bi].cells.length; }
  const area = cells * f.F.res * f.F.res;
  $('sum').innerHTML = `<b>${e.sel.size}</b> blok · <b>${area.toFixed(1)} m²</b> zemin · ${rects.length} bölge${rects.length > BL.MAX_RECTS ? ' <span style="color:var(--warn)">(en çok ' + BL.MAX_RECTS + ' olabilir)</span>' : ''} · <b>${e.zones.length}</b> yasak · ${f.obstacles.length} engel`;
  $('bsize').value = String(e.B);
  $('undo').disabled = !e.undo.length;
  const opts = f.F.rooms.filter(r => e.blocks.some(b => b.room === r.id));
  if (e.blocks.some(b => b.room === 0)) opts.push({ id: 0, name: 'Odasız alan (gri)' });
  const curRoom = $('roomSel').value;
  $('roomSel').replaceChildren(...opts.map(r => { const o = document.createElement('option'); o.value = r.id; o.textContent = roomName(r.name); return o; }));
  if ([...$('roomSel').options].some(o => o.value === curRoom)) $('roomSel').value = curRoom;
  $('zlist').replaceChildren(...e.zones.map((z, i) => {
    const li = document.createElement('li'), inp = document.createElement('input'), s = document.createElement('span'), b = document.createElement('button');
    inp.type = 'text'; inp.value = z.name || `Yasak ${i + 1}`; inp.maxLength = 24; inp.setAttribute('aria-label', `Yasak alan ${i + 1} adı`);
    inp.addEventListener('change', () => { snapshot(f); z.name = clipName(inp.value) || `Yasak ${i + 1}`; changed(f); });
    s.textContent = `${(z.x2 - z.x1).toFixed(1)}×${(z.y2 - z.y1).toFixed(1)} m`;
    b.textContent = 'Sil'; b.setAttribute('aria-label', `${z.name || 'Yasak alan ' + (i + 1)} sil`);
    b.addEventListener('click', () => { snapshot(f); e.zones.splice(i, 1); changed(f); });
    li.append(inp, s, b); return li;
  }));
  // engel paneli
  const ob = e.obSel, st = ob ? (e.obs[ob.key] || {}) : {};
  ['obName', 'obH', 'obReset'].forEach(id => $(id).disabled = !ob);
  if (ob) {
    const hgt = st.h ?? ob.defH;
    $('obInfo').textContent = `${ob.kind === 'engel' ? 'Engel' : 'Girilmeyen alan'} ${ob.n} · ${ob.sx.toFixed(2)} × ${ob.sy.toFixed(2)} m · ${ob.area.toFixed(2)} m²`;
    if (document.activeElement !== $('obName')) $('obName').value = st.name || '';
    $('obName').placeholder = `${ob.kind === 'engel' ? 'Engel' : 'Alan'} ${ob.n} (ör. masa)`;
    $('obH').value = hgt; $('obHv').textContent = `${hgt.toFixed(2)} m`;
  } else {
    $('obInfo').textContent = f.obstacles.length ? `${f.obstacles.length} engel bulundu. Birine tıkla.` : 'Bu haritada oda içi engel bulunamadı.';
    $('obName').value = ''; $('obHv').textContent = '–';
  }
}

// işaretçi -> 3B isabet
function setRay(ev) {
  const r = renderer.domElement.getBoundingClientRect();
  ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, camera);
}
function pick(ev, f) {
  setRay(ev);
  if (edMode === 'engel') {
    const hit = ray.intersectObjects(f.obMeshes, false)[0];
    return { ob: hit ? hit.object.userData.ob : null };
  }
  groundPlane.constant = -f.group.position.y;
  const p = ray.ray.intersectPlane(groundPlane, new THREE.Vector3());
  if (!p) return null;
  const x = p.x + f.cx0, y = -p.z + f.cy0;
  if (edMode === 'blok') {
    const cx = Math.floor((x - f.F.ox) / f.F.res), cy = Math.floor((y - f.F.oy) / f.F.res);
    const inside = cx >= 0 && cy >= 0 && cx < f.F.w && cy < f.F.h;
    return { block: inside ? f.ed.blockOf[cy * f.F.w + cx] : -1 };
  }
  return { x, y };
}
let drag = null;
function applyBlock(f, i) {
  const e = f.ed, b = e.blocks[i]; if (!b) return;
  if (drag.val && inZone(e.zones, b.x, b.y)) return;
  if (drag.val) e.sel.add(b.key); else e.sel.delete(b.key);
}
let selDirty = false;
renderer.domElement.addEventListener('pointerdown', ev => {
  const f = edFloor();
  if (edMode === 'gez' || !f || ev.button !== 0) return;
  const p = pick(ev, f); if (!p) return;
  ev.preventDefault();
  if (edMode === 'engel') {
    f.ed.obSel = p.ob; applyObstacles(f); refreshEditor();
    if (p.ob && matchMedia('(min-width: 761px)').matches) $('obName').focus({ preventScroll: true });
    return;
  }
  renderer.domElement.setPointerCapture(ev.pointerId);
  snapshot(f);
  if (edMode === 'blok') {
    // boşluktan başlayan sürükleme de seçim yapar; seçili bloktan başlayan siler
    const b = f.ed.blocks[p.block];
    drag = { val: !(b && f.ed.sel.has(b.key)), last: { clientX: ev.clientX, clientY: ev.clientY } };
    applyBlock(f, p.block); renderSel(f);
  } else {
    drag = { x0: p.x, y0: p.y }; f.ed.draft = { x1: p.x, y1: p.y, x2: p.x, y2: p.y }; renderZones(f);
  }
});
renderer.domElement.addEventListener('pointermove', ev => {
  const f = edFloor();
  if (edMode === 'gez' || !f) return;
  const p = pick(ev, f);
  if (edMode === 'engel') {
    const ob = p ? p.ob : null;
    if (ob !== f.ed.obHover) { f.ed.obHover = ob; applyObstacles(f); }
    renderer.domElement.style.cursor = ob ? 'pointer' : '';
    return;
  }
  if (edMode === 'blok') {
    const hv = p ? p.block : -1;
    if (drag) {
      // hızlı sürüklemede atlanan bloklar için ekran üzerinde ara noktalar örnekle
      const last = drag.last;
      const steps = Math.ceil(Math.hypot(ev.clientX - last.clientX, ev.clientY - last.clientY) / 4);
      for (let s = 1; s < steps; s++) {
        const q = pick({ clientX: last.clientX + (ev.clientX - last.clientX) * s / steps, clientY: last.clientY + (ev.clientY - last.clientY) * s / steps }, f);
        if (q) applyBlock(f, q.block);
      }
      if (p) applyBlock(f, p.block);
      drag.last = { clientX: ev.clientX, clientY: ev.clientY };
      selDirty = true;
    }
    if (hv !== f.ed.hover || selDirty) {
      f.ed.hover = hv;
      if (selDirty) { renderSel(f); selDirty = false; } else drawOverlay(f);
    }
  } else if (drag && p) {
    f.ed.draft = { x1: Math.min(drag.x0, p.x), y1: Math.min(drag.y0, p.y), x2: Math.max(drag.x0, p.x), y2: Math.max(drag.y0, p.y) };
    renderZones(f);
  }
});
function endDrag() {
  const f = edFloor(); if (!drag || !f) { drag = null; return; }
  const e = f.ed;
  if (edMode === 'yasak' && e.draft) {
    const z = e.draft; e.draft = null;
    if (z.x2 - z.x1 >= 0.2 && z.y2 - z.y1 >= 0.2) {
      let k = e.zones.length + 1; while (e.zones.some(o => o.name === `Yasak ${k}`)) k++;
      z.name = `Yasak ${k}`;
      e.zones.push(z);
      for (const key of [...e.sel]) { const b = e.blocks[e.byKey.get(key)]; if (b && inZone([z], b.x, b.y)) e.sel.delete(key); }
    } else e.undo.pop();
  }
  drag = null; changed(f);
}
renderer.domElement.addEventListener('pointerup', endDrag);
renderer.domElement.addEventListener('pointercancel', endDrag);
renderer.domElement.addEventListener('pointerleave', () => {
  const f = edFloor(); if (!f || drag) return;
  if (f.ed.hover !== -1) { f.ed.hover = -1; drawOverlay(f); }
  if (f.ed.obHover) { f.ed.obHover = null; applyObstacles(f); }
});

['gez', 'blok', 'yasak', 'engel'].forEach(k => $('m-' + k).addEventListener('click', () => setEdMode(k)));
$('bsize').addEventListener('change', () => {
  const f = edFloor(); if (!f) return;
  f.ed.sel.clear(); f.ed.undo = f.ed.undo.map(s => JSON.stringify({ ...JSON.parse(s), sel: [] }));
  buildBlocks(f, +$('bsize').value); changed(f);
  $('msg').textContent = 'Blok boyu değişti; blok seçimi sıfırlandı, yasak alanlar ve engeller korundu.';
});
['suction', 'passes'].forEach(id => $(id).addEventListener('change', () => { const f = edFloor(); if (f) saveEd(f); }));
$('roomAdd').addEventListener('click', () => {
  const f = edFloor(); if (!f) return; snapshot(f);
  const id = +$('roomSel').value;
  f.ed.blocks.forEach(b => { if (b.room === id && !inZone(f.ed.zones, b.x, b.y)) f.ed.sel.add(b.key); });
  changed(f);
});
// engel adı ve yüksekliği (yükseklik sürüklenirken canlı, bırakınca kaydedilir)
const obState = f => (f.ed.obs[f.ed.obSel.key] ||= {});
$('obName').addEventListener('change', () => { const f = edFloor(); if (!f?.ed.obSel) return; snapshot(f); obState(f).name = $('obName').value.trim().slice(0, 24); changed(f); });
$('obH').addEventListener('pointerdown', () => { const f = edFloor(); if (f?.ed.obSel) snapshot(f); });
$('obH').addEventListener('input', () => { const f = edFloor(); if (!f?.ed.obSel) return; obState(f).h = +$('obH').value; $('obHv').textContent = `${(+$('obH').value).toFixed(2)} m`; applyObstacles(f); });
$('obH').addEventListener('change', () => { const f = edFloor(); if (f?.ed.obSel) { saveEd(f); refreshEditor(); } });
$('obReset').addEventListener('click', () => { const f = edFloor(); if (!f?.ed.obSel) return; snapshot(f); delete obState(f).h; changed(f); });
function undo() {
  const f = edFloor(); if (!f || !f.ed.undo.length) return;
  const s = JSON.parse(f.ed.undo.pop());
  f.ed.sel = new Set(s.sel.filter(k => f.ed.byKey.has(k))); f.ed.zones = s.zones; f.ed.obs = s.obs || {}; changed(f);
}
$('undo').addEventListener('click', undo);
addEventListener('keydown', ev => { if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z' && !/INPUT|SELECT|TEXTAREA/.test(ev.target.tagName)) { ev.preventDefault(); undo(); } });
$('clear').addEventListener('click', () => { const f = edFloor(); if (!f) return; snapshot(f); f.ed.sel.clear(); changed(f); });
$('copy').addEventListener('click', async () => {
  const f = edFloor(); if (!f) return;
  const text = JSON.stringify(commandJson(f), null, 2);
  const out = $('out'); out.value = text; out.hidden = false;
  try { await navigator.clipboard.writeText(text); $('msg').textContent = 'Komut JSON panoya kopyalandı.'; }
  catch { out.select(); $('msg').textContent = 'Pano erişimi yok; JSON aşağıda seçili, elle kopyalayabilirsin.'; }
});
async function saveAll() {
  const all = { floors: floors.map(commandJson) };
  await api('/api/mapedit/zones', all);
}
$('save').addEventListener('click', async () => {
  try { await saveAll(); $('msg').textContent = `Kaydedildi: viewer3d/zones.json (${new Date().toLocaleTimeString('tr-TR')}).`; }
  catch (e) { $('msg').textContent = `Dosyaya yazılamadı (${e.message}); seçim yine de bu uygulamada saklı.`; }
});

// --- robota gönderme (yalnız Güncel harita: koordinatlar robotun şimdiki haritasıyla aynı) ---
const MAX_AREAS = BL.MAX_RECTS, mmZones = f => f.ed.zones.map(z => ({ x1: Math.round(z.x1 * 1000), y1: Math.round(z.y1 * 1000), x2: Math.round(z.x2 * 1000), y2: Math.round(z.y2 * 1000), name: z.name || '' }));
let busy = false, cleanArmed = 0, cleanTimer = 0;
const CLEAN_LABEL = 'Bölgeyi temizlet';
function disarmClean() { cleanArmed = 0; clearTimeout(cleanTimer); $('r-clean').textContent = CLEAN_LABEL; }
async function robot(label, fn) {
  if (busy) return null;
  busy = true; refreshEditor();
  $('msg').textContent = `${label}… (bulut üzerinden, birkaç saniye sürer)`;
  try {
    const j = await fn();
    if (j && j.ok === false) throw new Error(j.warning || j.error || 'robot onaylamadı');
    return j;
  } catch (e) {
    $('msg').textContent = `${label} başarısız: ${e.message}`;
    toast(`${label} başarısız: ${e.message}`, true);
    return null;
  } finally { busy = false; refreshEditor(); }
}
$('r-read').addEventListener('click', async () => {
  const f = edFloor(); const j = await robot('Robottaki yasak alanlar okunuyor', () => api('/api/mapedit/robot/query', {}, { timeout: 120000 })); if (!j) return;
  snapshot(f);
  f.ed.zones = j.areas.map(a => {
    const xs = a.points.map(p => p[0]), ys = a.points.map(p => p[1]);
    return { x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys), name: a.name || '' };
  });
  changed(f);
  $('msg').textContent = `Robotta ${j.areas.length} yasak alan var; maket robottakiyle eşitlendi.`;
});
$('r-ban').addEventListener('click', async () => {
  const f = edFloor();
  if (f.ed.zones.length > MAX_AREAS) { $('msg').textContent = `En fazla ${MAX_AREAS} yasak alan gönderilebilir.`; return; }
  if (!f.ed.zones.length && !confirm('Maketteki yasak alan listesi boş: robottaki TÜM yasak alanlar silinecek. Devam edilsin mi?')) return;
  const j = await robot('Yasak alanlar gönderiliyor', async () => {
    try { await saveAll(); } catch (_) { /* gönderim gövdeden yapılır; dosya yazımı ikincil */ }
    return api('/api/mapedit/robot/forbidden', f.ed.zones.length ? { forbidden: mmZones(f) } : { forbidden: [], clear: true }, { timeout: 120000 });
  }); if (!j) return;
  $('msg').textContent = `Gönderildi; robot ${j.areas.length} yasak alanı kaydettiğini bildirdi.`;
});
$('r-clean').addEventListener('click', async () => {
  const f = edFloor(), raw = selRects(f), n = raw.length;
  if (!n) { $('msg').textContent = 'Önce temizlenecek blokları seç.'; return; }
  if (n > MAX_AREAS) { $('msg').textContent = `Seçim ${n} dikdörtgene bölünüyor; en fazla ${MAX_AREAS}. Daha büyük blok boyu seç ya da seçimi daha düzenli yap.`; return; }
  // sunucunun alt sınırı 300 mm: 25 cm bloklardan çıkan küçük dikdörtgenleri genişlet ya da açık hata ver
  if (!f.F.extent_mm) {   // sunucunun kırpma kapsamı: istemci aynı kapsamda genişletsin
    try { f.F.extent_mm = (await api('/api/clean/rooms')).extent_mm; } catch (e) { $('msg').textContent = 'Harita kapsamı alınamadı: ' + e.message; return; }
  }
  const fit = BL.expandMin(raw, f);
  if (fit.error) { $('msg').textContent = fit.error + '. Daha büyük blok boyu seç.'; toast(fit.error, true); return; }
  if (Date.now() - cleanArmed > 6000) {
    cleanArmed = Date.now(); $('r-clean').textContent = 'Robot hareket edecek: onayla';
    clearTimeout(cleanTimer); cleanTimer = setTimeout(disarmClean, 6000);
    return;
  }
  disarmClean();
  const body = { zones: fit.rects.map(r => [r.x1, r.y1, r.x2, r.y2]), suction: $('suction').value, passes: +$('passes').value };
  const j = await robot('Bölge temizliği gönderiliyor', async () => {
    try { await saveAll(); } catch (_) { /* ikincil */ }
    return api('/api/clean/zones', body, { timeout: 120000 });
  }); if (!j) return;
  $('msg').textContent = `Gönderildi (${j.zones} bölge${fit.expanded ? `, ${fit.expanded} küçük bölge 30 cm'ye genişletildi` : ''}, ${j.started_with}). Robot durumu: ${j.status ?? '—'}, mod: ${j.mode ?? '—'}.` + (j.warning ? ` Uyarı: ${j.warning}` : '');
  toast('Bölge temizliği gönderildi ✓');
});
if (matchMedia('(max-width: 760px)').matches) $('ed').open = false;

// --- olaylar ---
['live', 'ust', 'alt', 'both'].forEach(k => $('f-' + k).addEventListener('click', () => setMode(k)));
$('v-iso').addEventListener('click', () => view('iso'));
$('v-top').addEventListener('click', () => view('top'));
['t-path', 't-lbl', 'wall'].forEach(id => $(id).addEventListener('input', applyToggles));
$('t-heat').addEventListener('input', e => {
  heatOn = e.target.checked; floors.forEach(f => f.paint(heatOn));
  if (heatOn && mode === 'live') $('msg').textContent = 'Güncel haritada kapsama verisi yok; ısı haritası yalnız Üst/Alt katta görünür.';
});
renderer.domElement.addEventListener('contextmenu', e => e.preventDefault());
$('scrub').addEventListener('input', e => { playing = false; $('play').textContent = '▶'; setProgress(e.target.value / 1000); });
$('play').addEventListener('click', () => {
  playing = !playing; $('play').textContent = playing ? '❚❚' : '▶';
  $('play').setAttribute('aria-label', playing ? 'Duraklat' : 'Rotayı oynat');
  if (playing && prog >= 1) setProgress(0);
});
controls.addEventListener('start', () => { autoSpin = false; });

function resize() {
  const w = stage.clientWidth, h = stage.clientHeight;
  renderer.setSize(w, h); labelR.setSize(w, h);
  camera.aspect = w / h; camera.updateProjectionMatrix();
}
const ro = new ResizeObserver(resize); ro.observe(stage);

let autoSpin = !matchMedia('(prefers-reduced-motion: reduce)').matches;
const clock = new THREE.Clock();
let paused = document.hidden;   // sekme gizli ya da pencere kapalıyken çizim ve yoklama durur
renderer.setAnimationLoop(() => {
  const dt = clock.getDelta();
  if (paused) return;
  if (playing) { const rf = routeFloor(); const dur = rf ? Math.min(90, Math.max(20, rf.P.length / 80)) : 30; setProgress(Math.min(1, prog + dt / dur)); if (prog >= 1) { playing = false; $('play').textContent = '▶'; } }
  if (autoSpin) { const a = dt * 0.06, t = controls.target, p = camera.position, x = p.x - t.x, z = p.z - t.z; p.x = t.x + x * Math.cos(a) - z * Math.sin(a); p.z = t.z + x * Math.sin(a) + z * Math.cos(a); }
  floors.forEach(f => { f.robot.children[1].rotation.y += dt * 8; });
  controls.update();
  renderer.render(scene, camera); labelR.render(scene, camera);
});
$('load').remove();
resize(); setEdMode('gez'); setMode('live'); setProgress(1);

// yeni harita takibi: sunucu buluttaki yeni temizlik kaydını görünce floors.js'i yeniden kurar;
// sürüm değişince sayfa (sürükleme ya da robot işi yokken) kendini yeniler. Seçimler tarayıcıda saklı kalır.
let liveVer = null;
function showNewMap() {
  if (document.getElementById('newMap')) return;
  const b = document.createElement('div'); b.id = 'newMap';
  b.style.cssText = 'position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:50;padding:8px 14px;border-radius:12px;background:#2563eb;color:#fff;font:600 13px -apple-system,sans-serif;display:flex;gap:10px;align-items:center;box-shadow:0 4px 18px rgba(0,0,0,.4)';
  b.innerHTML = 'Yeni harita hazır <button style="font:inherit;padding:3px 10px;border-radius:8px;border:0;cursor:pointer">Yenile</button>';
  b.querySelector('button').onclick = () => location.reload();
  document.body.appendChild(b);
}
const hhmm = t => t ? new Date(t).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' }) : '–';
async function pollLive(trigger = false) {
  try {
    const j = await api('/api/mapedit/live', trigger ? {} : undefined);
    if (liveVer === null) liveVer = j.version;
    $('liveChk').disabled = j.checking;
    $('liveTxt').textContent = j.checking ? 'Robotun bulutunda yeni harita aranıyor…'
      : j.error ? `Son kontrol ${hhmm(j.checkedAt)}: ${j.error}`
      : `Yeni harita her ${j.everyMin} dakikada bir aranır · son kontrol ${hhmm(j.checkedAt)}`;
    if (j.version !== liveVer) {
      const typing = /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName || '');
      const f = edFloor?.();
      if (drag || busy || typing || (f && f.ed.undo.length)) { showNewMap(); return; }
      $('liveTxt').textContent = 'Yeni harita geldi; 3B model yeniden yükleniyor…';
      setTimeout(() => location.reload(), 600);
    }
  } catch (e) { $('liveTxt').textContent = 'Yeni harita takibi için sunucuya ulaşılamıyor.'; $('liveChk').disabled = false; }
}
$('liveChk').addEventListener('click', async () => {
  await pollLive(true);
  const t = setInterval(async () => { await pollLive(); if (!$('liveChk').disabled) clearInterval(t); }, 3000);
});
pollLive(true);   // pencere açıldı: sunucu yeni haritayı hemen arasın (periyodik kontrol yalnız pencere açıkken çalışır)
setInterval(() => { if (!paused) pollLive(); }, 60000);
const setPaused = p => { paused = p; if (!p) { clock.getDelta(); pollLive(); } };
document.addEventListener('visibilitychange', () => setPaused(document.hidden));
addEventListener('robobar-hide', () => setPaused(true));
addEventListener('robobar-show', () => setPaused(document.hidden));
}
