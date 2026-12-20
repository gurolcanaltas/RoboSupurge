"""Uygulama yapılandırması (proje kökündeki ``config.json``).

Dosya ``localKey`` ve bulut API gizli anahtarını içerdiğinden git'e eklenmemelidir.
"""

from __future__ import annotations

import json
import os
import tempfile
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
CONFIG_PATH = Path(os.environ.get("ROBO_CONFIG", ROOT / "config.json"))
DATA_DIR = ROOT / "data"
MAPS_DIR = DATA_DIR / "maps"

# Cihaza özel hiçbir değer koda gömülmez: Ayarlar > Tuya hesabı (ya da sihirbaz) config.json'a yazar
DEFAULT_DEVICE = {
    "id": "",
    "ip": "",
    "product_key": "",
    "name": "Robot süpürge",
    "category": "sd",
    "port": 6668,
}

_DEFAULT: dict[str, Any] = {
    "device": dict(DEFAULT_DEVICE, local_key=""),
    "cloud": {"access_id": "", "access_secret": "", "region": "eu"},
    "schema": {"functions": [], "status": []},
    # cloud_poll_seconds: yerel ağ yokken buluttan durum sorma aralığı (yalnızca
    # arayüz açıkken). Bulut API'sinin aylık çağrı kotası olduğu için seyrek tutulur.
    "server": {"host": "127.0.0.1", "port": 8787, "poll_seconds": 30, "cloud_poll_seconds": 120},
}


def load() -> dict[str, Any]:
    """config.json'ı oku; eksik anahtarları varsayılanlarla tamamla."""
    cfg = json.loads(json.dumps(_DEFAULT))
    if CONFIG_PATH.exists():
        with open(CONFIG_PATH, encoding="utf-8") as fh:
            stored = json.load(fh)
        for section, values in stored.items():
            if isinstance(values, dict) and isinstance(cfg.get(section), dict):
                cfg[section].update(values)
            else:
                cfg[section] = values
    return cfg


def save(cfg: dict[str, Any]) -> None:
    CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    # gizli anahtar içerir: geçici dosya 0600 ile açılır, sonra atomik olarak yerine konur (yarım dosya kalmaz)
    fd, tmp = tempfile.mkstemp(dir=CONFIG_PATH.parent, prefix=".config-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(cfg, fh, indent=2, ensure_ascii=False)
            fh.write("\n")
        os.replace(tmp, CONFIG_PATH)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def is_lan_ready(cfg: dict[str, Any]) -> bool:
    dev = cfg.get("device") or {}
    return bool(dev.get("id") and dev.get("ip") and dev.get("local_key"))


def is_cloud_ready(cfg: dict[str, Any]) -> bool:
    cloud = cfg.get("cloud") or {}
    return bool(cloud.get("access_id") and cloud.get("access_secret"))
