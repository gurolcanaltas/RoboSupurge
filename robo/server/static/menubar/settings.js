import { $, $$, api, command, setDp, toast, run, bridge, openUrl, loadPrefs, savePrefs, QUICK, DEFAULT_QUICK, FIELD_ACTION, FIELD_LABEL, fieldOptions, bindPad, enumRange, valueLabel, statusLabel, watchState, icon } from './common.js';
import { initMapCloud } from './mapcloud.js';

let S = null;
const prefs = loadPrefs();

// simgeler: data-ic="ad" olan öğelerin başına SVG
$$('[data-ic]').forEach((el) => el.insertAdjacentHTML('afterbegin', icon(el.dataset.ic)));

// ---- yan menü ----
$('#side').addEventListener('click', (e) => {
  const b = e.target.closest('[data-s]'); if (!b) return;
  $$('#side button').forEach((x) => x.classList.toggle('on', x === b));
  $$('.sec').forEach((x) => x.classList.toggle('on', x.id === 's-' + b.dataset.s));
});

// ---- onay penceresi ----
function confirmBox(title, text, { ok = 'Onayla', danger = true, type = null } = {}) {
  return new Promise((res) => {
    const m = document.createElement('div'); m.className = 'modal';
    m.innerHTML = `<div class="box"><h3></h3><p></p>${type ? '<input class="btn" style="width:100%;margin-bottom:14px;-webkit-user-select:text;user-select:text" id="cf">' : ''}<div class="acts"><button class="btn" data-x="0">Vazgeç</button><button class="btn ${danger ? 'danger' : 'red'}" data-x="1">${ok}</button></div></div>`;
    m.querySelector('h3').textContent = title; m.querySelector('p').textContent = text;
    const okb = m.querySelector('[data-x="1"]'); if (type) { okb.disabled = true; okb.style.opacity = .4; m.querySelector('#cf').placeholder = `"${type}" yazın`; m.querySelector('#cf').oninput = (e) => { const v = e.target.value.trim().toUpperCase() === type; okb.disabled = !v; okb.style.opacity = v ? 1 : .4; }; }
    m.onclick = (e) => { const x = e.target.dataset?.x; if (x !== undefined || e.target === m) { m.remove(); res(x === '1'); } };
    document.body.appendChild(m);
  });
}

// ---- Hızlı panel ----
function savePref() { savePrefs(prefs); }
function renderQuick() {
  const all = [...prefs.quick, ...Object.keys(QUICK).filter((k) => !prefs.quick.includes(k))];
  const box = $('#qlist'); box.innerHTML = '';
  all.forEach((id) => {
    const on = prefs.quick.includes(id), row = document.createElement('div');
    row.className = 'row'; row.draggable = on; row.dataset.id = id;
    row.innerHTML = `<span class="handle">⋮⋮</span><input type="checkbox" ${on ? 'checked' : ''}><span class="grow"><b>${QUICK[id].label}</b><small>${QUICK[id].desc}</small></span><span class="arrows"><button data-d="-1">↑</button><button data-d="1">↓</button></span>`;
    box.appendChild(row);
  });
}
$('#qlist').addEventListener('change', (e) => {
  const id = e.target.closest('.row').dataset.id;
  if (e.target.checked) prefs.quick.push(id); else prefs.quick = prefs.quick.filter((x) => x !== id);
  savePref(); renderQuick(); toast('Kaydedildi');
});
$('#qlist').addEventListener('click', (e) => {
  const b = e.target.closest('[data-d]'); if (!b) return;
  const id = b.closest('.row').dataset.id, i = prefs.quick.indexOf(id); if (i < 0) return;
  const j = i + +b.dataset.d; if (j < 0 || j >= prefs.quick.length) return;
  [prefs.quick[i], prefs.quick[j]] = [prefs.quick[j], prefs.quick[i]];
  savePref(); renderQuick(); toast('Kaydedildi');
});
let dragId = null;
$('#qlist').addEventListener('dragstart', (e) => { const r = e.target.closest('.row'); if (!r) return; dragId = r.dataset.id; r.classList.add('drag'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragId); });
$('#qlist').addEventListener('dragover', (e) => { e.preventDefault(); $$('#qlist .row').forEach((r) => r.classList.remove('over')); e.target.closest('.row')?.classList.add('over'); });
$('#qlist').addEventListener('dragend', () => { $$('#qlist .row').forEach((r) => r.classList.remove('over', 'drag')); });
$('#qlist').addEventListener('drop', (e) => {
  e.preventDefault(); const t = e.target.closest('.row'); if (!t || !dragId || t.dataset.id === dragId) return;
  const ti = prefs.quick.indexOf(t.dataset.id); if (ti < 0) return;
  prefs.quick = prefs.quick.filter((x) => x !== dragId); prefs.quick.splice(prefs.quick.indexOf(t.dataset.id), 0, dragId);
  savePref(); renderQuick(); toast('Kaydedildi');
});
$('#autoRotate').checked = prefs.autoRotate;
$('#autoRotate').onchange = (e) => { prefs.autoRotate = e.target.checked; savePref(); toast('Kaydedildi'); };
$('#lighting').value = prefs.lighting || 'evening';
$('#lighting').onchange = (e) => { prefs.lighting = e.target.value; savePref(); toast('Kaydedildi'); };
$('#qreset').onclick = () => { prefs.quick = DEFAULT_QUICK.slice(); savePref(); renderQuick(); toast('Varsayılana dönüldü'); };

