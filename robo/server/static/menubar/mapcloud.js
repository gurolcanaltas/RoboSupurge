// Ayarlar > Harita: bulut anlık harita listesi, geçmiş kayıtlar ve kayıt çizimi (panel A app.js:315-478 portu)
import { $, api, toast, nice } from './common.js';

let current = null;
const THEMES = {
  classic: { bg: '#202733', floor: '#697386', wall: '#f4f7fb', path: '#ffcf40', dock: '#42e896', rooms: ['#5b8ff9', '#61d9a8', '#f6bd16', '#f6903d', '#e8684a', '#9270ca'] },
  lidar: { bg: '#05090d', floor: '#123a42', wall: '#55f6ff', path: '#ff4fd8', dock: '#9dff70', rooms: ['#00d6a4', '#2b8cff', '#8f6bff', '#00a6c8', '#4bc46b', '#c0d84f'] },
};
const pixelColor = (v, t) => {
  if (v === 224) return t.bg;
  if (v === 241) return t.wall;
  if (v === 231) return t.floor;
  if ((v & 7) === 7) return t.rooms[Math.max(0, (v >>> 3) - 1) % t.rooms.length];   // (odaKimliği << 3) | 7
  return t.floor;
};
const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// yalnızca http(s) ya da aynı kökenli bağlantılara izin ver (javascript:, data: vb. reddedilir)
function safeUrl(u) {
  try { const x = new URL(String(u), location.href); return x.protocol === 'http:' || x.protocol === 'https:' ? x.href : ''; } catch (_) { return ''; }
}

function draw() {
  const map = current; if (!map) return;
  const canvas = $('#mapCanvas'), scale = 3;
  canvas.width = map.width * scale; canvas.height = map.height * scale;
  canvas.style.aspectRatio = `${map.width} / ${map.height}`;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  const name = $('#mapTheme').value, t = THEMES[name] || THEMES.classic;
  ctx.fillStyle = t.bg; ctx.fillRect(0, 0, map.width, map.height);
  for (let y = 0; y < map.pixel_rows_rle.length; y++) {
    let x = 0;
    for (const [value, count] of map.pixel_rows_rle[y]) {
      if (name === 'lidar' && value === 241) { ctx.fillStyle = t.wall; for (let i = 0; i < count; i++) ctx.fillRect(x + i + 0.3, y + 0.3, 0.4, 0.4); }
      else { ctx.fillStyle = pixelColor(value, t); ctx.fillRect(x, y, count, 1); }
      x += count;
    }
  }
  if (name === 'lidar') {
    ctx.strokeStyle = 'rgba(85,246,255,0.08)'; ctx.lineWidth = 0.25; ctx.beginPath();
    for (let x = 0; x <= map.width; x += 10) { ctx.moveTo(x, 0); ctx.lineTo(x, map.height); }
    for (let y = 0; y <= map.height; y += 10) { ctx.moveTo(0, y); ctx.lineTo(map.width, y); }
    ctx.stroke();
  }
  if ($('#mapPathToggle').checked && map.path_grid.length > 1) {
    ctx.strokeStyle = t.path; ctx.lineWidth = 1.4; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.beginPath();
    map.path_grid.forEach(([x, y], i) => { if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
    ctx.stroke();
  }
  if (map.pile) {
    const { x, y } = map.pile;
    ctx.fillStyle = t.dock; ctx.strokeStyle = t.bg; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(x, y, 3.2, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x - 1.6, y); ctx.lineTo(x + 1.6, y); ctx.moveTo(x, y - 1.6); ctx.lineTo(x, y + 1.6); ctx.stroke();
  }
}

async function loadHistory(id, btn) {
  btn.classList.add('busy'); btn.textContent = 'Yükleniyor…';
  try {
    const res = await api(`/api/map/history/${encodeURIComponent(id)}/decoded`);
    current = res.map; $('#mapViewer').hidden = false; draw();
    window.initMapZoom?.($('#mapCanvas'))?.fit();
    const rooms = res.map.rooms.map((r) => r.name).filter(Boolean).join(', ') || 'Oda adı yok';
    $('#mapMeta').textContent = `${res.map.width}×${res.map.height} hücre · ${rooms} · ${res.map.path_grid.length} rota noktası · ${res.size} bayt`;
    $('#mapViewer').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (e) { toast(`Harita çözülemedi: ${e.message}`, true); }
  finally { btn.classList.remove('busy'); btn.textContent = `#${id} Harita`; }
}

export function initMapCloud() {
  $('#mapTheme').addEventListener('change', draw);
  $('#mapPathToggle').addEventListener('change', draw);
  $('#mapBtn').addEventListener('click', async (e) => {
    const b = e.currentTarget; if (b.classList.contains('busy')) return;
    b.classList.add('busy'); $('#mapResult').innerHTML = '<p class="lead sm">Buluttan isteniyor…</p>';
    try {
      const res = await api('/api/map/realtime'), box = $('#mapResult');
      box.innerHTML = res.files.length ? '' : '<p class="lead sm">Anlık harita dosyası yok. Süpürge en az bir kez harita oluşturmuş olmalı.</p>';
      for (const f of res.files) {
        const el = document.createElement('div'); el.className = 'file';
        el.innerHTML = `<b>${esc(nice(f.name))} (map_type ${esc(f.map_type)})</b>` + (f.size !== undefined
          ? `${f.size} bayt · sha256 ${esc(f.sha256)}<br><code>${esc(f.head_hex)}</code>${safeUrl(f.url) ? `<br><a href="${esc(safeUrl(f.url))}" download rel="noopener">İndir</a>` : ''}` : 'Bağlantı yok');
        box.appendChild(el);
      }
    } catch (err) { $('#mapResult').innerHTML = ''; toast(`Harita alınamadı: ${err.message}`, true); }
    finally { b.classList.remove('busy'); }
  });
  $('#historyBtn').addEventListener('click', async (e) => {
    const b = e.currentTarget; if (b.classList.contains('busy')) return;
    b.classList.add('busy');
    try {
      const res = await api('/api/map/history'), list = $('#historyList');
      list.innerHTML = res.items.length ? '' : '<li><span class="lead sm">Kayıt yok.</span></li>';
      for (const it of res.items) {
        const li = document.createElement('li'), label = document.createElement('span'), btn = document.createElement('button');
        label.textContent = it.time ? new Date(it.time * 1000).toLocaleString('tr-TR') : '—';
        btn.className = 'history__load'; btn.textContent = `#${it.id} Harita`;
        btn.addEventListener('click', () => loadHistory(it.id, btn));
        li.append(label, btn); list.appendChild(li);
      }
    } catch (err) { toast(`Kayıtlar alınamadı: ${err.message}`, true); }
    finally { b.classList.remove('busy'); }
  });
}
