/* Robot süpürge arayüzü — durum akışı (SSE), komutlar, şemaya göre kontroller */

'use strict';

const $ = (id) => document.getElementById(id);
const state = { data: null, busy: false };

// Robotun kendi clean_area DP'si düşük bildiriyor; canlı değilken bulut kaydından
// ölçülen kapsamayı göster (menü çubuğu paneliyle aynı davranış).
let measuredArea = null;
let wasLive = false;
function paintArea() {
  const d = state.data; if (!d) return;
  const live = ['cleaning', 'paused', 'returning'].includes(d.activity);
  if (wasLive && !live) { setTimeout(loadMeasuredArea, 8000); setTimeout(loadMeasuredArea, 45000); }
  wasLive = live;
  const el = $('cleanArea');
  if (!live && measuredArea != null) {
    el.textContent = measuredArea.toFixed(1).replace('.', ',');
    el.title = 'Bulut temizlik kaydındaki rotadan ölçüldü (17 cm gövde yarıçapı)';
    return;
  }
  const v = d.clean_area_m2;
  el.textContent = v == null || v === '' ? '--' : String(v).replace('.', ',');
  el.title = '';
}
async function loadMeasuredArea() {
  try {
    const r = await fetch('/api/mapedit/live-floor', { cache: 'no-store' });
    if (!r.ok) return;
    const f = await r.json();
    const area = f?.clean?.area ?? coverageArea(f?.path);
    if (area) { measuredArea = area; paintArea(); }
  } catch (_) { /* harita yoksa robotun değeri kalır */ }
}
// Kayıtlı rotadan süpürülen alan: robotun 17 cm gövde yarıçapı, 5 cm ızgara (3B kapsamayla aynı).
function coverageArea(path) {
  if (!Array.isArray(path) || path.length < 10) return null;
  const R = 0.17, STEP = 0.05, cells = new Set();
  for (let i = 0; i < path.length; i++) {
    const [x, y] = path[i], [px, py] = i ? path[i - 1] : [x, y];
    const n = Math.max(1, Math.ceil(Math.hypot(x - px, y - py) / 0.04));
    for (let k = 0; k <= n; k++) {
      const xx = px + (x - px) * k / n, yy = py + (y - py) * k / n;
      const g0 = Math.floor((xx - R) / STEP), g1 = Math.floor((xx + R) / STEP);
      const h0 = Math.floor((yy - R) / STEP), h1 = Math.floor((yy + R) / STEP);
      for (let gx = g0; gx <= g1; gx++) for (let gy = h0; gy <= h1; gy++) {
        const mx = (gx + 0.5) * STEP, my = (gy + 0.5) * STEP;
        if (Math.hypot(mx - xx, my - yy) <= R) cells.add(gy * 100000 + gx);
      }
    }
  }
  return cells.size * STEP * STEP;
}

// Alan -> olası DP kodları (robo/model.py FIELD_CODES ile aynı)
const FIELD_CODES = {
  mode: ['mode', 'clean_mode', 'sweep_mode'],
  suction: ['suction', 'fan_speed', 'speed'],
  water: ['cistern', 'water_level', 'mop_level'],
  direction: ['direction_control', 'direction'],
};
const ACTION_FOR_FIELD = { mode: 'mode', suction: 'suction', water: 'water' };
const FIELD_LABELS = { mode: 'Temizlik modu', suction: 'Emiş gücü', water: 'Su seviyesi' };
const SETTING_ORDER = ['mode', 'suction', 'water'];

const ACTIVITY_BUTTON = {
  idle: { label: 'Başlat', action: 'start' },
  cleaning: { label: 'Duraklat', action: 'pause' },
  paused: { label: 'Devam et', action: 'resume' },
  returning: { label: 'Duraklat', action: 'pause' },
  charging: { label: 'Başlat', action: 'start' },
  docked: { label: 'Başlat', action: 'start' },
  error: { label: 'Başlat', action: 'start' },
};

