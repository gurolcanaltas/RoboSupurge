"""Projeyi tek bir zip paketi yapar.

    python tools/make_package.py [çıktı_klasörü]            kendi bilgisayarınıza taşımak için (anahtarlar dahil)
    python tools/make_package.py --paylas [çıktı_klasörü]   BAŞKASINA vermek için (anahtar, harita, oda modeli yok)

Varsayılan çıktı: Masaüstü. Paket kaynak kodu, config.json'ı, data/ klasörünü ve
config.json'dan doldurulan ANAHTARLAR.md dosyasını içerir. ANAHTARLAR.md projede tutulmaz,
yalnız pakete yazılır. .venv, __pycache__ ve test önbellekleri alınmaz.
"""

from __future__ import annotations

import json
import re
import sys
import time
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SKIP_DIRS = {".venv", "__pycache__", ".pytest_cache", ".git", "node_modules"}
SKIP_FILES = {"live-built.txt"}  # yeni bilgisayarda ilk açılışta maket yeniden kurulsun

for _s in (sys.stdout, sys.stderr):
    try:
        _s.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError):
        pass


def keys_doc(cfg: dict) -> str:
    d, c = cfg.get("device", {}), cfg.get("cloud", {})
    host = {"eu": "openapi.tuyaeu.com", "us": "openapi.tuyaus.com", "cn": "openapi.tuyacn.com", "in": "openapi.tuyain.com"}.get(c.get("region"), "?")
    return f"""# Anahtarlar ve API'ler (GİZLİ)

Bu dosya {time.strftime('%d.%m.%Y %H:%M')} tarihinde `config.json`'dan üretildi. Program bu dosyayı
okumaz; asıl kaynak `config.json`'dır. Bir değer değişirse `config.json`'u düzenleyin.
Bu değerlerle robot internetten yönetilebilir: kimseyle paylaşmayın.

## Tuya IoT Cloud (bulut API)

| Alan | Değer | `config.json` yolu |
|---|---|---|
| Access ID (Client ID) | `{c.get('access_id', '')}` | `cloud.access_id` |
| Access Secret (Client Secret) | `{c.get('access_secret', '')}` | `cloud.access_secret` |
| Bölge | `{c.get('region', '')}` (Central Europe) | `cloud.region` |
| API adresi | `https://{host}` | `robo/cloud/client.py` içindeki `REGION_HOSTS` |

Nereden: https://iot.tuya.com → Cloud → Development → projeniz → Overview.
İmza: HMAC-SHA256 (Tuya "new signature" yöntemi); önce `/v1.0/token?grant_type=1` ile
erişim jetonu alınır, jeton süresi dolunca istemci kendisi yeniler.

Projede kullanılan bulut uçları:

| Uç | Ne için | Kullanan |
|---|---|---|
| `GET /v1.0/token?grant_type=1` | Erişim jetonu | `robo/cloud/client.py` |
| `GET /v1.0/devices/{{id}}` | Cihaz bilgisi, local_key | sihirbaz |
| `GET /v1.0/iot-03/devices/{{id}}/status` | DP durumları | `check_setup`, `send_zones`, panel |
| `POST /v1.0/iot-03/devices/{{id}}/commands` | Komut gönderme (DP 15 `command_trans` dahil) | `send_zones`, panel |
| `GET /v1.0/iot-03/devices/{{id}}/functions`, `.../specification` | DP şeması | sihirbaz |
| `GET /v1.0/devices/{{id}}/logs` | DP geçmişi | `capture_commands` |
| `GET /v1.0/users/sweepers/file/{{id}}/list` | Geçmiş temizlik haritalarının listesi | `fetch_live_map`, panel |
| `GET /v1.0/users/sweepers/file/{{id}}/download?id=…` | Haritanın imzalı indirme adresi | `fetch_live_map`, panel |
| `GET /v1.0/users/sweepers/file/{{id}}/realtime-map` | Anlık harita (bu cihazda boş döner) | panel |

Tüm yollar `robo/cloud/client.py` içindedir.

## Cihaz (yerel ağ, Tuya protokolü 3.3)

| Alan | Değer | `config.json` yolu |
|---|---|---|
| Device ID | `{d.get('id', '')}` | `device.id` |
| Local Key (AES-128 anahtarı) | `{d.get('local_key', '')}` | `device.local_key` |
| Product Key | `{d.get('product_key', '')}` | `device.product_key` |
| IP | `{d.get('ip', '')}` (eski ağ; `python -m robo discover` günceller) | `device.ip` |
| Port | `{d.get('port', 6668)}` (TCP), keşif UDP 6666/6667 | `device.port` |
| Kategori | `{d.get('category', '')}` (süpürge) | `device.category` |

Local Key robot her yeniden eşleştirildiğinde değişir; o zaman `python -m robo wizard` çalıştırın.

## Robot komut biçimi (DP 15 `command_trans`, base64)

Çerçeve: `aa | 00 | uzunluk | komut | veri | sağlama(komut+veri toplamı & 0xFF)`.
Koordinat: 1 birim = 5 mm, robotun güncel harita çerçevesi.

| Komut | Ne |
|---|---|
| `0x38` | Yasak alan yaz (v1, ad 19 bayt UTF-8) |
| `0x39` | Yasak alanları sorgula / robotun raporu |
| `0x3a` | Bölge temizliği başlat (v1) |
| `0x3b` | Bölge temizliği raporu |

Kodlayıcı: `robo/zones.py`. Diğer DP'ler: 1 başlat, 2 duraklat, 3 istasyona dön, 4 mod,
9 emiş (gentle/normal/strong), 16 harita isteği.

## Portlar

| Port | Servis |
|---|---|
| 8790 | 3B maket (`viewer3d/serve.js`, yalnız 127.0.0.1) |
| 8787 | Web kontrol paneli (`python -m robo serve`, ağdaki diğer cihazlara açık, şifresiz) |
"""


