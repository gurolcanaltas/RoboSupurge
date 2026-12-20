// RoboBar Harita düzenleyici: tasarlanmış 3B oda (room.js) üzerinde kare seçimi, yasak alan ve engeller.
// Koordinatlar robotun güncel harita çerçevesidir (metre); seçimler eski LIDAR düzenleyiciyle aynı yerde saklanır.
import { api, toast } from './common.js';
import * as BL from './blocks.js';
import { roomLabel } from './area.js';
import { createRoom } from './room.js';

const $ = (id) => document.getElementById(id);
const STORE = 'robomap3d:v2:live';
const MODES = { gez: 'none', blok: 'blocks', yasak: 'zones', engel: 'obstacles' };
const HINTS = {
  gez: 'Sürükleyerek döndürün, kaydırarak yakınlaşın. Düzenlemek için yukarıdan bir mod seçin.',
  blok: 'Karelere tıklayın ya da basılı tutup sürükleyin; seçili kareden başlarsanız siler. Yasak alandaki kareler seçilemez.',
  yasak: 'Zeminde basılı tutup sürükleyerek yasak alan çizin. Adını listeden değiştirebilirsiniz.',
  engel: 'Odadaki bir engele tıklayın; adını ve yüksekliğini ayarlayın. Bu bilgiler yalnız haritada saklanır.',
};
const enc = new TextEncoder();
const clipName = (s) => { let t = s.trim(); while (enc.encode(t).length > 19) t = t.slice(0, -1); return t; };   // robot ad alanı 19 bayt
const fmt = (v, d = 1) => Number(v).toFixed(d).replace('.', ',');

function load() { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; } }
const saved = load();
const st = {
  mode: 'gez', keys: saved.sel || [], zones: saved.zones || [], obs: saved.obs || {}, obSel: null,
  all: [], kept: [], blk: { ready: false, count: 0, area: 0, rects: [], rooms: [], B: saved.B || 0.5 },
  undo: [], busy: false, F: null, restoring: false, confirm: false,
};
if (saved.suction) $('suction').value = saved.suction;
if (saved.passes) $('passes').value = saved.passes;

function persist() {
  try { localStorage.setItem(STORE, JSON.stringify({ B: st.blk.B, sel: st.keys, zones: st.zones, obs: st.obs, suction: $('suction').value, passes: $('passes').value })); } catch { /* kota */ }
}
const msg = (t) => { $('msg').textContent = t; };
const snapshot = (keys = st.keys) => { st.undo.push(JSON.stringify({ keys, zones: st.zones, obs: st.obs })); if (st.undo.length > 60) st.undo.shift(); };
const quietly = (fn) => { st.restoring = true; try { fn(); } finally { st.restoring = false; } };

// ---- 3B oda ----
const room = createRoom($('stage'), {
  autoRotate: false,
  room: new URLSearchParams(location.search).get('room') || localStorage.getItem('robobar.room') || null,
  onReady: () => $('load')?.remove(),
  onFloor: (F) => { st.F = F; render(); },
  onFloorError: (e) => { msg(`Güncel harita alınamadı: ${e}`); },
  onBlocks: (b) => {
    const same = b.keys.length === st.keys.length && b.keys.every((k, i) => k === st.keys[i]);
    if (!same && !st.restoring && b.ready && st.blk.ready) snapshot();   // ilk yüklemede (eski kayıt süzülürken) geri alma kaydı yok
    st.blk = b; if (b.ready) st.keys = b.keys;
    if (!same) { st.confirm = false; persist(); }
    render();
  },
  onObstacles: ({ all, kept }) => { st.all = all; st.kept = kept; if (st.obSel && !kept.some((o) => o.key === st.obSel)) st.obSel = null; render(); },
  onObstaclePick: (key) => { st.obSel = key; room.setObstacleState({ obs: st.obs, sel: key }); render(); if (key) $('obName').focus({ preventScroll: true }); },
  onZoneDrawn: (z) => {
    snapshot();
    let k = st.zones.length + 1; while (st.zones.some((o) => o.name === `Yasak ${k}`)) k++;
    st.zones = [...st.zones, { ...z, name: `Yasak ${k}` }];
    quietly(() => room.setZones(st.zones));
    persist(); render();
    msg(`${st.zones.at(-1).name} eklendi. Robotun uyması için “Robota gönder”e basın.`);
  },
});
room.setBlockSize(st.blk.B);
room.setZones(st.zones);
room.setBlockSelection(st.keys);
room.setObstacleState({ obs: st.obs, sel: null });
window.__room = room; window.__editor = st;