function nice(value) {
  if (value === null || value === undefined || value === '') return '—';
  return String(value).replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

// Menü çubuğu paneliyle aynı Türkçe etiketler (common.js ile hizalı)
const VALUE_TR = {
  gentle: 'Sessiz', normal: 'Normal', strong: 'Güçlü', max: 'Maksimum', quiet: 'Sessiz', turbo: 'Turbo',
  closed: 'Kapalı', low: 'Düşük', middle: 'Orta', high: 'Yüksek',
  smart: 'Akıllı', zone: 'Bölge', pose: 'Nokta', part: 'Kısmi', chargego: 'Şarja git', auto: 'Otomatik', edge: 'Kenar', spot: 'Nokta', single: 'Tek oda',
};
const STATUS_TR = {
  standby: 'Beklemede', zone_clean: 'Bölge temizliği', part_clean: 'Kısmi temizlik', cleaning: 'Temizliyor', paused: 'Duraklatıldı',
  goto_pos: 'Noktaya gidiyor', pos_arrived: 'Noktaya vardı', pos_unarrive: 'Noktaya ulaşamadı', goto_charge: 'İstasyona dönüyor',
  charging: 'Şarj oluyor', charge_done: 'Şarj tamamlandı', sleep: 'Uyku', smart: 'Akıllı temizlik', fault: 'Arıza', docking: 'İstasyona dönüyor',
};
const valueLabel = (v) => VALUE_TR[String(v)] ?? nice(v);
const statusLabel = (v) => (v == null || v === '' ? '—' : STATUS_TR[String(v)] ?? nice(v));

function fmtDuration(min) {
  if (min === null || min === undefined) return '--';
  const h = Math.floor(min / 60), m = min % 60;
  return h ? `${h} sa ${m} dk` : `${m}`;
}

function schemaFn(code) {
  const s = state.data?.schema || {};
  return (s.functions || []).find((f) => f.code === code) || null;
}

function findCode(field) {
  return FIELD_CODES[field].find((c) => schemaFn(c)) || null;
}

function enumRange(fn) {
  const v = fn?.values;
  if (v && typeof v === 'object' && Array.isArray(v.range)) return v.range.map(String);
  if (Array.isArray(v)) return v.map(String);
  return [];
}

let toastTimer = null;
function toast(message, isError = false) {
  const el = $('toast');
  el.textContent = message;
  el.className = 'toast' + (isError ? ' is-err' : '');
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
}

async function api(path, body) {
  const res = await fetch(path, body ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  } : undefined);
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (_) { /* HTML hata sayfası */ }
  if (!res.ok) throw new Error(data?.error || data?.detail || `HTTP ${res.status}`);
  return data;
}

async function run(label, fn) {
  if (state.busy) return;
  state.busy = true;
  document.querySelectorAll('.btn, .chip, .pad__btn').forEach((b) => b.classList.add('is-busy'));
  try {
    const data = await fn();
    if (data && data.dps) render(data);
  } catch (err) {
    toast(`${label} başarısız: ${err.message}`, true);
  } finally {
    state.busy = false;
    document.querySelectorAll('.is-busy').forEach((b) => b.classList.remove('is-busy'));
  }
}

// ----------------------------------------------------------------------------
// Çizim
// ----------------------------------------------------------------------------

