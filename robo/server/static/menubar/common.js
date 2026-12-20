// RoboBar ortak yardımcılar (popover + ayarlar)
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];

// Varsayılan istemci zaman aşımı 20 sn; harita/robot işleri (bulut) daha uzun sürer. İptal edilince anlaşılır hata verir.
const LONG_API = /^\/api\/(map\/|mapedit\/robot|clean\/|refresh)/;
export async function api(path, body, opts = {}) {
  const timeout = opts.timeout ?? (LONG_API.test(path) ? 90000 : 20000);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const res = await fetch(path, {
      signal: ctl.signal, cache: 'no-store',
      ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) { /* HTML hata sayfası */ }
    if (!res.ok) throw new Error(data?.error || data?.detail || `HTTP ${res.status}`);
    return data;
  } catch (e) {
    if (e?.name === 'AbortError') throw new Error(`Zaman aşımı (${Math.round(timeout / 1000)} sn): sunucu yanıt vermedi`);
    throw e;
  } finally { clearTimeout(timer); }
}
export const command = (action, value) => api('/api/command', value === undefined ? { action } : { action, value });
export const setDp = (code, value) => api('/api/dps', { code, value });

let toastTimer;
export function toast(msg, err = false) {
  let el = $('#toast');
  if (!el) { el = document.createElement('div'); el.id = 'toast'; document.body.appendChild(el); }
  el.textContent = msg;
  el.className = 'toast show' + (err ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), err ? 4200 : 2200);
}

// Bir eylemi çalıştır: düğmeyi meşgul yap, sonucu toast ile göster
export async function run(btn, label, fn) {
  if (btn?.classList.contains('busy')) return;
  btn?.classList.add('busy');
  try { const r = await fn(); toast(label + ' ✓'); return r; }
  catch (e) { toast(`${label}: ${e.message}`, true); }
  finally { btn?.classList.remove('busy'); }
}

export function bridge(msg) {
  const h = window.webkit?.messageHandlers?.robo;
  if (h) { h.postMessage(msg); return true; }
  return false;
}