// ---- mod ----
function setMode(m) {
  if (!MODES[m]) return;
  st.mode = m; st.confirm = false;
  if (m !== 'engel' && st.obSel) { st.obSel = null; room.setObstacleState({ obs: st.obs, sel: null }); }
  room.setSelectMode(MODES[m]);
  document.querySelectorAll('.modes [role=tab]').forEach((b) => { const on = b.dataset.mode === m; b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; });
  document.querySelectorAll('.pane').forEach((p) => { p.hidden = p.dataset.pane !== m; });
  setCam(MODES[m] === 'none' ? 'iso' : 'top', true);
  render();
}
document.querySelectorAll('.modes [role=tab]').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
$('m-gez').parentElement.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
  const order = Object.keys(MODES), i = order.indexOf(st.mode), n = order[(i + (e.key === 'ArrowRight' ? 1 : order.length - 1)) % order.length];
  setMode(n); $('m-' + n).focus(); e.preventDefault();
});

// ---- görünüm ----
function setCam(k, markOnly) {
  $('v-iso').setAttribute('aria-checked', k === 'iso'); $('v-top').setAttribute('aria-checked', k === 'top');
  if (!markOnly) room.setView(k);
}
$('v-iso').addEventListener('click', () => { if (st.mode !== 'gez') setMode('gez'); setCam('iso'); });
$('v-top').addEventListener('click', () => setCam('top'));
$('t-path').addEventListener('change', (e) => room.setRouteVisible(e.target.checked));
$('t-lbl').addEventListener('change', (e) => room.setLabelsVisible(e.target.checked));

