"""Oda -> bölge dikdörtgenleri (menubar/room-map.json 0,1 m ızgarasından).

Tuya protokol kodunda ODA SEGMENTİ temizliği (oda kimliği ile) yok; yalnızca 0x3a "bölge temizliği".
Bu yüzden bir oda, haritadaki zemin hücrelerinden çıkarılan en çok MAX_RECTS adet ayrık dikdörtgene çevrilir
(duvar ve mobilya hücreleri dikdörtgene dahil olabilir, başka odanın ve bilinmeyen alanın hücreleri olamaz).
Koordinat: metre, robotun güncel harita çerçevesi (x sağa, y yukarı); satır 0 = kuzey (en büyük y).
"""

from __future__ import annotations

import json
from pathlib import Path

MAX_RECTS = 6
MIN_SIDE_CELLS = 3  # 0,3 m: sunucunun bölge alt sınırı (app.MIN_ZONE_MM)
ROOM_MAP = Path(__file__).resolve().parent / "server" / "static" / "menubar" / "room-map.json"


_cache: dict[tuple[str, int], dict] = {}


def load_room_map(path: Path = ROOM_MAP) -> dict:
    """Dosya değişim zamanına göre önbelleğe alınır (çağıranlar sonucu değiştirmemeli).

    Hata (eksik/bozuk dosya) önbelleğe alınmaz; yeniden kurulumdan sonra yeni dosya otomatik okunur.
    """
    st = path.stat()
    key = (str(path), st.st_mtime_ns)
    doc = _cache.get(key)
    if doc is None:
        doc = json.loads(path.read_text(encoding="utf-8"))
        for k in [k for k in _cache if k[0] == key[0]]:
            del _cache[k]
        _cache[key] = doc
    return doc


load_room_map.cache_clear = _cache.clear  # type: ignore[attr-defined]


def _max_rect(ok: list[list[bool]], min_side: int = MIN_SIDE_CELLS) -> tuple[int, int, int, int] | None:
    """Tamamı True olan, iki kenarı da en az ``min_side`` hücre olan en büyük dikdörtgen (histogram yöntemi) -> (c0, r0, c1, r1) dahil."""
    h, w = len(ok), len(ok[0])
    heights = [0] * w
    best, best_area = None, 0
    for r in range(h):
        for c in range(w):
            heights[c] = heights[c] + 1 if ok[r][c] else 0
        stack: list[int] = []
        for c in range(w + 1):
            cur = heights[c] if c < w else 0
            while stack and heights[stack[-1]] >= cur:
                top = heights[stack.pop()]
                left = stack[-1] + 1 if stack else 0
                area = top * (c - left)
                if area > best_area and top >= min_side and c - left >= min_side:
                    best_area, best = area, (left, r - top + 1, c - 1, r)
            stack.append(c)
    return best


def room_rects(room_map: dict, room_id: int, max_rects: int = MAX_RECTS) -> dict:
    """Odanın zemin hücrelerini örten ayrık dikdörtgenler.

    Dönüş: {'rects': [[x1,y1,x2,y2] (m)], 'coverage': 0..1, 'area_m2': oda zemini, 'rect_area_m2': dikdörtgenler}
    """
    rows, cell = room_map["rows"], room_map["cell"]
    x0, y_top = room_map["x0"], room_map["yTop"]
    rid = str(room_id)
    own = [[ch == rid for ch in row] for row in rows]
    total = sum(map(sum, own))
    if not total:
        raise KeyError(f"Odada zemin yok: {room_id}")
    free = [[ch == rid or ch in "#o" for ch in row] for row in rows]
    left, rects = total, []
    while len(rects) < max_rects and left > 0:
        best = _max_rect(free)
        if not best:
            break
        c0, r0, c1, r1 = best
        got = sum(own[r][c] for r in range(r0, r1 + 1) for c in range(c0, c1 + 1))
        if got < max(6, total * 0.01):
            break
        for r in range(r0, r1 + 1):
            for c in range(c0, c1 + 1):
                free[r][c] = False
                if own[r][c]:
                    own[r][c] = False
        left -= got
        rects.append([round(x0 + c0 * cell, 3), round(y_top - (r1 + 1) * cell, 3),
                      round(x0 + (c1 + 1) * cell, 3), round(y_top - r0 * cell, 3)])
    area = sum(((r[2] - r[0]) * (r[3] - r[1])) for r in rects)
    return {"rects": rects, "coverage": round(1 - left / total, 3),
            "area_m2": round(total * cell * cell, 2), "rect_area_m2": round(area, 2)}
