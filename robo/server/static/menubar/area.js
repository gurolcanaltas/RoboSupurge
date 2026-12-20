// "Alan temizliği": tüm ev / oda / çizilen bölgeler. 3B sahneyle (room.js) birlikte çalışır.
import { $, api, command, toast, fieldOptions, icon } from './common.js';
import * as BL from './blocks.js';
import { roomLabel } from './registry.js';

// Oda adları kişisel kayıttan (registry.js) gelir; kaydı olmayan kullanıcıda "Oda N".
export { roomLabel };
const SUCTION_OPTS = [['gentle', 'Sessiz'], ['normal', 'Normal'], ['strong', 'Güçlü']];
const BSIZES = [[0.25, '25 cm'], [0.5, '50 cm'], [1, '1 m']];
const fmt = (v) => v.toFixed(1).replace('.', ',');

export function areaHtml(collapsed) {
  return `<div class="card area${collapsed ? ' collapsed' : ''}" id="area">
  <div class="area-h" data-a="toggle" role="button" tabindex="0" aria-controls="areaBody"><b>Alan temizliği</b><span class="sum" id="areaSum">Tüm ev</span>${icon('chevron', 'i chev')}</div>
  <div class="area-b" id="areaBody">
    <div class="seg" data-aseg="mode"><button data-v="all">Tüm ev</button><button data-v="room">Oda</button><button data-v="blocks">Kare seç</button></div>
    <div class="area-pick" id="areaRooms" hidden></div>
    <div class="area-blocks" id="areaBlocks" hidden>
      <div class="area-opts"><label>Kare</label><div class="seg" data-aseg="bsize">${BSIZES.map(([v, l]) => `<button data-v="${v}">${l}</button>`).join('')}</div></div>
      <div class="area-pick"><select id="blkRoom" aria-label="Oda"></select><button class="chip" data-blk="room">Odayı seç</button><button class="chip" data-blk="undo">Geri al</button><button class="chip" data-blk="clear">Temizle</button></div>
      <div class="hint" id="blkSum">Haritada dokunun ya da sürükleyin; seçili kareden başlarsanız siler.</div>
    </div>
    <div class="area-opts two">
      <div class="opt" id="optPasses"><label>Geçiş</label><div class="seg" data-aseg="passes"><button data-v="1">1</button><button data-v="2">2</button><button data-v="3">3</button></div></div>
      <div class="opt"><label>Emiş</label><div class="seg" data-aseg="suction">${SUCTION_OPTS.map(([v, l]) => `<button data-v="${v}">${l}</button>`).join('')}</div></div>
    </div>
    <div class="area-confirm" id="areaConfirm" hidden></div>
    <p class="hint" id="areaAllHint">Yukarıdaki düğme tüm evi temizler. Belirli bir yer için Oda ya da Kare seçin; düğme seçiminize göre değişir.</p>
    <button class="qbtn accent wide" id="areaGo" disabled>Seçili alanı temizle</button>
  </div>
</div>`;
}