// ---- çizim ----
const roomsSel = () => st.blk.rooms || [];
function blockFit() {
  const b = st.blk;
  if (!b.ready) return { error: 'Harita yükleniyor…', rects: [] };
  if (!b.count) return { rects: [], expanded: 0 };
  if (b.rects.length > BL.MAX_RECTS) return { error: `Seçim ${b.rects.length} bölgeye bölünüyor; robot en çok ${BL.MAX_RECTS} kabul eder. Daha büyük kare seçin ya da seçimi düzenleyin.`, rects: b.rects };
  if (!b.floor.F.extent_mm && st.F?.extent_mm) b.floor.F.extent_mm = st.F.extent_mm;
  return BL.expandMin(b.rects, b.floor);
}
function render() {
  const b = st.blk, fit = blockFit(), named = Object.values(st.obs).filter((o) => o.name).length;
  $('hint').textContent = HINTS[st.mode];
  // bilgi kartı
  $('nums').innerHTML = [
    [b.ready ? `${fmt(b.area)} m²` : '–', 'seçili zemin'],
    [st.zones.length, 'yasak alan'],
    [st.F?.stats?.count != null ? Number(st.F.stats.count).toLocaleString('tr-TR') : '–', 'temizlik'],
  ].map(([v, l]) => `<div><dd>${v}</dd><dt>${l}</dt></div>`).join('');
  if (st.F) $('sub').textContent = `Robotun güncel haritası (kayıt ${st.F.record}${st.F.pathTime ? `, ${new Date(st.F.pathTime * 1000).toLocaleDateString('tr-TR')}` : ''}) üzerinde tasarlanmış oda. Seçimler robotla aynı koordinatta gönderilir.`;
  // gez özeti
  $('sumGez').innerHTML = [
    ['Seçili kareler', b.ready ? `<b>${b.count}</b> · ${fmt(b.area)} m²` : '–'],
    ['Yasak alanlar', `<b>${st.zones.length}</b>`],
    ['Adlandırılmış engeller', `<b>${named}</b> / ${st.kept.length}`],
  ].map(([l, v]) => `<div><span>${l}</span><span>${v}</span></div>`).join('');
  // bölge
  document.querySelectorAll('#bsize button').forEach((x) => x.setAttribute('aria-checked', String(+x.dataset.v === b.B)));
  const rs = $('roomSel'), cur = rs.value, html = roomsSel().map((r) => `<option value="${r.id}">${roomLabel(r.id)}</option>`).join('');
  if (rs.dataset.h !== html) { rs.dataset.h = html; rs.innerHTML = html; if ([...rs.options].some((o) => o.value === cur)) rs.value = cur; }
  $('roomAdd').disabled = !b.ready || !roomsSel().length;
  $('sumBlk').innerHTML = !b.ready ? 'Harita yükleniyor…'
    : b.count ? `<b>${b.count}</b> kare · <b>${fmt(b.area)} m²</b> · ${b.rects.length} bölge${fit.error ? `<span class="warn">${fit.error}</span>` : fit.expanded ? `<span class="warn">${fit.expanded} küçük bölge 30 cm'ye genişletilecek</span>` : ''}`
    : 'Henüz kare seçilmedi.';
  $('r-clean').disabled = st.busy || !b.count || !!fit.error;
  $('r-clean').hidden = st.confirm;
  $('cleanConfirm').hidden = !st.confirm;
  if (st.confirm) $('cfD').textContent = `${b.count} kare, ${fmt(b.area)} m², ${fit.rects.length} bölge · ${$('suction').selectedOptions[0].text} emiş · ${$('passes').value} geçiş.`;
  // yasak alanlar
  $('zEmpty').hidden = st.zones.length > 0;
  $('zlist').replaceChildren(...st.zones.map((z, i) => {
    const li = document.createElement('li'), inp = document.createElement('input'), s = document.createElement('span'), del = document.createElement('button');
    inp.type = 'text'; inp.value = z.name || `Yasak ${i + 1}`; inp.maxLength = 24; inp.setAttribute('aria-label', `Yasak alan ${i + 1} adı`);
    inp.addEventListener('change', () => { snapshot(); st.zones = st.zones.map((q, j) => (j === i ? { ...q, name: clipName(inp.value) || `Yasak ${i + 1}` } : q)); quietly(() => room.setZones(st.zones)); persist(); render(); });
    s.textContent = `${fmt(z.x2 - z.x1)} × ${fmt(z.y2 - z.y1)} m`;
    del.className = 'icon'; del.innerHTML = '<svg><use href="#i-x"/></svg>'; del.setAttribute('aria-label', `${z.name || 'Yasak alan ' + (i + 1)} sil`); del.title = 'Sil';
    del.addEventListener('click', () => { snapshot(); st.zones = st.zones.filter((_, j) => j !== i); quietly(() => room.setZones(st.zones)); persist(); render(); msg('Yasak alan silindi. Robottan da kalkması için “Robota gönder”e basın.'); });
    li.append(inp, s, del); return li;
  }));
  ['r-read', 'r-ban'].forEach((id) => { $(id).disabled = st.busy; });
  // engel
  const ob = st.kept.find((o) => o.key === st.obSel), os = ob ? (st.obs[ob.key] || {}) : {};
  ['obName', 'obH', 'obReset'].forEach((id) => { $(id).disabled = !ob; });
  if (ob) {
    const h = os.h ?? ob.defH;
    $('obInfo').innerHTML = `<b>${ob.kind === 'engel' ? 'Engel' : 'Girilmeyen alan'} ${ob.n}</b> · ${fmt(ob.sx, 2)} × ${fmt(ob.sy, 2)} m · ${fmt(ob.area, 2)} m²`;
    if (document.activeElement !== $('obName')) $('obName').value = os.name || '';
    $('obName').placeholder = `${ob.kind === 'engel' ? 'Engel' : 'Alan'} ${ob.n} (ör. masa ayağı)`;
    $('obH').value = h; $('obHv').textContent = `${fmt(h, 2)} m`;
  } else {
    $('obInfo').textContent = st.kept.length ? `Odada ${st.kept.length} engel bulundu. Birine tıklayın.` : 'Bu odada engel bulunamadı.';
    $('obName').value = ''; $('obHv').textContent = '–';
  }
  // alt çubuk
  $('undo').disabled = !st.undo.length;
  $('clear').disabled = !b.count;
}

// ---- kare seçimi ----
$('bsize').addEventListener('click', (e) => {
  const B = +e.target.closest('button')?.dataset.v; if (!B || B === st.blk.B) return;
  st.undo = st.undo.map((s) => JSON.stringify({ ...JSON.parse(s), keys: [] }));
  quietly(() => room.setBlockSize(B));
  st.keys = []; persist(); render();
  msg('Kare boyu değişti; kare seçimi sıfırlandı, yasak alanlar ve engeller korundu.');
});
$('roomAdd').addEventListener('click', () => { const id = +$('roomSel').value; if (!Number.isNaN(id)) room.selectRoomBlocks(id); });
['suction', 'passes'].forEach((id) => $(id).addEventListener('change', () => { persist(); st.confirm = false; render(); }));

// ---- engel adı ve yüksekliği ----
const obState = () => (st.obs = { ...st.obs, [st.obSel]: { ...(st.obs[st.obSel] || {}) } })[st.obSel];
$('obName').addEventListener('change', () => { if (!st.obSel) return; snapshot(); obState().name = $('obName').value.trim().slice(0, 24); persist(); render(); });
$('obH').addEventListener('pointerdown', () => { if (st.obSel) snapshot(); });
$('obH').addEventListener('input', () => { if (!st.obSel) return; obState().h = +$('obH').value; $('obHv').textContent = `${fmt(+$('obH').value, 2)} m`; room.setObstacleState({ obs: st.obs, sel: st.obSel }); });
$('obH').addEventListener('change', () => { if (st.obSel) { persist(); render(); } });
$('obReset').addEventListener('click', () => { if (!st.obSel) return; snapshot(); delete obState().h; room.setObstacleState({ obs: st.obs, sel: st.obSel }); persist(); render(); });