function render(data) {
  state.data = data;
  $('deviceName').textContent = data.device?.name || 'Robot süpürge';

  const pill = $('connPill'), text = $('connText');
  pill.className = 'pill';
  if (!data.configured) { text.textContent = 'Kurulum gerekli'; pill.classList.add('is-err'); }
  else if (data.connected) {
    text.textContent = data.via === 'cloud' ? 'Bulut üzerinden bağlı' : 'Yerel ağda bağlı';
    pill.classList.add('is-ok');
  }
  else { text.textContent = 'Bağlanıyor'; pill.classList.add('is-err'); }

  $('setupHint').hidden = data.configured;
  $('activity').textContent = data.activity_label || '—';
  $('heroSub').textContent = data.error ? data.error : (data.last_update ? 'Canlı bağlantı' : 'Durum bekleniyor');

  const battery = data.battery;
  $('batteryText').textContent = battery === null || battery === undefined ? '--' : `%${battery}`;
  const ring = $('batteryRing');
  if (battery !== null && battery !== undefined) {
    ring.style.strokeDashoffset = String(119.4 * (1 - Math.max(0, Math.min(100, battery)) / 100));
    ring.style.stroke = battery <= 20 ? 'var(--danger)' : battery <= 50 ? 'var(--warn)' : 'var(--ok)';
  }

  $('cleanTime').textContent = fmtDuration(data.clean_time_min);
  paintArea();
  $('statusText').textContent = statusLabel(data.status);

  const btnSpec = ACTIVITY_BUTTON[data.activity] || ACTIVITY_BUTTON.idle;
  const main = $('mainBtn');
  main.textContent = btnSpec.label;
  main.disabled = !data.configured;
  main.dataset.action = btnSpec.action;
  $('dockBtn').disabled = $('locateBtn').disabled = !data.configured;

  const alert = $('faultAlert');
  if (data.fault) {
    alert.hidden = false;
    alert.textContent = `Cihaz hata bildiriyor (kod: ${data.fault}). Süpürgenin sensörlerini ve tekerleklerini kontrol edin.`;
  } else {
    alert.hidden = true;
  }

  renderSettings(data);
  renderPad(data);
  renderDps(data);
}

function renderSettings(data) {
  const wrap = $('settingsList');
  const fields = SETTING_ORDER.filter((f) => findCode(f));
  $('settingsCard').hidden = fields.length === 0;
  if (!fields.length) return;
  const current = { mode: data.mode, suction: data.suction, water: data.water_level };
  const raw = data.dps || {};
  wrap.innerHTML = '';
  for (const field of fields) {
    const code = findCode(field);
    const fn = schemaFn(code);
    const range = enumRange(fn);
    const value = raw[code] ?? current[field];
    const row = document.createElement('div');
    row.className = 'setting';
    const label = document.createElement('div');
    label.className = 'setting__label';
    label.innerHTML = `<span>${FIELD_LABELS[field]}</span><b>${valueLabel(value)}</b>`;
    const chips = document.createElement('div');
    chips.className = 'chips';
    for (const option of range) {
      const chip = document.createElement('button');
      chip.className = 'chip' + (String(option) === String(value) ? ' is-active' : '');
      chip.textContent = valueLabel(option);
      chip.disabled = !data.configured;
      chip.addEventListener('click', () => run(`${FIELD_LABELS[field]}: ${valueLabel(option)}`, () =>
        api('/api/command', { action: ACTION_FOR_FIELD[field], value: option })));
      chips.appendChild(chip);
    }
    row.append(label, chips);
    wrap.appendChild(row);
  }
}

function renderPad(data) {
  const has = findCode('direction');
  $('padCard').hidden = !has;
  if (has) $('padCard').dataset.code = has;
}

function renderDps(data) {
  const wrap = $('dpList');
  const raw = data.dps || {};
  const codes = Object.keys(raw).sort((a, b) => a.length - b.length || a.localeCompare(b));
  if (!codes.length) {
    wrap.innerHTML = '<p class="muted">Henüz veri yok.</p>';
    return;
  }
  const all = [...(data.schema?.functions || []), ...(data.schema?.status || [])];
  wrap.innerHTML = '';
  for (const code of codes) {
    const fn = all.find((f) => f.code === code);
    const writable = (data.schema?.functions || []).some((f) => f.code === code);
    const value = raw[code];
    const row = document.createElement('div');
    row.className = 'dp';
    const info = document.createElement('div');
    info.innerHTML = `<div class="dp__code">${code}</div><div class="dp__meta">${fn ? `${fn.type}${fn.name ? ' · ' + fn.name : ''}` : 'şemada yok'}</div>`;
    const ctrl = document.createElement('div');
    ctrl.className = 'dp__value';
    if (writable) ctrl.appendChild(editor(code, fn, value));
    else ctrl.textContent = typeof value === 'object' ? JSON.stringify(value) : String(value);
    row.append(info, ctrl);
    wrap.appendChild(row);
  }
}

