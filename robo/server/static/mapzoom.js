/* Harita görünümü: tekerlek / iki parmak ile yakınlaştırma, sürükleyerek kaydırma,
   çift tıklama ile büyüt-sığdır, +/- düğmeleri. Tam panel ve Ayarlar aynı dosyayı kullanır.
   Kullanım: const z = window.initMapZoom(canvas); z.fit(); */
(function () {
  'use strict';
  const MIN = 1, MAX = 8;
  const controllers = new WeakMap();
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  function attach(canvas) {
    if (!canvas) return null;
    if (controllers.has(canvas)) return controllers.get(canvas);

    // canvas'ı kırpılan bir sahneye al; dönüşüm canvas'ın kendisinde kalır
    const host = document.createElement('div');
    host.className = 'mapzoom';
    host.tabIndex = 0;
    host.setAttribute('role', 'group');
    host.setAttribute('aria-label', 'Harita görünümü. Tekerlekle yakınlaştırın, sürükleyerek gezinin, çift tıklayla sığdırın.');
    host.title = 'Tekerlek: yakınlaştır · Sürükle: kaydır · Çift tık: sığdır';
    canvas.parentNode.insertBefore(host, canvas);
    host.appendChild(canvas);

    let s = 1, tx = 0, ty = 0;

    const ctl = document.createElement('div');
    ctl.className = 'mapzoom__ctl';
    const mk = (html, title, fn) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'mapzoom__btn';
      b.innerHTML = html;
      b.title = title;
      b.setAttribute('aria-label', title);
      b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); fn(); });
      ctl.appendChild(b);
      return b;
    };
    mk('<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>', 'Yakınlaştır', () => zoomAtCenter(1.45));
    const pct = mk('<span>100%</span>', 'Sığdır (100%)', () => fit());
    pct.classList.add('mapzoom__pct');
    mk('<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/></svg>', 'Uzaklaştır', () => zoomAtCenter(1 / 1.45));
    host.appendChild(ctl);

    function dims() { return { w: canvas.offsetWidth || 0, h: canvas.offsetHeight || 0 }; }

    function clampPan() {
      const { w, h } = dims();
      if (!w || !h) return;
      const vw = host.clientWidth, vh = host.clientHeight;
      const cw = w * s, ch = h * s;
      tx = cw <= vw ? (vw - cw) / 2 : clamp(tx, vw - cw, 0);
      ty = ch <= vh ? (vh - ch) / 2 : clamp(ty, vh - ch, 0);
    }

    function apply() {
      clampPan();
      canvas.style.transform = `translate(${tx}px, ${ty}px) scale(${s})`;
      host.classList.toggle('is-zoomed', s > 1.001);
      pct.firstChild.textContent = `${Math.round(s * 100)}%`;
    }

    function zoomAt(clientX, clientY, factor) {
      const r = host.getBoundingClientRect();
      const x = clientX - r.left, y = clientY - r.top;
      const s2 = clamp(s * factor, MIN, MAX);
      if (Math.abs(s2 - s) < 1e-4) return;
      tx = x - (x - tx) * (s2 / s);
      ty = y - (y - ty) * (s2 / s);
      s = s2;
      apply();
    }

    function zoomAtCenter(factor) {
      const r = host.getBoundingClientRect();
      zoomAt(r.left + r.width / 2, r.top + r.height / 2, factor);
    }

    function fit() { s = 1; tx = 0; ty = 0; apply(); }

    // ---- tekerlek / iki parmak (trackpad pinch ctrlKey gönderir) ----
    host.addEventListener('wheel', (e) => {
      // tamamen sığmışken aşağı kaydırma sayfayı kaydırsın; diğer her durum haritayı büyütür
      if (s <= MIN + 1e-3 && e.deltaY > 0 && !e.ctrlKey) return;
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.012 : 0.0016));
      zoomAt(e.clientX, e.clientY, factor);
    }, { passive: false });

    // ---- sürükleme + iki parmak ----
    const pts = new Map();
    let drag = null, pinch = null;
    const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

    host.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      host.focus({ preventScroll: true });
      host.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 1) {
        drag = { x: e.clientX, y: e.clientY, tx, ty };
        host.classList.add('is-dragging');
      } else if (pts.size === 2) {
        drag = null;
        const [a, b] = [...pts.values()];
        pinch = { d: dist(a, b) || 1, s, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, tx, ty };
      }
    });

    host.addEventListener('pointermove', (e) => {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && pts.size >= 2) {
        const [a, b] = [...pts.values()];
        const r = host.getBoundingClientRect();
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const s2 = clamp(pinch.s * (dist(a, b) / pinch.d), MIN, MAX);
        const ax = pinch.mid.x - r.left, ay = pinch.mid.y - r.top;
        const px = (ax - pinch.tx) / pinch.s, py = (ay - pinch.ty) / pinch.s;
        s = s2;
        tx = (mid.x - r.left) - px * s;
        ty = (mid.y - r.top) - py * s;
        apply();
      } else if (drag) {
        tx = drag.tx + (e.clientX - drag.x);
        ty = drag.ty + (e.clientY - drag.y);
        apply();
      }
    });

    function release(e) {
      if (!pts.has(e.pointerId)) return;
      pts.delete(e.pointerId);
      if (pts.size < 2) pinch = null;
      if (pts.size === 1) {
        const [p] = [...pts.values()];
        drag = { x: p.x, y: p.y, tx, ty };
      } else if (pts.size === 0) {
        drag = null;
        host.classList.remove('is-dragging');
      }
    }
    host.addEventListener('pointerup', release);
    host.addEventListener('pointercancel', release);

    host.addEventListener('dblclick', (e) => {
      e.preventDefault();
      if (s > 1.01) fit();
      else zoomAt(e.clientX, e.clientY, 2.5);
    });

    host.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 120 : 40;
      if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomAtCenter(1.25); }
      else if (e.key === '-' || e.key === '_') { e.preventDefault(); zoomAtCenter(1 / 1.25); }
      else if (e.key === '0' || e.key === 'Home') { e.preventDefault(); fit(); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); tx += step; apply(); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); tx -= step; apply(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); ty += step; apply(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); ty -= step; apply(); }
    });

    // yeni harita çizildiğinde ya da pencere yeniden boyutlandığında sınırları tazele
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => apply()).observe(host);
    apply();

    const controller = {
      fit,
      zoomIn: () => zoomAtCenter(1.45),
      zoomOut: () => zoomAtCenter(1 / 1.45),
      get scale() { return s; },
    };
    controllers.set(canvas, controller);
    return controller;
  }

  window.initMapZoom = attach;
})();
