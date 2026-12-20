"""Cihaza özel veriler: harita kayıtları, kat dosyaları, oda haritası, bölgeler.

Başka bir cihaza geçildiğinde silinmez, ``data/archive/<eski cihaz>-<zaman>/`` altına taşınır;
böylece yeni kullanıcı eski evin haritasını görmez.
"""

from __future__ import annotations

import re
import shutil
import time
from pathlib import Path

from . import config


def archive(old_id: str, *, root: Path | None = None, maps_dir: Path | None = None,
            viewer_dir: Path | None = None) -> Path | None:
    """Taşınacak bir şey yoksa ``None``, varsa arşiv klasörü döner."""
    root = root or config.ROOT
    maps_dir = maps_dir or config.MAPS_DIR
    viewer_dir = viewer_dir or root / "viewer3d"
    sources = [
        maps_dir,
        root / "robo" / "server" / "static" / "menubar" / "room-map.json",
        viewer_dir / "floors.js",
        viewer_dir / "zones.json",
    ]
    sources = [p for p in sources if p.exists() and (not p.is_dir() or any(p.iterdir()))]
    if not sources:
        return None
    name = re.sub(r"[^A-Za-z0-9]", "", old_id or "") or "bilinmeyen"
    base = maps_dir.parent / "archive" / f"{name}-{time.strftime('%Y%m%d-%H%M%S')}"
    dest, n = base, 1
    while dest.exists():
        n += 1
        dest = base.with_name(f"{base.name}-{n}")
    dest.mkdir(parents=True)
    for src in sources:
        shutil.move(str(src), str(dest / src.name))
    return dest