// ---- Temizlik ----
const segs = { segMode: ['mode'], segSuction: ['suction'], segWater: ['water'] };
let segSig = '';
const markSegs = () => { if (!S) return; const m = (id, v) => $$('#' + id + ' button').forEach((b) => b.classList.toggle('on', b.dataset.v === v)); m('segMode', S.mode); m('segSuction', S.suction); m('segWater', S.water_level); };
function buildSegs() {   // seçenekler cihaz şemasından (Türkçe etiketlerle); şemada olmayan ayar gizlenir
  const sig = JSON.stringify(Object.values(segs).map(([f]) => fieldOptions(S, f)));
  if (sig === segSig) return; segSig = sig;
  for (const [id, [field]] of Object.entries(segs)) {
    const opts = fieldOptions(S, field);
    $('#' + id).innerHTML = opts.map(([v, l]) => `<button data-v="${v}">${l}</button>`).join('');
    $('#' + id).closest('.row').hidden = !opts.length;
  }
  markSegs();
}
$('#s-clean').addEventListener('click', async (e) => {
  const b = e.target.closest('.seg button');
  if (b) { const [field] = segs[b.parentElement.id]; await run(b.parentElement, FIELD_LABEL[field], () => command(FIELD_ACTION[field], b.dataset.v)); return refresh(); }
  const c = e.target.closest('[data-cmd]');
  if (c) {
    if (c.dataset.cmd === 'stop' && !(await confirmBox('Temizlik duraklatılsın mı?', 'Bu cihazda “Durdur” komutu temizliği duraklatır; tam iptal etmez. Devam için “Devam” kullanın.', { ok: 'Duraklat' }))) return;
    await run(c, c.textContent.trim(), () => command(c.dataset.cmd)); refresh();
  }
});

// ---- Manuel kontrol (basılı tut: yön her ~300 ms tekrarlanır; bırakma/sekme gizleme/odak kaybı: stop) ----
bindPad($('#s-manual'));
document.addEventListener('contextmenu', (e) => e.preventDefault());

// ---- Ses & Rahatsız etme ----
$('#vol').oninput = (e) => { $('#volv').textContent = e.target.value; };
$('#vol').onchange = (e) => run(e.target, 'Ses seviyesi', () => command('volume', +e.target.value));
$('#dnd').onclick = async (e) => { const el = e.currentTarget; await run(el, 'Rahatsız etme', () => setDp('switch_disturb', !el.classList.contains('on'))); refresh(); };
$('#s-sound').addEventListener('click', (e) => { const c = e.target.closest('[data-cmd]'); if (c) run(c, 'Bul', () => command(c.dataset.cmd)); });

