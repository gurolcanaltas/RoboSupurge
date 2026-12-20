import { areaHtml, createArea } from './area.js';
import { $, api, command, setDp, toast, run, bridge, openUrl, loadPrefs, QUICK, FIELD_ACTION, FIELD_LABEL, fieldOptions, hasDirection, padHtml, bindPad, stopMove, fmtDuration, statusLabel, watchState, icon } from './common.js';

// macOS sistem renkleri (koyu görünüm); renk yalnız durum noktasında, metin her zaman yanında
const ACT = {
  idle: ['Beklemede', '#98989d'], cleaning: ['Temizliyor', '#30d158'], paused: ['Duraklatıldı', '#ff9f0a'],
  returning: ['İstasyona dönüyor', '#0a84ff'], charging: ['Şarj oluyor', '#30d158'], docked: ['İstasyonda', '#98989d'],
  error: ['Hata', '#ff453a'], offline: ['Çevrimdışı', '#ff453a'],
};
let S = null;           // son durum
let floorClean = null;  // son temizlik kaydından ölçülen gerçek kapsama (m²)
let prefs = loadPrefs();
let room = null;
const area = createArea({ getRoom: () => room, getState: () => S, refresh: () => refreshSoon(), onChange: () => updatePrimary() });
let optSig = '';

function render(s) {
  S = s;
  document.getElementById('app').classList.remove('offline');
  const act = s.activity || 'idle';
  const [lbl, col] = ACT[act] || [s.activity_label || act, '#9aa0aa'];
  const pill = $('#pill');
  pill.style.setProperty('--c', col);
  const actLabel = s.activity_label || lbl;
  pill.lastElementChild.textContent = actLabel;
  const b = s.battery;
  $('#batt').textContent = b == null ? '—%' : `${b}%`;
  const bar = $('#battBar');
  bar.style.width = `${b ?? 0}%`;
  bar.style.background = b != null && b <= 20 ? 'var(--err)' : b != null && b <= 50 ? 'var(--warn)' : 'var(--ok)';
  $('#name').textContent = s.device?.name || 'Robot süpürge';
  $('#setupBadge').hidden = s.configured !== false;
  $('#setupHint').hidden = s.configured !== false;
  const conn = $('#conn');
  const via = s.via;
  const setup = s.configured === false;
  conn.className = 'conn ' + (setup || !s.connected ? 'off' : via === 'cloud' ? 'cloud' : 'lan');
  conn.lastElementChild.textContent = setup ? 'Kurulum gerekli' : !s.connected ? 'Çevrimdışı' : via === 'cloud' ? 'Bulut' : 'Yerel ağ';
  // ayrıntı yalnız etkinlikten farklı bir şey söylüyorsa (ör. "İstasyonda" + "Şarj tamamlandı")
  const detail = s.status ? statusLabel(s.status) : '';
  $('#statusTxt').textContent = detail && detail !== actLabel ? detail : '';
  showBanner($('#faultBanner'), s.fault ? `Cihaz hata bildiriyor (kod ${s.fault}). Sensörleri ve tekerlekleri kontrol edin.` : '');
  showBanner($('#errBanner'), s.error || '');
  const sig = JSON.stringify(['suction', 'water', 'mode'].map((f) => fieldOptions(s, f))) + hasDirection(s);
  if (sig !== optSig) { optSig = sig; buildQuick(); }
  updateQuick();
  area.render();
  const prevAct = lastAct;
  room?.setActivity(act);
  if (act !== lastAct) {
    lastAct = act; pollLive();
    if (['cleaning', 'paused', 'returning'].includes(prevAct) && !['cleaning', 'paused', 'returning'].includes(act)) watchMapAfterClean();
  }
}

// Temizlik bitince bulut kaydı birkaç dakika gecikebilir: haritayı yeniden kurup gerçek rotayı/kapsamayı yükle.
let mapWatch = 0;
async function watchMapAfterClean() {
  clearTimeout(mapWatch); mapWatch = 0;
  let before = null;
  try { before = (await api('/api/mapedit/live?peek=1')).built; } catch (_) { /* yok say */ }
  let tries = 0;
  const attempt = async () => {
    if (++tries > 8) return;
    try {
      await api('/api/mapedit/live', {});   // POST: harita kontrolünü başlat
      for (let i = 0; i < 24; i++) {        // kontrol bitene kadar bekle (en çok ~2 dk)
        await new Promise((r) => setTimeout(r, 5000));
        const st = await api('/api/mapedit/live?peek=1');
        if (st.checking) continue;
        if (st.built && st.built !== before) { room?.reloadFloor(); return; }
        break;
      }
    } catch (_) { /* yok say */ }
    mapWatch = setTimeout(attempt, 45000);
  };
  mapWatch = setTimeout(attempt, 15000);
}

