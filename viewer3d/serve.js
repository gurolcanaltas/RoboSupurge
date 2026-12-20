// Basit statik sunucu: node viewer3d/serve.js  ->  http://127.0.0.1:8790/
// POST /api/zones gövdesini viewer3d/zones.json dosyasına yazar (yasak alan + bölge temizliği seçimi).
const http = require('http'), fs = require('fs'), path = require('path'), { execFile } = require('child_process');
// Yeni harita takibi: belirli aralıklarla buluttaki en yeni temizlik kaydına bakar (tools/fetch_live_map.py);
// kayıt değiştiyse floors.js'i yeniden kurar (build_floors.js). Sayfa /api/live ile sürümü izler ve kendini yeniler.
const ROOT = path.join(__dirname, '..'), MAPS = path.join(ROOT, 'data', 'maps');
// Python: proje içindeki .venv varsa o, yoksa PYTHON ortam değişkeni, yoksa Windows'ta py, diğerlerinde python3
const PY = (() => {
  const v = process.platform === 'win32' ? path.join(ROOT, '.venv', 'Scripts', 'python.exe') : path.join(ROOT, '.venv', 'bin', 'python');
  return fs.existsSync(v) ? v : process.env.PYTHON || (process.platform === 'win32' ? 'py' : 'python3');
})();
const CHECK_MIN = +(process.env.MAP_CHECK_MIN || 10);
const live = { version: 0, record: null, checkedAt: null, checking: false, error: null, built: null };
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const floorsVersion = () => { try { return fs.statSync(path.join(__dirname, 'floors.js')).mtimeMs; } catch { return 0; } };
live.version = floorsVersion();
live.record = (readJson(path.join(MAPS, 'live-meta.json')) || {}).mapRecord || null;
function run(cmd, args, timeout) {
  return new Promise(ok => execFile(cmd, args, { cwd: ROOT, timeout, windowsHide: true }, (e, out, err) => ok({ e, out: String(out || ''), err: String(err || '') })));
}
async function checkMap(force = false) {
  if (live.checking) return;
  live.checking = true; live.error = null;
  try {
    const r = await run(PY, [path.join(ROOT, 'tools', 'fetch_live_map.py')], 180000);
    if (r.e) throw new Error((r.err || r.out || r.e.message).trim().split(String.fromCharCode(10)).pop());
    const meta = readJson(path.join(MAPS, 'live-meta.json')) || {};
    const key = `${meta.mapRecord}/${meta.pathRecord}`;
    const stamp = path.join(MAPS, 'live-built.txt');
    const prev = fs.existsSync(stamp) ? fs.readFileSync(stamp, 'utf8').trim() : '';
    if (force || key !== prev) {
      const b = await run(process.execPath, [path.join(__dirname, 'build_floors.js')], 120000);
      if (b.e) throw new Error('3B yeniden kurulamadı: ' + (b.err || b.e.message).trim().split(String.fromCharCode(10)).pop());
      fs.writeFileSync(stamp, key);
      live.version = floorsVersion(); live.built = new Date().toISOString();
      console.log('yeni harita kuruldu:', key);
    }
    live.record = meta.mapRecord || null;
  } catch (e) { live.error = e.message; console.error('harita kontrolü:', e.message); }
  finally { live.checking = false; live.checkedAt = new Date().toISOString(); }
}
checkMap();
setInterval(checkMap, CHECK_MIN * 60000);

const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8' };
http.createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/api/zones') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 512 * 1024) req.destroy(); });
    req.on('end', () => {
      try { JSON.parse(body); } catch { res.writeHead(400); return res.end('geçersiz JSON'); }
      fs.writeFile(path.join(__dirname, 'zones.json'), body, e => {
        res.writeHead(e ? 500 : 200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: !e, file: 'viewer3d/zones.json' }));
      });
    });
    return;
  }
  if (req.url.split('?')[0] === '/api/live') {
    if (req.method === 'POST') checkMap();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ ...live, everyMin: CHECK_MIN }));
  }
  // POST /api/robot/{query|forbidden|clean} -> tools/send_zones.py (bulut üzerinden robota)
  const m = req.method === 'POST' && req.url.match(/^\/api\/robot\/(query|forbidden|clean)$/);
  if (m) {
    const root = ROOT;
    execFile(PY, [path.join(root, 'tools', 'send_zones.py'), m[1]], { cwd: root, timeout: 90000, windowsHide: true }, (e, out) => {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end((out || '').trim() || JSON.stringify({ ok: false, error: e ? String(e.message) : 'yanıt yok' }));
    });
    return;
  }
  const f = path.join(__dirname, path.normalize(decodeURIComponent(req.url.split('?')[0])).replace(/^([\/])+/, '') || 'index.html');
  if (!f.startsWith(__dirname)) { res.writeHead(403); return res.end(); }
  const file = fs.existsSync(f) && fs.statSync(f).isDirectory() ? path.join(f, 'index.html') : f;
  fs.readFile(file, (e, d) => {
    if (e) { res.writeHead(404); return res.end('yok'); }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }); res.end(d);
  });
}).listen(+(process.env.VIEWER_PORT || 8790), '127.0.0.1', () => console.log(`http://127.0.0.1:${process.env.VIEWER_PORT || 8790}/  (python: ${PY})`));