// ---- Bakım ----
const CONS = [['edge_brush', 'Yan fırça', 'reset_edge_brush', 12000], ['roll_brush', 'Ana fırça', 'reset_roll_brush', 18000], ['filter', 'Filtre', 'reset_filter', 9000]];
function renderConsum() {
  $('#consum').innerHTML = CONS.map(([code, name, reset, max]) => {
    const used = S?.dps?.[code]; const pct = used == null ? null : Math.max(0, Math.min(100, Math.round(100 * (1 - used / max))));
    const color = pct == null ? '' : pct < 15 ? 'var(--err)' : pct < 40 ? 'var(--warn)' : 'var(--ok)';
    return `<div class="row"><label>${name}</label><div class="bar"><b style="width:${pct ?? 0}%;background:${color}"></b></div><span class="val" style="width:150px">${pct == null ? '—' : `%${pct} · ${Math.round((max - used) / 60)} sa kaldı`}</span><button class="btn" data-reset="${reset}" data-name="${name}">Sıfırla</button></div>`;
  }).join('');
}
$('#consum').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-reset]'); if (!b) return;
  if (!(await confirmBox(`${b.dataset.name} sayacı sıfırlansın mı?`, 'Yalnızca parçayı yenilediyseniz sıfırlayın. Sayaç %100\'e döner.', { ok: 'Sıfırla' }))) return;
  await run(b, b.dataset.name + ' sıfırlama', () => setDp(b.dataset.reset, true)); refresh();
});

// ---- Harita ----
$('#s-map').addEventListener('click', async (e) => {
  const r = e.target.closest('[data-req]');
  if (r) return run(r, 'Harita isteği', () => setDp('request', r.dataset.req));
});
$('#openMap').onclick = () => { if (!bridge({ type: 'openMap' })) window.open('map.html', '_blank'); };
$('#resetMap').onclick = async (e) => {
  const btn = e.currentTarget;
  if (!(await confirmBox('Haritayı sıfırlamak istiyor musunuz?', 'Robot üzerindeki TÜM kayıtlı harita, oda ve yasak bölge verileri silinir. Robot yeniden harita çıkarmak zorunda kalır.', { ok: 'Devam' }))) return;
  if (!(await confirmBox('SON UYARI: Bu işlem geri alınamaz', 'Haritayı gerçekten silmek için aşağıdaki kutuya SIFIRLA yazın.', { ok: 'Haritayı sil', type: 'SIFIRLA' }))) return;
  run(btn, 'Harita sıfırlama', () => setDp('reset_map', true));
};
initMapCloud();