export function createArea({ getRoom, getState, refresh, onChange }) {
  const st = { mode: 'all', roomId: null, passes: 1, suction: null, collapsed: false, rooms: [], confirm: false, bsize: 0.5, blk: { ready: false, count: 0, area: 0, rects: [], canUndo: false, rooms: [] }, fit: null };
  let loadedRooms = false;
  const pct = (r) => `%${Math.round(r.coverage * 100)}`;

  async function loadRooms() {
    if (loadedRooms) return; loadedRooms = true;
    st.roomsError = null;
    try { st.rooms = (await api('/api/clean/rooms')).rooms; }
    catch (e) { loadedRooms = false; st.roomsError = e.message; console.warn('oda listesi alınamadı', e.message); }
    render();
  }

  const offline = () => { const s = getState(); return !s || s.connected === false || document.getElementById('app')?.classList.contains('offline'); };
  // Kare seçimi -> robot bölgeleri: 300 mm alt sınırına genişlet, en çok 6 dikdörtgen
  function blockFit() {
    const b = st.blk;
    if (!b.ready) return { error: 'Harita yükleniyor…', rects: [] };
    if (!b.count) return { rects: [], expanded: 0 };
    if (b.rects.length > BL.MAX_RECTS) return { error: `Seçim ${b.rects.length} dikdörtgene bölünüyor; en fazla ${BL.MAX_RECTS}. Daha büyük kare ya da daha düzenli seçim kullanın`, rects: b.rects };
    return BL.expandMin(b.rects, b.floor);
  }
  function selection() {
    if (st.mode === 'blocks') { const f = blockFit(); return { fit: f, area: st.blk.area, label: `${st.blk.count} kare` }; }
    if (st.mode === 'room') { const r = st.rooms.find((x) => x.id === st.roomId); return r ? { room: r, area: r.area_m2, label: roomLabel(r.id) } : null; }
    return { all: true, area: null, label: 'Tüm ev' };
  }

  function render() {
    const root = $('#area'); if (!root) return;
    root.classList.toggle('collapsed', st.collapsed);
    root.querySelector('.area-h').setAttribute('aria-expanded', String(!st.collapsed));
    const s = getState(), sel = selection();
    st.suction ??= s?.suction ?? 'normal';
    const sopts = fieldOptions(s, 'suction');
    const sbox = root.querySelector('[data-aseg="suction"]');
    const sig = JSON.stringify(sopts);
    if (sbox.dataset.sig !== sig) { sbox.dataset.sig = sig; sbox.innerHTML = (sopts.length ? sopts : SUCTION_OPTS).map(([v, l]) => `<button data-v="${v}">${l}</button>`).join(''); }
    for (const k of ['mode', 'passes', 'suction', 'bsize']) root.querySelectorAll(`[data-aseg="${k}"] button`).forEach((b) => b.classList.toggle('on', b.dataset.v === String(st[k])));
    root.querySelector('[data-aseg="passes"]').style.opacity = st.mode === 'all' ? 0.4 : 1;
    // oda çipleri
    const rb = $('#areaRooms'); rb.hidden = st.mode !== 'room';
    rb.innerHTML = st.rooms.length
      ? st.rooms.map((r) => `<button class="chip${r.id === st.roomId ? ' on' : ''}" data-room="${r.id}" title="≈ ${pct(r)} kapsama (${r.zones_mm.length} dikdörtgen)">${roomLabel(r.id)}<small>${fmt(r.area_m2)} m²</small></button>`).join('')
      : st.roomsError ? `<span class="hint">Odalar alınamadı: ${st.roomsError.replace(/[<>&]/g, '')}</span><button class="chip" data-retry>Tekrar dene</button>`
      : '<span class="hint">Odalar yükleniyor…</span>';
    // kare seçimi
    const bk = $('#areaBlocks'); bk.hidden = st.mode !== 'blocks';
    if (st.mode === 'blocks') {
      const b = st.blk, rsel = $('#blkRoom'), cur = rsel.value;
      const html = b.rooms.map((r) => `<option value="${r.id}">${roomLabel(r.id)}</option>`).join('');
      if (rsel.dataset.h !== html) { rsel.dataset.h = html; rsel.innerHTML = html; if ([...rsel.options].some((o) => o.value === cur)) rsel.value = cur; }
      bk.querySelector('[data-blk="room"]').disabled = !b.ready || !b.rooms.length;
      bk.querySelector('[data-blk="undo"]').disabled = !b.canUndo;
      bk.querySelector('[data-blk="clear"]').disabled = !b.count;
      const k = sel.fit?.rects.length ?? 0;
      $('#blkSum').innerHTML = !b.ready ? 'Harita yükleniyor…'
        : `<b>${b.count} kare · ${fmt(b.area)} m² · ${b.rects.length} bölge</b>${sel.fit?.error ? `<br><span style="color:var(--warn)">${sel.fit.error}</span>` : sel.fit?.expanded ? `<br>${sel.fit.expanded} küçük bölge 30 cm'ye genişletilecek` : ''}`
          + (b.count ? '' : '<br>Haritada dokunun ya da sürükleyin; seçili kareden başlarsanız siler.');
    }
    // özet + düğme
    const ok = st.mode === 'all' || (st.mode === 'room' ? st.roomId != null : st.blk.count > 0 && !sel.fit?.error);
    $('#areaSum').textContent = st.mode === 'all' ? 'Tüm ev' : st.mode === 'room' ? (sel ? sel.label : 'Oda seçin') : (st.blk.count ? `${st.blk.count} kare · ${fmt(st.blk.area)} m² · ${st.blk.rects.length} bölge` : 'Kare seçin');
    const go = $('#areaGo'); go.disabled = !ok || offline() || st.busy;
    go.title = offline() ? 'Robot çevrimdışı' : !ok ? (sel?.fit?.error || 'Önce bir alan seçin') : '';
    const cf = $('#areaConfirm'); cf.hidden = !st.confirm;
    if (st.confirm && sel) cf.innerHTML = `<div><b>${sel.label}</b>${sel.area != null ? ` · ≈ ${fmt(sel.area)} m²` : ''}${st.mode === 'room' && sel.room ? ` · ${sel.room.zones_mm.length} bölge` : ''}${st.mode === 'blocks' ? ` · ${st.blk.rects.length} bölge` : ''}</div><div class="hint">${[st.mode === 'all' ? null : `${st.passes} geçiş`, `${valueTr(st.suction)} emiş`, st.mode === 'room' && sel.room ? `≈ ${pct(sel.room)} kapsama` : null, 'Robot hareket edecek'].filter(Boolean).join(' · ')}</div><div class="acts"><button class="btn" data-a="cancel">Vazgeç</button><button class="btn red" data-a="confirm">Başlat</button></div>`;
    go.hidden = true;   // eylem paneldeki tek ana düğmede (menubar.js primaryAction); onay paneli burada açılır
    root.querySelector('.area-opts.two').hidden = st.mode === 'all';
    $('#areaAllHint').hidden = st.mode !== 'all';
    onChange?.();
  }
  const valueTr = (v) => SUCTION_OPTS.find((o) => o[0] === v)?.[1] ?? v;

  function setMode(m) {
    const prev = st.mode; st.mode = m; st.confirm = false;
    const room = getRoom();
    if (prev === 'blocks' && m !== 'blocks' && st.blk.count) { const n = st.blk.count; room?.clearBlocks(); toast(`${n} seçili kare temizlendi`); }
    room?.setSelectMode(m === 'blocks' ? 'blocks' : m === 'room' ? 'room' : 'none');
    room?.highlightRooms(m === 'room' && st.roomId != null ? [st.roomId] : []);
    if (m === 'room') loadRooms();
    if (m === 'blocks') room?.setBlockSize(st.bsize);
    render();
  }

  async function start() {
    st.busy = true; st.confirm = false; render();
    try {
      if (st.mode === 'all') {
        if (st.suction !== getState()?.suction) await command('suction', st.suction);
        await command('start');
        toast('Tüm ev temizliği başlatıldı ✓');
      } else if (st.mode === 'room') {
        const r = await api('/api/clean/room', { room_id: st.roomId, suction: st.suction, passes: st.passes });
        toast(`${roomLabel(st.roomId)} temizliği başlatıldı (${r.zones} bölge) ✓`);
      } else {
        const fit = blockFit();
        if (fit.error) throw new Error(fit.error);
        const zones = fit.rects.map((r) => [r.x1, r.y1, r.x2, r.y2]);
        const r = await api('/api/clean/zones', { zones, suction: st.suction, passes: st.passes });
        toast(`${zones.length} bölge temizliği başlatıldı ✓${r.warning ? ' (' + r.warning + ')' : ''}`);
      }
      await refresh?.();
    } catch (e) { toast('Alan temizliği: ' + e.message, true); }
    finally { st.busy = false; render(); }
  }

  function bind() {
    const root = $('#area'); if (!root) return;
    root.querySelector('.area-h').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); st.collapsed = !st.collapsed; render(); } });
    root.addEventListener('click', (e) => {
      const t = e.target;
      if (t.closest('[data-a="toggle"]')) { st.collapsed = !st.collapsed; render(); return; }
      const sg = t.closest('[data-aseg] button');
      if (sg) {
        const k = sg.parentElement.dataset.aseg, v = sg.dataset.v;
        if (k === 'mode') setMode(v);
        else if (k === 'bsize') { st.bsize = +v; getRoom()?.setBlockSize(st.bsize); st.confirm = false; render(); }
        else { st[k] = k === 'passes' ? +v : v; st.confirm = false; render(); }
        return;
      }
      if (t.closest('[data-retry]')) { loadedRooms = false; st.roomsError = null; loadRooms(); render(); return; }
      const rc = t.closest('[data-room]');
      if (rc) { st.roomId = +rc.dataset.room; st.confirm = false; getRoom()?.highlightRooms([st.roomId]); render(); return; }
      const bb = t.closest('[data-blk]')?.dataset.blk;
      if (bb === 'room') { const id = +$('#blkRoom').value; if (!Number.isNaN(id)) getRoom()?.selectRoomBlocks(id); return; }
      if (bb === 'undo') { getRoom()?.undoBlocks(); return; }
      if (bb === 'clear') { getRoom()?.clearBlocks(); return; }
      if (t.closest('#areaGo')) { st.confirm = true; render(); return; }
      const a = t.closest('[data-a]')?.dataset.a;
      if (a === 'cancel') { st.confirm = false; render(); } else if (a === 'confirm') start();
    });
    render();
    if (st.mode !== 'all') setMode(st.mode);
  }

  return {
    bind, render,
    onBlocks(b) { st.blk = b; st.confirm = false; render(); },
    leave() { if (st.mode !== 'all') { getRoom()?.setSelectMode('none'); getRoom()?.highlightRooms([]); } },
    get state() { return st; },
    // ana düğme için: seçili alan (Tüm ev değilse) ve geçerliliği
    pending() {
      if (st.mode === 'all') return null;
      const sel = selection();
      if (st.mode === 'room') return sel ? { ok: true, label: `Odayı temizle · ${sel.label}` } : { ok: false, label: 'Temizlenecek odayı seçin', why: 'Alan temizliği kartında bir oda seçin' };
      const f = blockFit();
      if (!st.blk.count) return { ok: false, label: 'Temizlenecek kareleri seçin', why: '3B odada karelere dokunun ya da sürükleyin' };
      return f.error ? { ok: false, label: 'Seçim gönderilemiyor', why: f.error } : { ok: true, label: `Seçili alanı temizle · ${st.blk.count} kare` };
    },
    // onay panelini aç (robot hareket edeceği için "Başlat" ile kesinleşir)
    request() { if (!this.pending()?.ok) return; st.collapsed = false; st.confirm = true; render(); document.getElementById('areaConfirm')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); },
  };
}