// ---- geri al / temizle / kopyala / kaydet ----
function undo() {
  const s = st.undo.pop(); if (!s) return;
  const p = JSON.parse(s);
  st.zones = p.zones; st.obs = p.obs || {};
  quietly(() => { room.setZones(st.zones); room.setBlockSelection(p.keys); });
  room.setObstacleState({ obs: st.obs, sel: st.obSel });
  persist(); render(); msg('Geri alındı.');
}
$('undo').addEventListener('click', undo);
$('clear').addEventListener('click', () => room.clearBlocks());
addEventListener('keydown', (e) => {
  const typing = /INPUT|SELECT|TEXTAREA/.test(e.target.tagName);
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); undo(); }
  else if (e.key === 'Escape' && !typing) { if (st.confirm) { st.confirm = false; render(); } else if (st.mode !== 'gez') setMode('gez'); }
});
const doc = () => BL.floorDoc({ name: st.F?.name || 'Güncel harita', mapId: 'live', live: true },
  { zones: st.zones, B: st.blk.B, obs: st.obs, suction: $('suction').value, passes: $('passes').value, obstacles: st.all, rects: st.blk.rects || [] });
$('copy').addEventListener('click', async () => {
  const text = JSON.stringify(doc(), null, 2), out = $('out');
  out.value = text; out.hidden = false;
  try { await navigator.clipboard.writeText(text); msg('Komut JSON panoya kopyalandı.'); } catch { out.select(); msg('Pano erişimi yok; JSON aşağıda seçili.'); }
});
async function saveAll() {
  let cur = { floors: [] };
  try { cur = await api('/api/mapedit/zones'); } catch { /* yoksa yeni dosya */ }
  const floors = (cur.floors || []).filter((f) => f.mapId !== 'live');
  await api('/api/mapedit/zones', { floors: [doc(), ...floors].slice(0, 8) });
}
$('save').addEventListener('click', async () => {
  const b = $('save');
  try {
    await saveAll();
    b.classList.add('done'); b.lastElementChild.textContent = 'Kaydedildi';
    setTimeout(() => { b.classList.remove('done'); b.lastElementChild.textContent = 'Kaydet'; }, 1800);
    msg(`viewer3d/zones.json güncellendi (${new Date().toLocaleTimeString('tr-TR')}).`);
  } catch (e) { msg(`Dosyaya yazılamadı (${e.message}); seçimler yine de bu uygulamada saklı.`); toast('Kaydedilemedi: ' + e.message, true); }
});