const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// ---- Cihaz: durum + tam DP düzenleyici (panel A app.js:185-250; yıkıcı kodlar onaylı) ----
const DESTRUCTIVE = (code) => /^reset_/.test(code) || code === 'request';
function renderDevice() {
  if (!S) return;
  const kv = [['Cihaz', S.device?.name || '—'], ['Durum', S.activity_label || S.activity], ['Cihaz durumu', statusLabel(S.status)], ['Bağlantı', S.configured === false ? 'Kurulum gerekli' : S.connected ? 'Bağlı' : 'Çevrimdışı'], ['Yol', S.via === 'cloud' ? 'Bulut' : S.via ? 'LAN' : '—'],
    ['Pil', S.battery != null ? S.battery + '%' : '—'], ['Mod', S.mode != null ? valueLabel(S.mode) : '—'], ['Hata', S.error || 'Yok'], ['Arıza (fault)', String(S.dps?.fault ?? '—')]];
  $('#devinfo').innerHTML = kv.map(([k, v]) => `<span>${esc(k)}</span><span>${esc(v)}</span>`).join('');
  renderDps();
}
async function sendDp(code, value, undo) {
  if (DESTRUCTIVE(code)) {
    const ok = code === 'reset_map'
      ? (await confirmBox('Haritayı sıfırlamak istiyor musunuz?', 'Robot üzerindeki TÜM kayıtlı harita, oda ve yasak bölge verileri silinir.', { ok: 'Devam' })) &&
        (await confirmBox('SON UYARI: Bu işlem geri alınamaz', 'Haritayı gerçekten silmek için SIFIRLA yazın.', { ok: 'Haritayı sil', type: 'SIFIRLA' }))
      : await confirmBox(`${code} komutu gönderilsin mi?`, 'Bu veri noktası robotta geri alınamayan bir işlem tetikleyebilir (sayaç sıfırlama, harita isteği vb.).', { ok: 'Gönder' });
    if (!ok) { undo?.(); return false; }
  }
  const r = await run(null, `${code} = ${JSON.stringify(value)}`, () => setDp(code, value));
  if (r === undefined) { undo?.(); refresh(); return false; }
  refresh(); return true;
}
let dpSig = '';
function dpControl(code, fn, value, writable) {
  const box = document.createElement('span'); box.className = 'ctl';
  if (!writable) { box.textContent = typeof value === 'object' ? JSON.stringify(value) : String(value); return box; }
  const dis = !S.configured;
  if (fn && /bool/i.test(fn.type)) {
    const i = document.createElement('input'); i.type = 'checkbox'; i.checked = value === true; i.disabled = dis;
    i.addEventListener('change', () => sendDp(code, i.checked, () => { i.checked = !i.checked; })); box.appendChild(i);
  } else if (fn && /enum/i.test(fn.type)) {
    const sel = document.createElement('select'); sel.disabled = dis;
    for (const o of enumRange(fn)) { const op = document.createElement('option'); op.value = o; op.textContent = valueLabel(o); op.selected = String(value) === o; sel.appendChild(op); }
    let prev = String(value);
    sel.addEventListener('change', async () => { if (await sendDp(code, sel.value, () => { sel.value = prev; })) prev = sel.value; }); box.appendChild(sel);
  } else {
    const i = document.createElement('input'); i.type = fn && /int/i.test(fn.type) ? 'number' : 'text'; i.value = value == null ? '' : String(value); i.disabled = dis;
    const b = document.createElement('button'); b.className = 'btn'; b.textContent = 'Gönder'; b.disabled = dis;
    b.addEventListener('click', () => { let v = i.value; if (i.type === 'number') v = Number(v); else if (v === 'true' || v === 'false') v = v === 'true'; sendDp(code, v); });
    box.append(i, b);
  }
  return box;
}
function renderDps() {
  const wrap = $('#dpList'), raw = S.dps || {};
  const codes = Object.keys(raw).sort((a, b) => a.length - b.length || a.localeCompare(b));
  const fns = S.schema?.functions || [], all = [...fns, ...(S.schema?.status || [])];
  const sig = JSON.stringify([codes, fns.map((f) => f.code), S.configured]);
  const typing = wrap.contains(document.activeElement);
  if (sig !== dpSig && !typing) {
    dpSig = sig; wrap.innerHTML = '';
    if (!codes.length) { wrap.innerHTML = '<div class="dpr"><span class="meta">Henüz veri yok.</span></div>'; return; }
    for (const code of codes) {
      const fn = all.find((f) => f.code === code), writable = fns.some((f) => f.code === code);
      const row = document.createElement('div'); row.className = 'dpr'; row.dataset.code = code;
      const info = document.createElement('div'); info.innerHTML = `<div class="code">${esc(code)}</div><div class="meta">${fn ? esc(fn.type + (fn.name ? ' · ' + fn.name : '')) : 'şemada yok'}${writable ? '' : ' · salt okunur'}</div>`;
      row.append(info, dpControl(code, fn, raw[code], writable)); wrap.appendChild(row);
    }
    return;
  }
  // yapı aynı: değerleri yerinde güncelle (odaktaki denetime dokunma)
  for (const row of wrap.querySelectorAll('.dpr[data-code]')) {
    const code = row.dataset.code, v = raw[code], ctl = row.querySelector('.ctl'), el = ctl.firstElementChild;
    if (!el) { ctl.textContent = typeof v === 'object' ? JSON.stringify(v) : String(v); continue; }
    if (el === document.activeElement) continue;
    if (el.tagName === 'INPUT' && el.type === 'checkbox') el.checked = v === true;
    else if (el.tagName === 'SELECT') el.value = String(v);
    else if (el.tagName === 'INPUT') el.value = v == null ? '' : String(v);
  }
}
$('#openPanel').onclick = () => openUrl('/');
$('#closeWin').onclick = () => { if (!bridge({ type: 'closeSettings' })) window.close(); };
$('#quitApp').onclick = async () => { if (await confirmBox('RoboBar kapatılsın mı?', 'Menü çubuğu uygulaması sonlanır.', { ok: 'Çık', danger: false })) bridge({ type: 'quit' }); };
$('#srv').textContent = location.origin;

