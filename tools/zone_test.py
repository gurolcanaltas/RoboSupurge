"""Bölge (kare) temizliği uçtan uca testi: kareleri gönder -> robot bitirsin -> bulut kaydındaki rotayla ölç.

    py tools/zone_test.py "x0,y0,x1,y1" ["x0,y0,x1,y1" …] [--suction gentle] [--dry]
    py tools/zone_test.py --record <kayıt id> "x0,y0,x1,y1" …      (gönderme yok; var olan kaydı ölç)

Koordinatlar metre, robotun harita çerçevesi (rota ham / 200; panelin kare seçimiyle aynı, y yukarı).
Ölçüm: robot gövdesi (Ø 34 cm) rota boyunca 5 cm ızgaraya işlenir; her karenin süpürülen oranı ve
kareler dışında süpürülen alan raporlanır. Başarı: her kare >= %85. Rapor: data/zone-tests/<zaman>.json
Sunucu çalışıyor olmalı (http://127.0.0.1:8787). Robot hareket eder.
"""

from __future__ import annotations

import json
import math
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BASE = "http://127.0.0.1:8787"
R_BODY, CELL, PASS = 0.17, 0.05, 0.85
for _s in (sys.stdout, sys.stderr):
    try:
        _s.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError):
        pass


def api(path: str, body: dict | None = None, timeout: float = 120) -> dict:
    req = urllib.request.Request(BASE + path, data=None if body is None else json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json"}, method="GET" if body is None else "POST")
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode())


def log(msg: str) -> None:
    print(time.strftime("%H:%M:%S"), msg, flush=True)


def coverage(path: list[tuple[float, float]], squares: list[tuple[float, float, float, float]]) -> dict:
    swept: set[tuple[int, int]] = set()

    def stamp(x: float, y: float) -> None:
        for i in range(math.floor((x - R_BODY) / CELL), math.floor((x + R_BODY) / CELL) + 1):
            for j in range(math.floor((y - R_BODY) / CELL), math.floor((y + R_BODY) / CELL) + 1):
                if ((i + 0.5) * CELL - x) ** 2 + ((j + 0.5) * CELL - y) ** 2 <= R_BODY * R_BODY:
                    swept.add((i, j))

    for a, b in zip(path, path[1:]):
        n = max(1, int(math.dist(a, b) / 0.03))
        for k in range(n + 1):
            stamp(a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n)
    inside = lambda i, j, s: s[0] <= (i + 0.5) * CELL <= s[2] and s[1] <= (j + 0.5) * CELL <= s[3]   # noqa: E731
    per = []
    for s in squares:
        cells = [(i, j) for i in range(math.floor(s[0] / CELL), math.ceil(s[2] / CELL)) for j in range(math.floor(s[1] / CELL), math.ceil(s[3] / CELL)) if inside(i, j, s)]
        hit = sum(1 for c in cells if c in swept)
        # robot gövdesi kenara 17 cm'den fazla yaklaşamadığı yerde (duvar/mobilya) eksik kalabilir: oran ham verilir
        per.append({"square": s, "covered": round(hit / max(1, len(cells)), 3), "area_m2": round(len(cells) * CELL * CELL, 2)})
    outside = sum(1 for (i, j) in swept if not any(inside(i, j, s) for s in squares))
    pts_in = [sum(1 for p in path if s[0] <= p[0] <= s[2] and s[1] <= p[1] <= s[3]) for s in squares]
    return {"squares": per, "swept_total_m2": round(len(swept) * CELL * CELL, 2), "swept_outside_m2": round(outside * CELL * CELL, 2),
            "path_points": len(path), "path_points_in_squares": pts_in,
            "start": [round(v, 2) for v in path[0]] if path else None, "end": [round(v, 2) for v in path[-1]] if path else None}


