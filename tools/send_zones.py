"""Maketteki seçimi (viewer3d/zones.json) robota bulut üzerinden gönderir.

    py tools/send_zones.py query               robottaki yasak alanları oku (maket koordinatında da verir)
    py tools/send_zones.py forbidden [json]    Güncel harita yasak alanlarını gönder (robottaki listenin YERİNE geçer)
    py tools/send_zones.py clean [json]        emiş gücünü ayarla ve seçili bölgeleri temizlet (robot hareket eder)

Yalnızca maketteki "Güncel harita" katı gönderilir: o kat robotun şu an kullandığı haritadan
(tools/fetch_live_map.py) kurulur, koordinatları robotla aynıdır; dönüşüm yapılmaz.
Çıktı tek satır JSON'dur.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
for _s in (sys.stdout, sys.stderr):
    try:
        _s.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError):
        pass

from robo import config, zonetools as zt  # noqa: E402
from robo.cloud import TuyaCloudClient  # noqa: E402

MAX_AREAS = zt.MAX_AREAS  # sürüm-0 çerçevesi 255 baytla sınırlı


def live_floor(doc: dict) -> dict:
    for f in doc.get("floors", []):
        if f.get("mapId") == "live":
            return f
    raise RuntimeError("zones.json içinde güncel harita yok; maketi yenileyip Kaydet'e basın")


def main() -> dict:
    action = sys.argv[1] if len(sys.argv) > 1 else "query"
    path = Path(sys.argv[2]) if len(sys.argv) > 2 else ROOT / "viewer3d" / "zones.json"
    cfg = config.load()
    dev = cfg["device"]["id"]
    cloud = TuyaCloudClient(cfg["cloud"]["access_id"], cfg["cloud"]["access_secret"], cfg["cloud"]["region"])
    try:
        if action == "query":
            return zt.query(cloud, dev)
        doc = json.loads(path.read_text(encoding="utf-8"))
        floor = live_floor(doc)
        if action == "forbidden":
            return zt.send_forbidden(cloud, dev, floor.get("forbidden", []))
        if action == "clean":
            zc = floor.get("zoneClean", {})
            return zt.clean(cloud, dev, zc.get("zones", []), zc.get("suction", "normal"), int(zc.get("passes", 1)))
        raise RuntimeError(f"Bilinmeyen işlem: {action}")
    except zt.ZoneToolError as exc:
        raise RuntimeError(str(exc)) from exc
    finally:
        cloud.close()


if __name__ == "__main__":
    try:
        print(json.dumps(main(), ensure_ascii=False))
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        sys.exit(1)