function editor(code, fn, value) {
  const box = document.createElement('span');
  const send = (v) => run(`${code} = ${JSON.stringify(v)}`, () => api('/api/dps', { code, value: v }));
  if (fn && /bool/i.test(fn.type)) {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = value === true;
    input.disabled = !state.data.configured;
    input.addEventListener('change', () => send(input.checked));
    box.appendChild(input);
  } else if (fn && /enum/i.test(fn.type)) {
    const select = document.createElement('select');
    for (const opt of enumRange(fn)) {
      const o = document.createElement('option');
      o.value = opt; o.textContent = nice(opt); o.selected = String(value) === opt;
      select.appendChild(o);
    }
    select.disabled = !state.data.configured;
    select.addEventListener('change', () => send(select.value));
    box.appendChild(select);
  } else {
    const input = document.createElement('input');
    input.type = fn && /int/i.test(fn.type) ? 'number' : 'text';
    input.value = value === null || value === undefined ? '' : String(value);
    input.disabled = !state.data.configured;
    const btn = document.createElement('button');
    btn.className = 'btn btn--soft dp__send';
    btn.textContent = 'Gönder';
    btn.disabled = !state.data.configured;
    btn.addEventListener('click', () => {
      let v = input.value;
      if (input.type === 'number') v = Number(v);
      else if (v === 'true' || v === 'false') v = v === 'true';
      send(v);
    });
    box.append(input, btn);
  }
  return box;
}

// ----------------------------------------------------------------------------
// Olaylar
// ----------------------------------------------------------------------------

$('mainBtn').addEventListener('click', () => run('Komut', () => api('/api/command', { action: $('mainBtn').dataset.action })));
$('dockBtn').addEventListener('click', () => run('İstasyona gönderme', () => api('/api/command', { action: 'dock' })));
$('locateBtn').addEventListener('click', () => run('Cihazı bulma', () => api('/api/command', { action: 'locate' })));
$('refreshBtn').addEventListener('click', () => run('Yenileme', () => api('/api/refresh', {})));

// Manuel kontrol: süpürge yön komutunu kısa bir dürtü olarak uygular. Resmi
// uygulamadaki gibi tuş basılı kaldıkça yön tekrar gönderilir, bırakınca "stop".
const MOVE_REPEAT_MS = 300;
const move = { timer: null, dir: null, errShown: false };

function sendMove(dir) {
  return api('/api/move', { direction: dir }).catch((err) => {
    if (!move.errShown) { move.errShown = true; toast(`Manuel kontrol başarısız: ${err.message}`, true); }
  });
}

function startMove(dir) {
  stopMove(false);
  move.dir = dir;
  move.errShown = false;
  sendMove(dir);
  move.timer = setInterval(() => sendMove(dir), MOVE_REPEAT_MS);
}

function stopMove(sendStop = true) {
  if (move.timer) clearInterval(move.timer);
  const wasMoving = move.dir !== null;
  move.timer = null;
  move.dir = null;
  if (sendStop && wasMoving) sendMove('stop');
}