// ---- robot ----
async function robot(label, fn) {
  if (st.busy) return null;
  st.busy = true; render(); msg(`${label}… (bulut üzerinden, birkaç saniye sürer)`);
  try {
    const j = await fn();
    if (j && j.ok === false) throw new Error(j.warning || j.error || 'robot onaylamadı');
    return j;
  } catch (e) { msg(`${label} başarısız: ${e.message}`); toast(`${label} başarısız: ${e.message}`, true); return null; }
  finally { st.busy = false; render(); }
}
const mmZones = () => st.zones.map((z) => ({ x1: Math.round(z.x1 * 1000), y1: Math.round(z.y1 * 1000), x2: Math.round(z.x2 * 1000), y2: Math.round(z.y2 * 1000), name: z.name || '' }));
$('r-read').addEventListener('click', async () => {
  const j = await robot('Robottaki yasak alanlar okunuyor', () => api('/api/mapedit/robot/query', {}, { timeout: 120000 })); if (!j) return;
  snapshot();
  st.zones = j.areas.map((a) => { const xs = a.points.map((p) => p[0]), ys = a.points.map((p) => p[1]); return { x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys), name: a.name || '' }; });
  quietly(() => room.setZones(st.zones)); persist(); render();
  msg(`Robotta ${j.areas.length} yasak alan var; harita robottakiyle eşitlendi.`);
});
$('r-ban').addEventListener('click', async () => {
  if (st.zones.length > BL.MAX_RECTS) { msg(`En fazla ${BL.MAX_RECTS} yasak alan gönderilebilir.`); return; }
  if (!st.zones.length && !confirm('Listede yasak alan yok: robottaki TÜM yasak alanlar silinecek. Devam edilsin mi?')) return;
  const j = await robot('Yasak alanlar gönderiliyor', async () => {
    try { await saveAll(); } catch { /* dosya ikincil */ }
    return api('/api/mapedit/robot/forbidden', st.zones.length ? { forbidden: mmZones() } : { forbidden: [], clear: true }, { timeout: 120000 });
  }); if (!j) return;
  msg(`Gönderildi; robot ${j.areas.length} yasak alanı kaydettiğini bildirdi.`); toast('Yasak alanlar robota gönderildi ✓');
});
$('r-clean').addEventListener('click', () => { const f = blockFit(); if (f.error) { msg(f.error); return; } st.confirm = true; render(); $('cfYes').focus(); });
$('cfNo').addEventListener('click', () => { st.confirm = false; render(); $('r-clean').focus(); });
$('cfYes').addEventListener('click', async () => {
  const fit = blockFit(); st.confirm = false;
  if (fit.error || !fit.rects.length) { msg(fit.error || 'Önce kare seçin.'); render(); return; }
  const body = { zones: fit.rects.map((r) => [r.x1, r.y1, r.x2, r.y2]), suction: $('suction').value, passes: +$('passes').value };
  const j = await robot('Bölge temizliği gönderiliyor', async () => { try { await saveAll(); } catch { /* ikincil */ } return api('/api/clean/zones', body, { timeout: 120000 }); });
  if (!j) return;
  msg(`Gönderildi (${j.zones} bölge${fit.expanded ? `, ${fit.expanded} küçük bölge 30 cm'ye genişletildi` : ''}). Robot: ${j.status ?? '—'}.` + (j.warning ? ` Uyarı: ${j.warning}` : ''));
  toast('Bölge temizliği başlatıldı ✓'); pollState();
});

// ---- robot durumu ----
const TONE = { cleaning: 'info', returning: 'info', charging: 'ok', idle: 'ok', docked: 'ok', paused: 'warn', error: 'err' };
let shown = !document.hidden;
async function pollState() {
  try {
    const s = await api('/api/state', undefined, { timeout: 10000 });
    const el = $('robotStatus'), off = s.connected === false;
    el.dataset.tone = off ? 'err' : s.fault ? 'err' : TONE[s.activity] || 'dim';
    el.lastElementChild.textContent = off ? 'Çevrimdışı' : `${s.activity_label || s.activity}${s.battery != null ? ` · %${s.battery}` : ''}`;
    room.setActivity(s.activity);
  } catch { $('robotStatus').dataset.tone = 'dim'; $('robotStatus').lastElementChild.textContent = 'Sunucuya ulaşılamıyor'; }
}
pollState();
setInterval(() => { if (shown) pollState(); }, 15000);

// ---- yeni harita takibi (sunucu buluttaki yeni kaydı görünce haritayı yeniden kurar) ----
let liveVer = null;
const hhmm = (t) => (t ? new Date(t).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' }) : '–');
async function pollLive(trigger = false) {
  try {
    const j = await api('/api/mapedit/live', trigger ? {} : undefined);
    if (liveVer === null) liveVer = j.version;
    $('liveChk').disabled = j.checking;
    $('liveTxt').textContent = j.checking ? 'Robotun bulutunda yeni harita aranıyor…'
      : j.error ? `Son kontrol ${hhmm(j.checkedAt)}: ${j.error}`
      : `Yeni harita her ${j.everyMin} dakikada bir aranır · son kontrol ${hhmm(j.checkedAt)}.`;
    if (j.version !== liveVer) {
      liveVer = j.version;
      if (st.busy || st.confirm) { msg('Yeni harita hazır; işlem bitince yüklenecek.'); return; }
      room.reloadFloor(); msg('Yeni harita geldi; oda güncellendi. Seçimler korundu.');
    }
  } catch { $('liveTxt').textContent = 'Yeni harita takibi için sunucuya ulaşılamıyor.'; $('liveChk').disabled = false; }
}
$('liveChk').addEventListener('click', async () => {
  await pollLive(true);
  const t = setInterval(async () => { await pollLive(); if (!$('liveChk').disabled) clearInterval(t); }, 3000);
});
pollLive(true);
setInterval(() => { if (shown) pollLive(); }, 60000);
const setShown = (v) => { shown = v; room.setVisible(v); if (v) { pollLive(); pollState(); } };
document.addEventListener('visibilitychange', () => setShown(!document.hidden));
addEventListener('robobar-hide', () => setShown(false));
addEventListener('robobar-show', () => setShown(!document.hidden));

setMode('gez');