def ascii_map(path, squares, pad=0.6) -> str:
    xs = [p[0] for p in path] + [v for s in squares for v in (s[0], s[2])]
    ys = [p[1] for p in path] + [v for s in squares for v in (s[1], s[3])]
    x0, x1, y0, y1 = min(xs) - pad, max(xs) + pad, min(ys) - pad, max(ys) + pad
    step = max((x1 - x0) / 70, (y1 - y0) / 30, 0.1)
    W, H = int((x1 - x0) / step) + 1, int((y1 - y0) / step) + 1
    g = [[" "] * W for _ in range(H)]
    for s in squares:
        for j in range(H):
            for i in range(W):
                x, y = x0 + i * step, y1 - j * step
                if s[0] <= x <= s[2] and s[1] <= y <= s[3]:
                    g[j][i] = "░"
    for x, y in path:
        i, j = int((x - x0) / step), int((y1 - y) / step)
        if 0 <= i < W and 0 <= j < H:
            g[j][i] = "█" if g[j][i] in ("░", "█") else "·"
    return "\n".join("".join(r) for r in g) + f"\n(1 karakter = {step:.2f} m; ░ kare, █ karede rota, · kare dışı rota; üst = kuzey)"


def latest_record() -> dict | None:
    items = api("/api/map/history").get("items") or []
    return max(items, key=lambda it: it.get("time", 0)) if items else None


def measure(record_id: int, squares) -> dict:
    m = api(f"/api/map/history/{record_id}/decoded", timeout=180)["map"]
    path = [(p[0] / 200, p[1] / 200) for p in m.get("path_raw") or []]
    rep = coverage(path, squares)
    rep["record"] = record_id
    print(ascii_map(path, squares))
    return rep


def main() -> int:
    args = sys.argv[1:]
    suction = args[args.index("--suction") + 1] if "--suction" in args else "normal"
    record = int(args[args.index("--record") + 1]) if "--record" in args else None
    sq = [tuple(float(v) for v in a.split(",")) for a in args if a.count(",") == 3]
    squares = [(min(a, c), min(b, d), max(a, c), max(b, d)) for a, b, c, d in sq]
    if not squares:
        print(__doc__)
        return 2
    if record:
        rep = measure(record, squares)
    else:
        if "--dry" in args:
            print("Gönderilecek (mm):", [[round(v * 1000) for v in s] for s in squares])
            return 0
        before = latest_record()
        t0 = time.time()
        zones = [[round(s[0] * 1000), round(s[1] * 1000), round(s[2] * 1000), round(s[3] * 1000)] for s in squares]
        log(f"Bölge temizliği gönderiliyor: {zones} mm, emiş {suction}")
        res = api("/api/clean/zones", {"zones": zones, "suction": suction, "passes": 1}, timeout=180)
        log(f"Yanıt: başladı={res.get('confirmed')} durum={res.get('status')} mod={res.get('mode')} ({res.get('started_with')})")
        seen_active, deadline = False, time.time() + 25 * 60
        while time.time() < deadline:
            time.sleep(15)
            s = api("/api/refresh", {})
            act = s.get("activity")
            seen_active |= act in ("cleaning", "returning")
            log(f"{s.get('activity_label')} | {s.get('status')} | {s.get('clean_time_min')} dk {s.get('clean_area_m2')} m² | pil %{s.get('battery')}")
            if seen_active and act in ("charging", "docked"):
                break
        else:
            log("Zaman aşımı: robot 25 dakikada istasyona dönmedi")
        log("Bulutta yeni temizlik kaydı bekleniyor…")
        rec = None
        for _ in range(30):
            r = latest_record()
            if r and (not before or r["id"] != before["id"]) and r.get("time", 0) >= t0 - 60:
                rec = r
                break
            time.sleep(20)
        if not rec:
            log("Yeni kayıt gelmedi (10 dk); ölçülemedi")
            return 1
        rep = measure(rec["id"], squares)
        rep["sent_mm"] = zones
    ok = all(q["covered"] >= PASS for q in rep["squares"])
    rep["pass"] = ok
    for k, q in enumerate(rep["squares"], 1):
        print(f"Kare {k} {q['square']}: süpürülen %{round(q['covered'] * 100)} ({q['area_m2']} m²), rota noktası {rep['path_points_in_squares'][k - 1]}")
    print(f"Toplam süpürülen {rep['swept_total_m2']} m², kareler dışında {rep['swept_outside_m2']} m² (gidiş-dönüş dahil). Sonuç: {'BAŞARILI' if ok else 'BAŞARISIZ'}")
    out = ROOT / "data" / "zone-tests"
    out.mkdir(parents=True, exist_ok=True)
    (out / f"{time.strftime('%Y%m%d-%H%M%S')}.json").write_text(json.dumps(rep, ensure_ascii=False, indent=2), encoding="utf-8")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
