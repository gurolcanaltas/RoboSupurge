"""Robotun güncel haritasını (en yeni temizlik kaydının app_map'i) ve rota içeren kaydı indirir.

    py tools/fetch_live_map.py

Yazdıkları: data/maps/live-map.bin (en yeni harita), data/maps/live-path.bin (aynı haritada en çok
rota noktası olan ya da en yeni kayıt), data/maps/live-meta.json (kayıt bilgisi + toplam sayaçlar).
Ardından: node viewer3d/build_floors.js
"""

from __future__ import annotations

import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
for _s in (sys.stdout, sys.stderr):
    try:
        _s.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError):
        pass

from robo import config, mapdata  # noqa: E402


def _atomic(path: Path, data: bytes) -> None:
    """*.tmp'ye yaz, sonra yeniden adlandır (yarım dosya okunmasın)."""
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_bytes(data)
    tmp.replace(path)
from robo.cloud import TuyaCloudClient  # noqa: E402


def main() -> int:
    cfg = config.load()
    dev = cfg["device"]["id"]
    if not (dev and config.is_cloud_ready(cfg)):
        print("Tuya hesabı bağlı değil (Ayarlar > Tuya hesabı)")
        return 1
    config.MAPS_DIR.mkdir(parents=True, exist_ok=True)
    cloud = TuyaCloudClient(cfg["cloud"]["access_id"], cfg["cloud"]["access_secret"], cfg["cloud"]["region"])
    try:
        items = (cloud.map_file_list(dev).get("datas") or [])[:8]
        maps = []
        for it in items:
            cache = config.MAPS_DIR / f"history-{it['id']}-app-map.bin"
            if not cache.exists():
                url = (cloud.map_download(dev, it["id"]) or {}).get("app_map")
                if not url:
                    continue
                cache.write_bytes(cloud.download(url))
            try:
                vm = mapdata.decode_tuya_map(cache.read_bytes())
            except mapdata.MapFormatError as exc:
                print(f"{it['id']}: çözülemedi ({exc})")
                continue
            maps.append((it, cache, vm))
            print(it["id"], time.strftime("%Y-%m-%d %H:%M", time.localtime(it["time"])),
                  f"{vm.header.width}x{vm.header.height}", "rota", len(vm.path))
        if not maps:
            print("Harita kaydı yok")
            return 1
        newest_it, newest_file, newest = maps[0]
        h = newest.header
        same = [m for m in maps if (m[2].header.width, m[2].header.height, m[2].header.origin_x, m[2].header.origin_y)
                == (h.width, h.height, h.origin_x, h.origin_y)]
        # rota: aynı haritadaki en yeni kayıt; yalnızca birkaç nokta varsa en uzun rotayı kullan
        path_it, path_file, path_vm = same[0] if len(same[0][2].path) >= 200 else max(same, key=lambda m: len(m[2].path))
        _atomic(config.MAPS_DIR / "live-map.bin", newest_file.read_bytes())
        _atomic(config.MAPS_DIR / "live-path.bin", path_file.read_bytes())
        st = {s["code"]: s.get("value") for s in cloud.get_status(dev)}
        meta = {
            "mapRecord": newest_it["id"], "mapTime": newest_it["time"],
            "pathRecord": path_it["id"], "pathTime": path_it["time"],
            "totals": {"area": st.get("total_clean_area"), "count": st.get("total_clean_count"), "time": st.get("total_clean_time")},
        }
        _atomic(config.MAPS_DIR / "live-meta.json", json.dumps(meta, ensure_ascii=False, indent=2).encode("utf-8"))
        print("güncel harita:", newest_it["id"], "rota kaydı:", path_it["id"])
        return 0
    finally:
        cloud.close()


if __name__ == "__main__":
    sys.exit(main())
