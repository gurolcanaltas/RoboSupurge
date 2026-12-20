"""Anlık robot konumu/rotası: bulut ``realtime-map`` rota dosyasından.

Kaynak: ``GET /v1.0/users/sweepers/file/{id}/realtime-map`` (map_type 1 = rota, 2 = artımlı rota). Dosya, geçmiş
``app_map`` kayıtlarıyla aynı v2 düzeni varsayılır (robo.mapdata); rota noktaları ham/200 = metre, robotun komut
çerçevesinde (viewer3d/build_floors.js ile aynı). Gerçek robot temizlerken bu dosyanın yapısı DOĞRULANMADI
(boştayken liste boş döner); çözülemezse ``reason`` ile bildirilir. Yön (theta), son iki farklı rota noktasından türetilir.
"""

from __future__ import annotations

import math

from .mapdata import VacuumMap

PATH_MAX_POINTS = 400
MIN_HEADING_STEP_M = 0.05


def path_m(vm: VacuumMap) -> list[tuple[float, float]]:
    return [(x / 200.0, y / 200.0) for x, y in vm.path]


def heading(points: list[tuple[float, float]]) -> float | None:
    """Son hareket yönü (rad, +x'ten saat yönünün tersine, y yukarı)."""
    if len(points) < 2:
        return None
    ex, ey = points[-1]
    for px, py in reversed(points[:-1]):
        if math.hypot(ex - px, ey - py) >= MIN_HEADING_STEP_M:
            return math.atan2(ey - py, ex - px)
    return None


def downsample(points: list[tuple[float, float]], limit: int = PATH_MAX_POINTS) -> list[list[float]]:
    if len(points) > limit:
        step = len(points) / limit
        points = [points[int(i * step)] for i in range(limit - 1)] + [points[-1]]
    return [[round(x, 3), round(y, 3)] for x, y in points]
