"""Yeni bir bilgisayara taşıdıktan sonra kurulumu uçtan uca doğrular.

    python tools/check_setup.py

Sırayla bakar: Python sürümü, paketler, Node.js, config.json içindeki anahtarlar,
Tuya bulut girişi ve cihaz durumu, yerel ağdan cihaza erişim, harita verisi ve 3B maket.
Robota hiçbir komut göndermez; yalnızca okur.
"""

from __future__ import annotations

import importlib
import json
import shutil
import socket
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
for _s in (sys.stdout, sys.stderr):
    try:
        _s.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError):
        pass

fails = 0


def ok(msg: str) -> None:
    print(f"  [TAMAM] {msg}")


def warn(msg: str) -> None:
    print(f"  [UYARI] {msg}")


def bad(msg: str) -> None:
    global fails
    fails += 1
    print(f"  [HATA]  {msg}")


def main() -> int:
    print("1) Python ve paketler")
    if sys.version_info >= (3, 10):
        ok(f"Python {sys.version.split()[0]} ({sys.executable})")
    else:
        bad(f"Python 3.10 veya üstü gerekli, bu {sys.version.split()[0]}")
    for mod in ("fastapi", "uvicorn", "httpx", "cryptography", "pydantic"):
        try:
            m = importlib.import_module(mod)
            ok(f"{mod} {getattr(m, '__version__', '')}")
        except ImportError:
            bad(f"{mod} kurulu değil -> python -m pip install -r requirements.txt")

    print("2) Node.js (3B maket sunucusu için)")
    node = shutil.which("node")
    if node:
        v = subprocess.run([node, "--version"], capture_output=True, text=True).stdout.strip()
        (ok if int(v.lstrip("v").split(".")[0]) >= 18 else bad)(f"Node {v}" + ("" if int(v.lstrip("v").split(".")[0]) >= 18 else " (18 veya üstü gerekli)"))
    else:
        bad("node bulunamadı -> https://nodejs.org (LTS) kurun")

    print("3) config.json ve anahtarlar")
    from robo import config

    if not config.CONFIG_PATH.exists():
        bad(f"{config.CONFIG_PATH} yok. Paketteki config.json'ı proje köküne koyun ya da: python -m robo wizard")
        return finish()
    cfg = config.load()
    dev, cl = cfg["device"], cfg["cloud"]
    for key, val in (("device.id", dev.get("id")), ("device.local_key", dev.get("local_key")),
                     ("cloud.access_id", cl.get("access_id")), ("cloud.access_secret", cl.get("access_secret"))):
        (ok if val else bad)(f"{key} {'dolu' if val else 'BOŞ'}")
    ok(f"bölge: {cl.get('region')}, cihaz IP: {dev.get('ip')}")

    print("4) Tuya bulut (robota komut göndermeden)")
    if config.is_cloud_ready(cfg):
        from robo.cloud import TuyaCloudClient, TuyaCloudError

        cloud = TuyaCloudClient(cl["access_id"], cl["access_secret"], cl["region"])
        try:
            st = {s["code"]: s.get("value") for s in cloud.get_status(dev["id"])}
            ok(f"bulut girişi ve cihaz okuma: durum={st.get('status')}, pil={st.get('electricity_left')}%")
            n = len((cloud.map_file_list(dev["id"]) or {}).get("datas") or [])
            (ok if n else warn)(f"bulutta {n} harita kaydı")
        except (TuyaCloudError, OSError) as exc:
            bad(f"bulut çağrısı başarısız: {exc}. Tuya IoT projesinin süresi dolmuş olabilir (KURULUM.md, 'Sorunlar').")
        finally:
            cloud.close()

    print("5) Yerel ağdan cihaz (isteğe bağlı)")
    try:
        with socket.create_connection((dev.get("ip"), int(dev.get("port", 6668))), timeout=3):
            ok(f"{dev.get('ip')}:6668 açık; yerel komutlar kullanılabilir")
    except OSError:
        warn(f"{dev.get('ip')}:6668 erişilemiyor. Robot başka ağda ya da IP değişmiş olabilir: python -m robo discover. "
             "3B maket ve bölge komutları bulut üzerinden çalıştığı için bu zorunlu değil.")

    print("6) Harita verisi ve 3B maket")
    maps = config.MAPS_DIR
    for name in ("live-map.bin", "live-path.bin", "live-meta.json"):
        (ok if (maps / name).exists() else warn)(f"data/maps/{name} {'var' if (maps / name).exists() else 'yok (python tools/fetch_live_map.py indirir)'}")
    for d in ("saved-1537243150-files", "saved-1423379041-files"):
        (ok if (maps / d).is_dir() else warn)(f"data/maps/{d} {'var' if (maps / d).is_dir() else 'yok (Üst/Alt kat eski kayıtları görünmez)'}")
    if node:
        r = subprocess.run([node, str(ROOT / "viewer3d" / "build_floors.js")], capture_output=True, text=True, encoding="utf-8", errors="replace")
        if r.returncode == 0:
            ok("3B maket kuruldu: " + " | ".join(line for line in r.stdout.splitlines() if "x" in line)[:300])
        else:
            bad("build_floors.js hata verdi: " + (r.stderr or r.stdout).strip().splitlines()[-1])
    return finish()


def finish() -> int:
    print()
    print("SONUÇ: " + ("her şey hazır." if not fails else f"{fails} sorun var; yukarıdaki [HATA] satırlarına bakın."))
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