// Çizgisel SVG simgeler (24 birimlik ızgara, currentColor); emoji yerine her yerde aynı ağırlık
const ICONS = {
  play: '<path d="M7 4.5v15l12-7.5z" fill="currentColor" stroke="none"/>',
  pause: '<rect x="6" y="4.5" width="4" height="15" rx="1.2" fill="currentColor" stroke="none"/><rect x="14" y="4.5" width="4" height="15" rx="1.2" fill="currentColor" stroke="none"/>',
  stop: '<rect x="5.5" y="5.5" width="13" height="13" rx="2.5" fill="currentColor" stroke="none"/>',
  dock: '<path d="M3.5 11L12 4l8.5 7"/><path d="M5.5 9.5V20h13V9.5"/><path d="M12.8 11.5l-2.3 3.5h3l-2.3 3.5"/>',
  bell: '<path d="M6 16V11a6 6 0 0112 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 004 0"/>',
  refresh: '<path d="M20 12a8 8 0 11-2.34-5.66"/><path d="M20 4v4.5h-4.5"/>',
  sliders: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
  map: '<path d="M9 4L3.5 6v14L9 18l6 2 5.5-2V4L15 6z"/><path d="M9 4v14M15 6v14"/>',
  external: '<path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h5"/>',
  reset: '<path d="M4 12a8 8 0 102.34-5.66"/><path d="M4 4v4.5h4.5"/>',
  zap: '<path d="M13 3L5 13.5h6L10 21l8-10.5h-6z"/>',
  sparkle: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M18.5 16l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/>',
  move: '<path d="M12 3v18M3 12h18M12 3l-2.5 2.5M12 3l2.5 2.5M12 21l-2.5-2.5M12 21l2.5-2.5M3 12l2.5-2.5M3 12l2.5 2.5M21 12l-2.5-2.5M21 12l-2.5 2.5"/>',
  wrench: '<path d="M14.7 6.3a4 4 0 00-5.4 5.4L4 17l3 3 5.3-5.3a4 4 0 005.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z"/>',
  chip: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3"/>',
  route: '<circle cx="6" cy="18" r="2"/><circle cx="18" cy="6" r="2"/><path d="M8 18h6.5a3.5 3.5 0 000-7h-5a3.5 3.5 0 010-7H16"/>',
  tag: '<path d="M3.5 12.5V5a1.5 1.5 0 011.5-1.5h7.5l8 8-9 9z"/><circle cx="8.5" cy="8.5" r="1.4"/>',
  chevron: '<path d="M6 9l6 6 6-6"/>',
  alert: '<path d="M12 4l9 16H3z"/><path d="M12 10v4.5M12 17.5v.01"/>',
  robot: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="9.5" r="2.2"/><path d="M6.8 15.8a7 7 0 0010.4 0"/>',
};
export const icon = (name, cls = 'i') => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ''}</svg>`;

export const QUICK = {
  start:   { label: 'Başlat / Devam', desc: 'Duruma göre temizliği başlatır veya sürdürür' },
  pause:   { label: 'Duraklat', desc: 'Temizliği duraklatır' },
  dock:    { label: 'İstasyona dön', desc: 'Şarj istasyonuna gönderir' },
  locate:  { label: 'Bul', desc: 'Robot ses çıkarır' },
  stop:    { label: 'Durdur (duraklatır)', desc: 'Bu cihazda “durdur” temizliği duraklatır; tam iptal etmez' },
  area:    { label: 'Alan temizliği', desc: 'Tüm ev, oda veya haritada çizilen bölgeler' },
  suction: { label: 'Emiş gücü', desc: 'Sessiz / Normal / Güçlü' },
  water:   { label: 'Su seviyesi', desc: 'Düşük / Orta / Yüksek' },
  mode:    { label: 'Temizlik modu', desc: 'Akıllı, Bölge, Nokta, Kısmi, Şarja git' },
  dnd:     { label: 'Rahatsız etme', desc: 'Sessiz saatler anahtarı' },
  volume:  { label: 'Ses seviyesi', desc: 'Robot ses düzeyi' },
  manual:  { label: 'Manuel kontrol', desc: 'Yön tuşlarıyla elle sürüş (basılı tut). Komutlar gerçek robota gider' },
};
export const DEFAULT_QUICK = ['start', 'pause', 'dock', 'locate', 'area', 'suction', 'water'];
const KEY = 'robobar.prefs';
export function loadPrefs() {
  let p = {};
  try { p = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (_) { p = {}; }
  let quick = Array.isArray(p.quick) ? p.quick.filter((q) => Object.hasOwn(QUICK, q)) : DEFAULT_QUICK.slice();
  // "Alan temizliği" sonradan eklendi: eski kayıtlı tercihlerde bir kez, varsayılan olarak açık eklenir
  if (!p.areaAdded) { if (!quick.includes('area')) { const i = quick.findIndex((q) => ['suction', 'water', 'mode'].includes(q)); quick.splice(i < 0 ? quick.length : i, 0, 'area'); } }
  // oda ışığı: varsayılan "akşam üstü" (derinlikli görünüm); eski kayıtlardaki "auto" bir kez buna çevrilir
  const lighting = p.lightingV === 2 && p.lighting ? p.lighting : 'evening';
  return { autoRotate: p.autoRotate !== false, ...p, lighting, lightingV: 2, quick, areaAdded: true };
}
export function savePrefs(p) { localStorage.setItem(KEY, JSON.stringify(p)); }

// ---- Cihaz şemasından seçenekler (panel A: app.js:9-54) ----
export const FIELD_CODES = {
  mode: ['mode', 'clean_mode', 'sweep_mode'], suction: ['suction', 'fan_speed', 'speed'],
  water: ['cistern', 'water_level', 'mop_level'], direction: ['direction_control', 'direction'],
};
export const FIELD_ACTION = { mode: 'mode', suction: 'suction', water: 'water' };
export const FIELD_LABEL = { mode: 'Temizlik modu', suction: 'Emiş gücü', water: 'Su seviyesi' };
// Bilinen değerler için Türkçe etiket; bilinmeyenler nice() ile okunur biçime çevrilir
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
export function nice(v) {
  if (v === null || v === undefined || v === '') return '—';
  return String(v).replace(/_/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase());
}
export const valueLabel = (v) => VALUE_TR[String(v)] ?? nice(v);
export const statusLabel = (v) => (v == null || v === '' ? '—' : STATUS_TR[String(v)] ?? nice(v));
export function fmtDuration(min) {
  if (min === null || min === undefined) return '—';
  const h = Math.floor(min / 60), m = Math.round(min % 60);
  return h ? `${h} sa ${m} dk` : `${m} dk`;
}
export const schemaFn = (S, code) => (S?.schema?.functions || []).find((f) => f.code === code) || null;
export const findCode = (S, field) => FIELD_CODES[field].find((c) => schemaFn(S, c)) || null;
export function enumRange(fn) {
  const v = fn?.values;
  if (v && typeof v === 'object' && Array.isArray(v.range)) return v.range.map(String);
  if (typeof v === 'string') { try { const o = JSON.parse(v); if (Array.isArray(o?.range)) return o.range.map(String); } catch (_) { /* biçim yok */ } }
  if (Array.isArray(v)) return v.map(String);
  return [];
}
// Alan için [değer, etiket] listesi. Şema yoksa (kurulum yok) varsayılan liste; şema var ama DP yoksa boş (denetim gizlenir).
const FALLBACK = { suction: ['gentle', 'normal', 'strong'], water: ['low', 'middle', 'high'], mode: ['smart', 'zone', 'pose', 'part', 'chargego'] };
export function fieldOptions(S, field) {
  if (!(S?.schema?.functions || []).length) return FALLBACK[field].map((v) => [v, valueLabel(v)]);
  const code = findCode(S, field);
  return code ? enumRange(schemaFn(S, code)).map((v) => [v, valueLabel(v)]) : [];
}
export const hasDirection = (S) => !(S?.schema?.functions || []).length || !!findCode(S, 'direction');
export const SUCTION = FALLBACK.suction.map((v) => [v, valueLabel(v)]);
export const WATER = FALLBACK.water.map((v) => [v, valueLabel(v)]);
export const MODES = FALLBACK.mode.map((v) => [v, valueLabel(v)]);

// ---- Manuel sürüş tuşları (panel A: app.js:263-307). Basılı tut: hemen + her 300 ms; bırak/gizle/odak kaybı: stop ----
export const padHtml = (cls = '') => `<div class="pad ${cls}">
  <span></span><button data-dir="forward">▲</button><span></span>
  <button data-dir="turn_left">◀</button><button class="stp" data-dir="stop">DUR</button><button data-dir="turn_right">▶</button>
  <span></span><button data-dir="backward">▼</button><span></span></div>`;
const padMove = { timer: null, dir: null, err: false, bound: false };
const sendMove = (dir) => api('/api/move', { direction: dir }).catch((e) => { if (!padMove.err) { padMove.err = true; toast('Manuel kontrol başarısız: ' + e.message, true); } });
export function stopMove(send = true) {
  clearInterval(padMove.timer); const was = padMove.dir !== null; padMove.timer = null; padMove.dir = null;
  if (send && was) sendMove('stop');
}
export function bindPad(root) {
  root.querySelectorAll('[data-dir]').forEach((b) => {
    if (b.dataset.dir === 'stop') { b.addEventListener('click', () => { stopMove(false); sendMove('stop'); }); return; }
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault(); try { b.setPointerCapture?.(e.pointerId); } catch (_) { /* gerçek olmayan işaretçi */ }
      stopMove(false); padMove.dir = b.dataset.dir; padMove.err = false; sendMove(padMove.dir);
      padMove.timer = setInterval(() => sendMove(padMove.dir), 300);
    });
    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(ev, () => stopMove());
    b.addEventListener('contextmenu', (e) => e.preventDefault());
  });
  if (!padMove.bound) {   // sekme gizlenince / pencere odağı kaybolunca durdur
    padMove.bound = true;
    document.addEventListener('visibilitychange', () => { if (document.hidden) stopMove(); });
    window.addEventListener('blur', () => stopMove());
    window.addEventListener('robobar-hide', () => stopMove());
  }
}

export function openUrl(path) {
  if (!bridge({ type: 'openPanel', path })) window.open(path, '_blank');   // uygulamada: tarayıcı değil, uygulama penceresi
}

// Durum akışı: SSE + 5 sn yedek yoklama
export function watchState(onState, onOffline) {
  let es, lastOk = 0, offline = false, inflight = false;
  const push = (s) => { lastOk = Date.now(); offline = false; onState(s); };   // render hataları "çevrimdışı" sayılmaz
  const poll = async () => {
    if (document.hidden || inflight || Date.now() - lastOk < 4500) return;
    inflight = true;
    let s;
    try { s = await api('/api/state'); }
    catch (_) { inflight = false; if (!offline) { offline = true; onOffline(); } return; }
    inflight = false;
    push(s);
  };
  const open = () => {
    try { es?.close(); } catch (_) {}
    es = new EventSource('/api/events');
    es.onmessage = (e) => { let s; try { s = JSON.parse(e.data); } catch (_) { return; } push(s); };
    es.onerror = () => { try { es.close(); } catch (_) {} setTimeout(open, 3000); };
  };
  open();
  poll();
  setInterval(poll, 5000);
  window.addEventListener('robobar-show', () => { lastOk = 0; poll(); });
  return { refresh: async () => { const s = await api('/api/state'); push(s); } };
}