function showBanner(el, text) {
  el.hidden = !text;
  if (!text) return;
  el.innerHTML = `${icon('alert')}<span></span>`;
  el.lastElementChild.textContent = text;
}

function offline() {
  document.getElementById('app').classList.add('offline');
  const pill = $('#pill');
  pill.style.setProperty('--c', '#ff453a');
  pill.lastElementChild.textContent = 'Sunucu yok';
  $('#conn').className = 'conn off';
  $('#conn').lastElementChild.textContent = 'Çevrimdışı';
}

// ---- Hızlı panel ----
const btn = (id, ic, label, cls = '') => `<button class="cap ${cls}" data-q="${id}">${icon(ic, 'ic')}<span>${label}</span></button>`;
function seg(id, opts) { return `<div class="seg" data-seg="${id}">${opts.map(([v, l]) => `<button data-v="${v}">${l}</button>`).join('')}</div>`; }
const row = (label, ctl, cls = '') => `<div class="li ${cls}"><span class="li-k">${label}</span>${ctl}</div>`;

// Ana eylem duruma göre tektir: boşta Başlat, temizlerken Duraklat, duraklatılmışken Devam
function primaryAction(s) {
  const a = s?.activity;
  if (a === 'cleaning') return { act: 'pause', ic: 'pause', label: 'Duraklat', hint: 'Temizliği duraklatır' };
  if (a === 'paused' || s?.paused) return { act: 'resume', ic: 'play', label: 'Devam et', hint: 'Kaldığı yerden sürdürür' };
  return { act: 'start', ic: 'play', label: 'Temizliği başlat', hint: 'Tüm evi temizler' };
}
function buildQuick() {
  const q = prefs.quick;
  const btns = [];
  if (q.includes('start') || q.includes('pause')) btns.push(`<button class="cap prominent" data-q="primary">${icon('play', 'ic')}<span>Temizliği başlat</span></button>`);
  if (q.includes('dock')) btns.push(btn('dock', 'dock', 'İstasyona dön'));
  if (q.includes('locate')) btns.push(btn('locate', 'bell', 'Bul'));
  if (q.includes('stop')) btns.push(btn('stop', 'stop', 'Durdur'));
  let html = btns.length ? `<div class="actions" role="group" aria-label="Eylemler">${btns.join('')}</div>` : '';
  // gruplu liste: son temizlik özeti + kullanıcının seçtiği basit denetimler (ayarlar sırasıyla)
  const rows = [row('<span id="mTitle">Son temizlik</span>', '<span class="li-v" id="mSummary">—</span>')];
  for (const id of q) {
    for (const [f, lbl] of [['suction', 'Emiş gücü'], ['water', 'Su seviyesi'], ['mode', 'Mod']]) {
      const opts = id === f ? fieldOptions(S, f) : null;
      if (opts?.length) rows.push(row(lbl, seg(f, opts)));
    }
    if (id === 'dnd') rows.push(row('Rahatsız etme', '<button class="switch" data-sw="dnd" role="switch" aria-checked="false" aria-label="Rahatsız etme"></button>'));
    if (id === 'volume') rows.push(row('Ses', '<input type="range" min="0" max="100" step="5" data-range="volume" aria-label="Ses düzeyi"><span class="val" id="volVal">—</span>', 'li-range'));
  }
  html += `<section class="glass list" aria-label="Durum ve ayarlar">${rows.join('')}</section>`;
  if (q.includes('area')) html += areaHtml(area.state.collapsed);
  if (q.includes('manual') && hasDirection(S)) html += `<section class="glass padcard" aria-label="Manuel kontrol">${padHtml('sm')}</section>`;
  if (!q.includes('area')) area.leave();
  $('#quick').innerHTML = html;
  area.bind();
  const pad = $('#quick .pad'); if (pad) bindPad(pad.parentElement);
  updateQuick();
}