document.querySelectorAll('.pad__btn').forEach((b) => {
  if (b.dataset.dir === 'stop') {
    b.addEventListener('click', () => { stopMove(false); sendMove('stop'); });
    return;
  }
  b.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    b.setPointerCapture?.(e.pointerId);
    b.classList.add('is-held');
    startMove(b.dataset.dir);
  });
  const release = () => { b.classList.remove('is-held'); stopMove(); };
  b.addEventListener('pointerup', release);
  b.addEventListener('pointercancel', release);
  b.addEventListener('lostpointercapture', release);
  b.addEventListener('contextmenu', (e) => e.preventDefault()); // uzun basışta menü açılmasın
});
// Sekme arka plana geçerse ya da pencere odağını kaybederse süpürge gitmeye devam etmesin
document.addEventListener('visibilitychange', () => { if (document.hidden) stopMove(); });
window.addEventListener('blur', () => stopMove());

document.querySelectorAll('.tabbar__btn').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('.tabbar__btn').forEach((x) => x.classList.toggle('is-active', x === b));
  document.querySelectorAll('.tab').forEach((t) => { t.hidden = t.id !== `tab-${b.dataset.tab}`; });
  window.scrollTo({ top: 0 });
}));

// Decode edilmiş v2 haritası: piksel/oda/rota katmanları bağımsız çizilir.
let currentDecodedMap = null;
const MAP_THEMES = {
  classic: {
    bg: '#202733', floor: '#697386', wall: '#f4f7fb', path: '#ffcf40', dock: '#42e896',
    rooms: ['#5b8ff9', '#61d9a8', '#f6bd16', '#f6903d', '#e8684a', '#9270ca'],
  },
  lidar: {
    bg: '#05090d', floor: '#123a42', wall: '#55f6ff', path: '#ff4fd8', dock: '#9dff70',
    rooms: ['#00d6a4', '#2b8cff', '#8f6bff', '#00a6c8', '#4bc46b', '#c0d84f'],
  },
};

function mapPixelColor(value, theme) {
  if (value === 224) return theme.bg;
  if (value === 241) return theme.wall;
  if (value === 231) return theme.floor;
  // Gözlenen v2 oda pikselleri: (roomId << 3) | 0x07.
  if ((value & 7) === 7) return theme.rooms[Math.max(0, (value >>> 3) - 1) % theme.rooms.length];
  return theme.floor;
}