MENUBAR = "robo/server/static/menubar"
# eski cihazdan / eski ağdan kalmış olabilecek değerler: Tuya cihaz kimliği ve ev ağı IP'si
STALE = [(re.compile(rb"\b(?:bf|eb)[0-9a-z]{20}\b"), b"CIHAZKIMLIGI"), (re.compile(rb"\b192\.168\.\d{1,3}\.\d{1,3}\b"), b"192.168.1.50")]
TEXT_SUFFIXES = {".py", ".md", ".js", ".json", ".html", ".sh", ".ps1", ".bat", ".swift", ".txt", ".css"}


def is_personal(rel: Path) -> bool:
    """Paylaşım paketine girmeyecek kişisel dosyalar: anahtarlar, haritalar, ev fotoğrafları ve oda modeli."""
    p = rel.as_posix()
    return (
        rel.parts[0] in ("data", "docs", ".claude")
        or p.startswith(("macapp/build/", f"{MENUBAR}/rooms/"))
        or rel.name == "ANAHTARLAR.md"
        or (rel.name.startswith("config.") and rel.suffix == ".json")
        or p in (f"{MENUBAR}/room-map.json", "viewer3d/floors.js", "viewer3d/zones.json")
        or rel.suffix in (".zip", ".log")
        or rel.name == ".DS_Store"
    )


def private_values(cfg: dict) -> list[tuple[str, str]]:
    d, c = cfg.get("device") or {}, cfg.get("cloud") or {}
    pairs = [
        (c.get("access_id"), "ACCESS_ID"), (c.get("access_secret"), "ACCESS_SECRET"), (d.get("local_key"), "LOCAL_KEY"),
        (d.get("id"), "CIHAZKIMLIGI"), (d.get("ip"), "192.168.1.50"), (str(Path.home()), "/Users/KULLANICI"),
    ]
    return [(v, repl) for v, repl in pairs if v and len(v) >= 6]


def share(out_dir: Path) -> int:
    cfg_path = ROOT / "config.json"
    secrets = private_values(json.loads(cfg_path.read_text(encoding="utf-8")) if cfg_path.exists() else {})
    files: dict[str, bytes] = {f"{MENUBAR}/rooms/index.json": b'{\n  "rooms": []\n}\n'}
    for p in sorted(ROOT.rglob("*")):
        rel = p.relative_to(ROOT)
        if any(part in SKIP_DIRS for part in rel.parts) or not p.is_file() or p.name in SKIP_FILES or p.suffix == ".pyc" or is_personal(rel):
            continue
        data = p.read_bytes()
        for value, repl in secrets:   # kaynak ya da testlerde kalmış olabilecek değerler yer tutucuya çevrilir
            data = data.replace(value.encode("utf-8"), repl.encode("utf-8"))
        if rel.suffix in TEXT_SUFFIXES and "vendor" not in rel.parts:
            for pattern, repl_bytes in STALE:
                data = pattern.sub(repl_bytes, data)
        files[rel.as_posix()] = data
    leaked = [name for name, data in files.items() for value, _ in secrets if value.encode("utf-8") in data]
    if leaked:
        print(f"DURDU: gizli değer kalan dosyalar: {leaked}")
        return 1
    name = f"RoboSupurge-paylasim-{time.strftime('%Y%m%d-%H%M')}"
    zpath = out_dir / f"{name}.zip"
    with zipfile.ZipFile(zpath, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for rel, data in files.items():
            info = zipfile.ZipInfo(f"{name}/{rel}", time.localtime()[:6])
            info.external_attr = (0o755 if rel.endswith(".sh") else 0o644) << 16
            z.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED)
    print(f"paylaşım paketi: {zpath}\n{len(files)} dosya, anahtar ve kişisel veri yok")
    return 0


def main() -> int:
    args = [a for a in sys.argv[1:] if a != "--paylas"]
    out_dir = Path(args[0]) if args else Path.home() / "Desktop"
    if not out_dir.is_dir():
        out_dir = Path.home()
    if "--paylas" in sys.argv:
        return share(out_dir)
    cfg_path = ROOT / "config.json"
    if not cfg_path.exists():
        print("config.json yok; anahtarsız paket yapılmaz.")
        return 1
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    name = f"RoboSupurge-{time.strftime('%Y%m%d-%H%M')}"
    zpath = out_dir / f"{name}.zip"
    n = 0
    with zipfile.ZipFile(zpath, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for p in sorted(ROOT.rglob("*")):
            rel = p.relative_to(ROOT)
            if any(part in SKIP_DIRS for part in rel.parts) or not p.is_file() or p.name in SKIP_FILES or p.suffix == ".pyc":
                continue
            z.write(p, f"{name}/{rel.as_posix()}")
            n += 1
        z.writestr(f"{name}/ANAHTARLAR.md", keys_doc(cfg))
        n += 1
    print(f"paket: {zpath}")
    print(f"{n} dosya, {zpath.stat().st_size / 1024 / 1024:.1f} MB")
    return 0


if __name__ == "__main__":
    sys.exit(main())