// Ana düğme: temizlik sürerken Duraklat/Devam; boştayken Alan temizliğinde seçim varsa o alanı, yoksa tüm evi temizler.
// Seçim geçersizse pasif kalır ve nedenini söyler (yanlışlıkla tüm ev başlamaz).
function updatePrimary() {
  const pr = $('[data-q="primary"]'); if (!pr || !S) return;
  let p = primaryAction(S), sig;
  const busy = ['cleaning', 'paused'].includes(S.activity) || S.paused, pend = busy ? null : area.pending();
  if (pend) p = { act: 'area', ic: 'play', label: pend.label, hint: pend.ok ? 'Onaydan sonra seçili alan temizlenir' : pend.why };
  sig = p.act + '|' + p.label;
  if (pr.dataset.sig !== sig) { pr.innerHTML = `${icon(p.ic, 'ic')}<span></span>`; pr.lastElementChild.textContent = p.label; pr.dataset.sig = sig; }
  pr.dataset.act = p.act; pr.title = p.hint;
  pr.disabled = !!pend && !pend.ok;
}

function updateQuick() {
  if (!S) return;
  updatePrimary();
  const dk = $('[data-q="dock"]');
  if (dk) {
    const home = ['charging', 'docked'].includes(S.activity), going = S.activity === 'returning';
    dk.disabled = home || going;
    dk.title = home ? 'Robot zaten istasyonda' : going ? 'Robot istasyona dönüyor' : 'Şarj istasyonuna gönderir';
  }
  const live = ['cleaning', 'paused', 'returning'].includes(S.activity);
  const setText = (sel, v) => { const el = $(sel); if (el) el.textContent = v; };
  setText('#mTitle', live ? 'Bu temizlik' : 'Son temizlik');
  // Robotun kendi clean_area DP'si çok düşük bildiriyor (2 dk için 0,2 m²); kayıttan ölçülen kapsama varsa onu göster.
  const rec = live ? null : floorClean?.area;
  const area_ = rec ? `≈${rec.toFixed(1).replace('.', ',')} m²`
    : S.clean_area_m2 == null ? '—' : `${String(S.clean_area_m2).replace('.', ',')} m²`;
  setText('#mSummary', `${fmtDuration(S.clean_time_min)} · ${area_}`);
  const sum = $('#mSummary'); if (sum) sum.title = rec ? 'Bulut temizlik kaydındaki rotadan ölçüldü (robotun 17 cm gövde yarıçapıyla)' : '';
  const mark = (id, val) => document.querySelectorAll(`[data-seg="${id}"] button`).forEach((b) => { const on = b.dataset.v === val; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
  mark('suction', S.suction); mark('water', S.water_level); mark('mode', S.mode);
  area.render();
  const sw = $('[data-sw="dnd"]'); if (sw) { const on = !!S.dps?.switch_disturb; sw.classList.toggle('on', on); sw.setAttribute('aria-checked', String(on)); }
  const rg = $('[data-range="volume"]');
  if (rg && document.activeElement !== rg && S.volume != null) { rg.value = S.volume; $('#volVal').textContent = S.volume; }
}

$('#quick').addEventListener('click', (e) => {
  const q = e.target.closest('[data-q]');
  if (q) {
    const id = q.dataset.q;
    const pLabel = { start: 'Başlat', pause: 'Duraklat', resume: 'Devam' }[q.dataset.act] || 'Başlat';
    const map = { primary: [pLabel, () => command(q.dataset.act || 'start')], start: ['Başlat', () => command(q.dataset.act || 'start')], pause: ['Duraklat', () => command('pause')],
      dock: ['İstasyona dön', () => command('dock')], locate: ['Bul', () => command('locate')],
      stop: ['Durdur', () => command('stop')] };
    if (id === 'primary' && q.dataset.act === 'area') { area.request(); return; }
    const [label, fn] = map[id];
    if (id === 'stop' && !confirm('Bu cihazda “Durdur” temizliği duraklatır (tam iptal etmez). Devam edilsin mi?')) return;
    run(q, label, async () => { const r = await fn(); await refreshSoon(); return r; });
    return;
  }
  const b = e.target.closest('[data-seg] button');
  if (b) {
    const id = b.parentElement.dataset.seg;
    const label = FIELD_LABEL[{ suction: 'suction', water: 'water', mode: 'mode' }[id]], act = FIELD_ACTION[id];
    run(b.parentElement, label, async () => { await command(act, b.dataset.v); await refreshSoon(); });
    return;
  }
  const sw = e.target.closest('[data-sw]');
  if (sw) run(sw, 'Rahatsız etme', async () => { await setDp('switch_disturb', !sw.classList.contains('on')); await refreshSoon(); });
});
$('#quick').addEventListener('input', (e) => { if (e.target.dataset.range) $('#volVal').textContent = e.target.value; });
$('#quick').addEventListener('change', (e) => {
  if (e.target.dataset.range === 'volume') run(e.target, 'Ses', () => command('volume', +e.target.value));
});

let watcher;
const refreshSoon = async () => { try { await watcher.refresh(); } catch (_) {} };

$('#btnSettings').onclick = () => { if (!bridge({ type: 'openSettings' })) window.open('settings.html', '_blank'); };
$('#btnPanel').onclick = () => openUrl('/');
$('#btnMap').onclick = () => { if (!bridge({ type: 'openMap' })) window.open('map.html', '_blank'); };
$('#btnRefresh').onclick = (e) => run(e.currentTarget, 'Yenile', async () => { await api('/api/refresh', {}); await refreshSoon(); });

// ---- 3B oda ----
const camMark = (k) => { $('#camIso').setAttribute('aria-checked', String(k !== 'top')); $('#camTop').setAttribute('aria-checked', String(k === 'top')); };
const toggleBtn = (el, fn) => { el.onclick = () => { const on = el.getAttribute('aria-pressed') !== 'true'; el.setAttribute('aria-pressed', String(on)); fn(on); }; };
// 3B sahnenin sol altında: son kayıtlı temizliğin gerçekten süpürdüğü alan
function showCleanBadge(F) {
  const el = $('#cleanBadge'); if (!el) return;
  const c = F?.clean;
  floorClean = c?.area ? c : null;
  updateQuick();
  if (!c?.area) { el.hidden = true; return; }
  el.textContent = `Son temizlik · ${c.area.toFixed(1).replace('.', ',')} m²`;
  el.hidden = false;
}
function showStats(F) {
  const st = F?.stats, el = $('#statsHud'); if (!el) return; if (!st) { el.hidden = true; return; }
  const n = (v) => Number(v).toLocaleString('tr-TR');
  let floor = 0; if (F.cells) { const c = Uint8Array.from(atob(F.cells), (ch) => ch.charCodeAt(0)); for (const b of c) if ((b & 3) === 1) floor++; floor *= (F.res || 0.05) ** 2; }
  const parts = [`${F.rooms?.length ?? 0} oda`, floor ? `${Math.round(floor)} m² zemin` : null, `${n(st.count)} temizlik`,
    Number.isFinite(+st.last?.CleanArea) ? `son ${st.last.CleanArea} m²` : null, `toplam ${n(Math.round((st.time || 0) / 3600))} sa`];
  el.textContent = parts.filter(Boolean).join(' · ');
  el.hidden = false;
}
// oda seçici (birden fazla LIDAR odası varsa): seçim hatırlanır; modeli olmayan oda taslak olarak gösterilir
function buildRoomMenu(cur, list) {
  const sel = $('#roomPick'), many = list.length > 1;
  sel.hidden = $('#roomSep').hidden = !many;
  if (!many) return;
  sel.innerHTML = list.map((r) => `<option value="${r.key}">${r.name.replace(/[<>&]/g, '')}${r.draft ? ' (taslak)' : ''}</option>`).join('');
  sel.value = cur.key;
  sel.onchange = () => { localStorage.setItem('robobar.room', sel.value); room?.setRoom(sel.value); };
}

async function initRoom() {
  try {
    const m = await import('./room.js');
    room = m.createRoom($('#stage'), {
      autoRotate: prefs.autoRotate, lighting: prefs.lighting,
      room: new URLSearchParams(location.search).get('room') || localStorage.getItem('robobar.room') || null,
      onRoom: (cur, list) => buildRoomMenu(cur, list),
      onBlocks: (b) => area.onBlocks(b), onFloor: (F) => { showStats(F); showCleanBadge(F); },
      onReady: () => { if (location.search.includes('selfcheck')) room.selfCheck(); },
    });
    $('#stageLoading').remove();
    $('#camIso').onclick = () => { room.setView('iso'); camMark('iso'); };
    $('#camReset').onclick = () => { room.resetView(); camMark('iso'); };
    $('#camTop').onclick = () => { room.setView('top'); camMark('top'); };
    toggleBtn($('#tRoute'), (on) => room.setRouteVisible(on));
    toggleBtn($('#tLabels'), (on) => room.setLabelsVisible(on));
    if (S) room.setActivity(S.activity);
    window.__room = room;
  } catch (e) {
    console.error(e);
    $('#stageLoading').textContent = '3B oda yüklenemedi: ' + e.message;
  }
}

window.addEventListener('storage', (e) => {
  if (e.key === 'robobar.setup') return location.reload();   // Ayarlar'dan yeni hesap/cihaz kaydedildi
  if (e.key === 'robobar.prefs') { prefs = loadPrefs(); buildQuick(); room?.setAutoRotate(prefs.autoRotate); room?.setLighting(prefs.lighting); }
});
window.addEventListener('robobar-show', () => { prefs = loadPrefs(); buildQuick(); room?.setAutoRotate(prefs.autoRotate); room?.setVisible(true); shown = true; pollLive(); if (Date.now() - floorAt > 120000) { floorAt = Date.now(); room?.reloadFloor(); } });
let floorAt = Date.now();
// yeni harita (sunucu yeniden kurdu): duvarlar ve blok ızgarası eşleşsin diye popover yenilenir.
// ?peek=1: Harita penceresi canlılık sinyali sayılmaz; seçim/iş sürerken ertelenir.
let mapVer = null;
async function checkMapVersion() {
  try {
    const j = await api('/api/mapedit/live?peek=1', undefined, { timeout: 8000 });
    if (mapVer === null) { mapVer = j.version; return; }
    if (j.version !== mapVer && !(area.state.blk?.count) && !area.state.busy && !area.state.confirm) location.reload();
  } catch (_) { /* sunucu yoksa sessiz */ }
}
setInterval(() => { if (shown && !document.hidden) checkMapVersion(); }, 60000);
checkMapVersion();
window.addEventListener('robobar-show', checkMapVersion);
// Ctrl/Cmd+Z: blok seçimini geri al
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !/INPUT|SELECT|TEXTAREA/.test(e.target.tagName) && area.state.mode === 'blocks') { e.preventDefault(); room?.undoBlocks(); }
});
window.addEventListener('robobar-hide', () => { room?.setVisible(false); shown = false; stopLive(); stopMove(); });