function drawDecodedMap() {
  const map = currentDecodedMap;
  if (!map) return;
  const canvas = $('mapCanvas');
  const scale = 3;
  canvas.width = map.width * scale;
  canvas.height = map.height * scale;
  canvas.style.aspectRatio = `${map.width} / ${map.height}`;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  const themeName = $('mapTheme').value;
  const theme = MAP_THEMES[themeName] || MAP_THEMES.classic;
  ctx.fillStyle = theme.bg;
  ctx.fillRect(0, 0, map.width, map.height);

  for (let y = 0; y < map.pixel_rows_rle.length; y += 1) {
    let x = 0;
    for (const [value, count] of map.pixel_rows_rle[y]) {
      if (themeName === 'lidar' && value === 241) {
        ctx.fillStyle = theme.wall;
        for (let i = 0; i < count; i += 1) ctx.fillRect(x + i + 0.3, y + 0.3, 0.4, 0.4);
      } else {
        ctx.fillStyle = mapPixelColor(value, theme);
        ctx.fillRect(x, y, count, 1);
      }
      x += count;
    }
  }

  if (themeName === 'lidar') {
    ctx.strokeStyle = 'rgba(85, 246, 255, 0.08)';
    ctx.lineWidth = 0.25;
    ctx.beginPath();
    for (let x = 0; x <= map.width; x += 10) { ctx.moveTo(x, 0); ctx.lineTo(x, map.height); }
    for (let y = 0; y <= map.height; y += 10) { ctx.moveTo(0, y); ctx.lineTo(map.width, y); }
    ctx.stroke();
  }

  if ($('mapPathToggle').checked && map.path_grid.length > 1) {
    ctx.strokeStyle = theme.path;
    ctx.lineWidth = 1.4;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    map.path_grid.forEach(([x, y], index) => {
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }

  if (map.pile) {
    const { x, y } = map.pile;
    ctx.fillStyle = theme.dock;
    ctx.strokeStyle = theme.bg;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(x, y, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x - 1.6, y); ctx.lineTo(x + 1.6, y);
    ctx.moveTo(x, y - 1.6); ctx.lineTo(x, y + 1.6);
    ctx.stroke();
  }
}

async function loadHistoryMap(fileId, button) {
  button.classList.add('is-busy');
  button.textContent = 'Yükleniyor…';
  try {
    const res = await api(`/api/map/history/${encodeURIComponent(fileId)}/decoded`);
    currentDecodedMap = res.map;
    $('mapViewer').hidden = false;
    drawDecodedMap();
    window.initMapZoom?.($('mapCanvas'))?.fit();
    const roomNames = res.map.rooms.map((room) => room.name).filter(Boolean).join(', ') || 'Oda adı yok';
    $('mapMeta').textContent = `${res.map.width}×${res.map.height} hücre · ${roomNames} · ` +
      `${res.map.path_grid.length} rota noktası · ${res.size} bayt`;
    $('mapViewer').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (err) {
    toast(`Harita çözülemedi: ${err.message}`, true);
  } finally {
    button.classList.remove('is-busy');
    button.textContent = `#${fileId} Harita`;
  }
}

$('mapTheme').addEventListener('change', drawDecodedMap);
$('mapPathToggle').addEventListener('change', drawDecodedMap);

$('mapBtn').addEventListener('click', async () => {
  $('mapBtn').classList.add('is-busy');
  $('mapResult').innerHTML = '<p class="muted">Buluttan isteniyor…</p>';
  try {
    const res = await api('/api/map/realtime');
    const box = $('mapResult');
    box.innerHTML = '';
    if (!res.files.length) {
      box.innerHTML = '<p class="muted">Anlık harita dosyası yok. Süpürge en az bir kez harita oluşturmuş olmalı.</p>';
    }
    for (const f of res.files) {
      const el = document.createElement('div');
      el.className = 'file';
      el.innerHTML = `<b>${nice(f.name)} (map_type ${f.map_type})</b>` +
        (f.size !== undefined
          ? `${f.size} bayt · sha256 ${f.sha256}<br><code>${f.head_hex}</code><br><a href="${f.url}" download>İndir</a>`
          : 'Bağlantı yok');
      box.appendChild(el);
    }
  } catch (err) {
    $('mapResult').innerHTML = '';
    toast(`Harita alınamadı: ${err.message}`, true);
  } finally {
    $('mapBtn').classList.remove('is-busy');
  }
});

$('historyBtn').addEventListener('click', async () => {
  $('historyBtn').classList.add('is-busy');
  try {
    const res = await api('/api/map/history');
    const list = $('historyList');
    list.innerHTML = '';
    if (!res.items.length) list.innerHTML = '<li><span class="muted">Kayıt yok.</span></li>';
    for (const it of res.items) {
      const li = document.createElement('li');
      const when = it.time ? new Date(it.time * 1000).toLocaleString('tr-TR') : '—';
      const label = document.createElement('span');
      label.textContent = when;
      const button = document.createElement('button');
      button.className = 'history__load';
      button.textContent = `#${it.id} Harita`;
      button.addEventListener('click', () => loadHistoryMap(it.id, button));
      li.append(label, button);
      list.appendChild(li);
    }
  } catch (err) {
    toast(`Kayıtlar alınamadı: ${err.message}`, true);
  } finally {
    $('historyBtn').classList.remove('is-busy');
  }
});

// Canlı durum akışı
function connect() {
  const es = new EventSource('/api/events');
  es.onmessage = (e) => {
    try { render(JSON.parse(e.data)); } catch (_) { /* yoksay */ }
  };
  es.onerror = () => {
    const text = $('connText');
    if (state.data?.configured && text) { text.textContent = 'Bağlantı koptu, yenileniyor'; }
  };
}
connect();
loadMeasuredArea();
setInterval(loadMeasuredArea, 120000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') loadMeasuredArea(); });