// ---- Tuya hesabı ----
function openSection(name) { $(`#side [data-s="${name}"]`).click(); }
let acct = null;
function fillAccount(a) {
  acct = a;
  if (!a.editable) { $('#acStatus').textContent = 'Anahtarlar yalnızca sunucunun çalıştığı bilgisayardan girilebilir.'; $$('#acctForm input, #acctForm select, #acctForm button').forEach((el) => { el.disabled = true; }); return; }
  $('#acRegion').innerHTML = a.regions.map((r) => `<option value="${esc(r)}">${esc(r)}</option>`).join('');
  $('#acRegion').value = a.region; $('#acId').value = a.access_id; $('#acDevice').value = a.device_id; $('#acIp').value = a.ip;
  $('#acSecret').value = ''; $('#acSecret').placeholder = a.has_secret ? 'kayıtlı — değiştirmek için yazın' : '';
  $('#acStatus').textContent = a.configured ? `Bağlı cihaz: ${a.device_name}` : 'Henüz bağlı değil';
}
async function loadAccount() {
  try {
    const a = await api('/api/setup');
    fillAccount(a);
    if (a.configured === false || location.hash === '#account') openSection('account');
  } catch (e) { $('#acStatus').textContent = 'Bu bölüm için sunucuyu yeniden başlatın (' + e.message + ')'; }
}
$('#acctForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = { access_id: $('#acId').value.trim(), access_secret: $('#acSecret').value.trim(), region: $('#acRegion').value, device_id: $('#acDevice').value.trim(), ip: $('#acIp').value.trim() };
  if (acct?.device_id && body.device_id !== acct.device_id) {
    if (!(await confirmBox('Başka bir cihaza mı geçiyorsunuz?', 'Mevcut cihazın haritaları ve bölgeleri silinmez, data/archive klasörüne taşınır. Harita yeni cihaz için baştan kurulur.', { ok: 'Geç', danger: false }))) return;
    if (body.ip === (acct.ip || '')) body.ip = '';   // eski cihazın IP'si yenisine taşınmasın
  }
  const btn = $('#acSave'); btn.disabled = true; $('#acStatus').textContent = 'Tuya’ya bağlanılıyor…';
  try {
    const a = await api('/api/setup', body, { timeout: 60000 });
    fillAccount(a);
    localStorage.setItem('robobar.setup', String(Date.now()));   // açık popover yeni cihazla yeniden yüklensin
    $('#acStatus').textContent = `Bağlandı: ${a.device_name}. Harita arka planda hazırlanıyor.` + (a.ip ? '' : ' Robot yerel ağda bulunamadı; komutlar bulut üzerinden gider.');
  } catch (err) { $('#acStatus').textContent = err.message; } finally { btn.disabled = false; }
});
loadAccount();

// ---- durum ----
function render(s) {
  S = s;
  buildSegs(); markSegs();
  if (document.activeElement !== $('#vol') && s.volume != null) { $('#vol').value = s.volume; $('#volv').textContent = s.volume; }
  $('#dnd').classList.toggle('on', !!s.dps?.switch_disturb);
  renderConsum(); renderDevice();
}
const w = watchState(render, () => toast('Sunucuya ulaşılamıyor', true));
const refresh = async () => { try { await w.refresh(); } catch (_) {} };
renderQuick(); renderConsum();