// ---- Canlı konum ----
// Tek zamanlayıcı zinciri. Etkin (temizlik/dönüş) sırasında ~2,5 sn, diğer zamanlarda ~15 sn; popover gizliyken
// hiç zamanlayıcı yok (robobar-show / görünürlük değişince yeniden başlar).
let lastAct = null, shown = true, liveTimer = 0, liveGen = 0, liveSeen = 0, liveAge = null, badgeInt = 0;
const LIVE_ACTIVE = ['cleaning', 'returning'];
const LIVE_MS_ACTIVE = 2500;   // temizlik/dönüşte robot konumu ~2,5 sn'de bir (sunucu önbelleği de 2,5 sn)
const isActive = () => shown && !document.hidden;
function setBadge(kind, text) {
  const b = $('#liveBadge'); if (!b) return;
  b.hidden = !kind; b.className = 'live-badge ' + (kind || ''); b.textContent = text || '';
}
function badgeTick() {
  if (liveAge == null) return;
  const s = Math.round(liveAge + (Date.now() - liveSeen) / 1000);
  setBadge('on', `● Canlı · ${s < 3 ? 'şimdi' : s + ' sn önce'}`);
}
function stopLive() { clearTimeout(liveTimer); liveTimer = 0; liveGen++; clearInterval(badgeInt); badgeInt = 0; }
async function pollLive() {
  stopLive();
  if (!isActive()) return;
  const gen = liveGen;
  badgeInt = setInterval(badgeTick, 1000);
  const act = S?.activity;
  try {
    const d = await api('/api/live/pose');
    if (gen !== liveGen) return;   // başka bir zincir başladı / durdu
    if (d && d.x != null && !d.stale) {
      room?.setLive(d); liveSeen = Date.now(); liveAge = d.age_s ?? 0; badgeTick();
    } else {
      room?.setLive(null); liveAge = null;
      setBadge(['cleaning', 'returning', 'paused'].includes(act) ? 'off' : '', 'Canlı konum yok — tahmini');
    }
  } catch (_) {
    if (gen !== liveGen) return;
    room?.setLive(null); liveAge = null;
    setBadge(['cleaning', 'returning', 'paused'].includes(act) ? 'off' : '', 'Canlı konum yok — tahmini');
  }
  if (gen === liveGen && isActive()) liveTimer = setTimeout(pollLive, LIVE_ACTIVE.includes(S?.activity) ? LIVE_MS_ACTIVE : 15000);
}
document.addEventListener('visibilitychange', () => { if (document.hidden) stopLive(); else pollLive(); });
document.addEventListener('contextmenu', (e) => e.preventDefault());

buildQuick();
watcher = watchState(render, offline);
initRoom();
pollLive();
