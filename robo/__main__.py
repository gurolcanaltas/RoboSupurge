"""Komut satırı arayüzü.

    py -m robo discover                 Ağdaki Tuya cihazlarını listele
    py -m robo wizard                   Kurulum: bulut kimlikleri -> localKey + DP şeması -> yerel test
    py -m robo status                   Cihaz durumunu göster (yerel ağ)
    py -m robo cmd start|pause|resume|dock|locate
    py -m robo cmd mode|suction|water --value <değer>
    py -m robo set <kod> <değer>        Ham DP gönder
    py -m robo map [--download]         Anlık harita dosyalarını getir
    py -m robo serve                    Web arayüzünü başlat
"""

from __future__ import annotations

import argparse
import asyncio
import getpass
import json
import os
import sys
import time
from typing import Any

for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError):
        pass


def _cfg():
    from . import config

    return config.load()


def _save(cfg: dict[str, Any]) -> None:
    from . import config

    config.save(cfg)


def _schema(cfg: dict[str, Any]):
    from .schema import DpSchema

    return DpSchema.from_config(cfg.get("schema"))


def _client(cfg: dict[str, Any]):
    from .lan.client import TuyaLanClient

    dev = cfg["device"]
    return TuyaLanClient(
        dev["id"], dev["ip"], dev["local_key"], port=int(dev.get("port", 6668)), dp_map=_schema(cfg).dp_map
    )


def _print_table(rows: list[list[Any]], headers: list[str]) -> None:
    widths = [max(len(str(r[i])) for r in [headers] + rows) for i in range(len(headers))]
    for idx, row in enumerate([headers] + rows):
        print("  ".join(str(v).ljust(widths[i]) for i, v in enumerate(row)))
        if idx == 0:
            print("  ".join("-" * w for w in widths))


SETUP_HINT = (
    "Yerel kontrol için localKey gerekli ve henüz yok.\n"
    "  1. iot.tuya.com'da ücretsiz bir Cloud Project açın (Data Center: Central Europe).\n"
    "  2. Project -> Devices -> Link Tuya App Account ile Smart Life hesabınızı bağlayın.\n"
    "  3. `py -m robo wizard` çalıştırın; localKey ve DP şeması otomatik alınır.\n"
    "Ayrıntılar README.md dosyasında."
)


def _require_lan(cfg: dict[str, Any]) -> bool:
    from . import config

    if config.is_lan_ready(cfg) and len(cfg["device"]["local_key"]) == 16:
        return True
    print(SETUP_HINT)
    return False


# ----------------------------------------------------------------------------
# discover
# ----------------------------------------------------------------------------


def cmd_discover(args: argparse.Namespace) -> int:
    from .lan.discovery import discover

    cfg = _cfg()
    print("Ağ dinleniyor (cihazlar yaklaşık 5 saniyede bir yayın yapar)...")
    try:
        devices = asyncio.run(discover(timeout=args.timeout))
    except OSError as exc:
        print(f"UDP dinleme başlatılamadı: {exc}")
        return 1
    if not devices:
        print("Cihaz bulunamadı. Süpürgenin açık ve aynı Wi-Fi ağında olduğundan emin olun.")
        return 1
    for d in devices:
        known = "  <- yapılandırmadaki cihaz" if d.get("gwId") == cfg["device"]["id"] else ""
        print(
            f"  {d.get('ip'):<16} id={d.get('gwId')} productKey={d.get('productKey')} "
            f"version={d.get('version')}{known}"
        )
        if d.get("gwId") == cfg["device"]["id"] and d.get("ip") != cfg["device"].get("ip"):
            cfg["device"]["ip"] = d["ip"]
            if d.get("productKey"):
                cfg["device"]["product_key"] = d["productKey"]
            _save(cfg)
            print(f"  -> config.json içindeki IP güncellendi: {d['ip']}")
    return 0


# ----------------------------------------------------------------------------
# wizard
# ----------------------------------------------------------------------------


def cmd_wizard(args: argparse.Namespace) -> int:
    from .cloud import TuyaCloudClient, TuyaCloudError
    from .lan.client import LanError

    cfg = _cfg()
    cloud_cfg = cfg["cloud"]
    access_id = args.access_id or os.environ.get("TUYA_ACCESS_ID") or cloud_cfg.get("access_id")
    access_secret = args.access_secret or os.environ.get("TUYA_ACCESS_SECRET") or cloud_cfg.get("access_secret")
    print("== 1/4: Tuya IoT Platform kimlikleri (iot.tuya.com -> Cloud Project -> Overview) ==")
    if not access_id:
        access_id = input("Access ID: ").strip()
    if not access_secret:
        access_secret = getpass.getpass("Access Secret (gizli): ").strip()
    if not access_id or not access_secret:
        print("Access ID ve Access Secret gerekli.")
        return 1
    cloud_cfg.update({"access_id": access_id, "access_secret": access_secret, "region": args.region or "eu"})

    cloud = TuyaCloudClient(access_id, access_secret, cloud_cfg["region"])
    try:
        cloud.get_token()
    except TuyaCloudError as exc:
        print(f"Buluta giriş başarısız: {exc}")
        print("Not: Proje ülkesi Türkiye (veri merkezi Central Europe) olmalı; anahtarlar projenin Overview sekmesinde.")
        return 1
    print("Bulut bağlantısı tamam.")

    print("== 2/4: Cihaz kaydı ve localKey ==")
    old_id = cfg["device"].get("id") or ""
    device_id = args.device_id or args.uid or old_id
    if not device_id:
        print("Cihaz kimliği: iot.tuya.com -> projeniz -> Devices listesindeki 'Device ID'")
        device_id = input("Device ID: ").strip()
    device = None
    if args.uid and not args.device_id:
        devices = cloud.list_devices(args.uid)
        for d in devices:
            mark = "  <- yapılandırmadaki cihaz" if d["id"] == cfg["device"]["id"] else ""
            print(f"  {d['id']}  {d.get('name')}  ({d.get('category')}){mark}")
        wanted = [d for d in devices if d["id"] == cfg["device"]["id"]]
        if not wanted and len(devices) == 1:
            wanted = devices
        if wanted:
            device = wanted[0]
    if device is None and device_id:
        try:
            device = cloud.get_device(device_id)
        except TuyaCloudError as exc:
            print(f"Cihaz bulunamadı ({exc.msg}).")
    if device is None:
        print(
            "\nBu proje, hesabınıza bağlı bir cihaz görmüyor. Sırayla deneyin:\n"
            "  1. Smart Life uygulamasına HomeDirect e-posta/şifrenizle girin; cihaz orada görünüyorsa\n"
            "     IoT Platform -> Devices -> Link Tuya App Account ile QR kodu Smart Life ile okutun.\n"
            "  2. Görünmüyorsa süpürgeyi Smart Life ile yeniden eşleştirin, sonra aynı QR adımını yapın.\n"
            "  3. Proje ülkesi Türkiye olarak seçili mi kontrol edin (veri merkezi Central Europe olur).\n"
            "Ardından `py -m robo wizard` komutunu tekrar çalıştırın."
        )
        return 1

    dev_cfg = cfg["device"]
    if device["id"] != old_id:   # başka cihaz: eski IP geçersiz, eski evin haritası arşive
        dev_cfg["ip"] = ""
    dev_cfg.update(
        {
            "id": device["id"],
            "local_key": device.get("local_key", ""),
            "name": device.get("name") or dev_cfg.get("name"),
            "category": device.get("category") or dev_cfg.get("category"),
            "product_key": device.get("product_id") or dev_cfg.get("product_key"),
            "online": device.get("online"),
        }
    )
    _save(cfg)  # sonraki adımlar başarısız olsa da kimlikler ve localKey kalsın
    if device["id"] != old_id:
        from . import devicedata

        moved = devicedata.archive(old_id)
        if moved:
            print(f"  Önceki cihazın haritaları arşivlendi: {moved}")
    print(f"  Cihaz: {dev_cfg['name']} ({dev_cfg['category']})  id={device['id']}")
    print(f"  localKey: {dev_cfg['local_key'][:4]}...{dev_cfg['local_key'][-4:]} (config.json'a kaydedildi)")

    print("== 3/4: DP şeması ==")
    specs: dict[str, Any] = {}
    try:
        specs = cloud.get_specifications(device["id"])
    except TuyaCloudError as exc:
        print(f"  Özellik listesi alınamadı ({exc.code}: {exc.msg}).")
    functions = specs.get("functions") or []
    status = specs.get("status") or []
    if not functions:
        try:
            functions = cloud.get_functions(device["id"])
        except TuyaCloudError as exc:
            print(f"  Komut listesi alınamadı ({exc.code}: {exc.msg}); şemasız devam ediliyor.")
    cfg["schema"] = {"functions": functions, "status": status}
    for f in functions:
        values = f.get("values")
        try:
            values = json.loads(values) if isinstance(values, str) else values
        except ValueError:
            pass
        if isinstance(values, dict) and "range" in values:
            shown = ", ".join(map(str, values["range"]))
        elif isinstance(values, dict):
            shown = json.dumps(values, ensure_ascii=False)
        else:
            shown = str(values or "")
        dp = f"#{f['dp_id']}" if f.get("dp_id") is not None else ""
        print(f"  {dp:<4} {f['code']:<22} {f.get('type', ''):<8} {f.get('name', ''):<24} {shown}")
    _save(cfg)

    print("== 4/4: Yerel ağdan test ==")
    if not dev_cfg.get("ip"):
        dev_cfg["ip"] = input("Cihazın IP adresi: ").strip()
        _save(cfg)
    client = _client(cfg)
    try:
        dps = asyncio.run(_status_once(client))
    except LanError as exc:
        print(f"  Yerel bağlantı başarısız: {exc}")
        print("  `py -m robo discover` ile IP'yi güncelleyip `py -m robo status` ile yeniden deneyin.")
        return 1
    print(f"  Tamam: {len(dps)} DP alındı. `py -m robo status` ile bakabilirsiniz.")
    return 0


async def _status_once(client) -> dict[str, Any]:
    try:
        await client.connect()
        return await client.status()
    finally:
        await client.close()


# ----------------------------------------------------------------------------
# status / cmd / set
# ----------------------------------------------------------------------------


def cmd_status(args: argparse.Namespace) -> int:
    from .lan.client import LanError
    from .model import VacuumStatus

    cfg = _cfg()
    schema = _schema(cfg)
    if not args.cloud and not _require_lan(cfg):
        return 1
    if args.cloud:
        from .cloud import TuyaCloudClient, TuyaCloudError

        c = cfg["cloud"]
        cloud = TuyaCloudClient(c["access_id"], c["access_secret"], c["region"])
        try:
            raw = {d["code"]: d["value"] for d in cloud.get_status(cfg["device"]["id"])}
        except TuyaCloudError as exc:
            print(f"Bulut hatası: {exc}")
            return 1
    else:
        client = _client(cfg)
        try:
            raw = asyncio.run(_status_once(client))
        except LanError as exc:
            print(f"Yerel bağlantı hatası: {exc}")
            if client.last_error is None:
                print("Not: Cihaz yanıtlıyorsa ama DP çözülemiyorsa localKey yanlış olabilir.")
            return 1

    st = VacuumStatus.from_dps(raw, schema)
    print(f"\nDurum: {st.activity}   pil={st.battery}%   mod={st.mode}   emiş={st.suction}")
    if st.fault:
        print(f"Hata kodu: {st.fault}")
    print()
    rows = []
    for code in sorted(raw, key=lambda x: (len(x), x)):
        fn = schema.known(code)
        values = fn.values if fn else None
        if isinstance(values, dict) and "range" in values:
            hint = ", ".join(map(str, values["range"]))
        elif isinstance(values, dict) and "label" in values:
            hint = "; ".join(f"{e.get('value')}={e.get('label')}" for e in values["label"] if isinstance(e, dict))
        else:
            hint = ""
        value = raw[code]
        text = json.dumps(value, ensure_ascii=False)
        if len(text) > 60:
            text = text[:57] + "..."
        rows.append([code, fn.type if fn else "?", fn.name if fn else "", text, hint])
    _print_table(rows, ["kod", "tip", "ad", "değer", "olası değerler"])
    return 0


async def _command_once(client, dps: dict[str, Any]) -> dict[str, Any]:
    try:
        await client.connect()
        await client.set_dps(dps)
        await asyncio.sleep(0.8)  # durum güncellemesinin gelmesini bekle
        try:
            return await client.status()
        except Exception:  # noqa: BLE001
            return dict(client.dps)
    finally:
        await client.close()


def cmd_cmd(args: argparse.Namespace) -> int:
    from .lan.client import LanError
    from .model import CommandError, resolve_action
    from .schema import SchemaError

    cfg = _cfg()
    if not _require_lan(cfg):
        return 1
    client = _client(cfg)
    try:
        current = asyncio.run(_status_once(client))
        dps = resolve_action(args.action, args.value, _schema(cfg), current)
        print(f"Gönderiliyor: {dps}")
        after = asyncio.run(_command_once(client, dps))
    except (LanError, CommandError, SchemaError) as exc:
        print(f"Hata: {exc}")
        return 1
    print("Cihaz yanıtı alındı. Değişen değerler:")
    for code, value in dps.items():
        print(f"  {code}: {current.get(code)!r} -> {after.get(code)!r}")
    return 0


def _parse_value(text: str) -> Any:
    low = text.strip().lower()
    if low in ("true", "false"):
        return low == "true"
    try:
        return int(text)
    except ValueError:
        try:
            return float(text)
        except ValueError:
            return text


def cmd_set(args: argparse.Namespace) -> int:
    from .lan.client import LanError
    from .schema import SchemaError

    cfg = _cfg()
    if not _require_lan(cfg):
        return 1
    value = _parse_value(args.value)
    try:
        value = _schema(cfg).validate(args.code, value)
        print(f"Gönderiliyor: {args.code} = {value!r}")
        after = asyncio.run(_command_once(_client(cfg), {args.code: value}))
    except (LanError, SchemaError) as exc:
        print(f"Hata: {exc}")
        return 1
    print(f"Cihaz değeri: {after.get(args.code)!r}")
    return 0


# ----------------------------------------------------------------------------
# map
# ----------------------------------------------------------------------------


def cmd_map(args: argparse.Namespace) -> int:
    from .cloud import TuyaCloudClient, TuyaCloudError

    cfg = _cfg()
    c = cfg["cloud"]
    if not (c.get("access_id") and c.get("access_secret")):
        print("Bulut kimlikleri yok; önce `py -m robo wizard` çalıştırın.")
        return 1
    cloud = TuyaCloudClient(c["access_id"], c["access_secret"], c["region"])
    try:
        files = cloud.realtime_map(cfg["device"]["id"])
        if args.history:
            print("\nGeçmiş kayıtlar:")
            listing = cloud.map_file_list(cfg["device"]["id"])
            for item in (listing.get("datas") or [])[: args.limit]:
                when = time.strftime("%Y-%m-%d %H:%M", time.localtime(item.get("time", 0)))
                print(f"  id={item.get('id')}  {when}")
    except TuyaCloudError as exc:
        print(f"Harita bilgisi alınamadı: {exc}")
        return 1
    if not files:
        print("Anlık harita dosyası yok. (Cihaz en az bir kez harita oluşturmuş olmalı.)")
        return 1
    from .config import MAPS_DIR

    MAPS_DIR.mkdir(parents=True, exist_ok=True)
    names = {0: "layout", 1: "route", 2: "route-incremental", 3: "planning"}
    for f in files:
        kind = f.get("map_type")
        print(f"  map_type={kind} ({names.get(kind, 'bilinmeyen')})  bağlantı 1 saat geçerli")
        if args.download:
            data = cloud.download(f["map_url"])
            out = MAPS_DIR / f"realtime-{names.get(kind, kind)}.bin"
            out.write_bytes(data)
            print(f"    indirildi: {out} ({len(data)} bayt)  ilk baytlar: {data[:16].hex()}")
    if not args.download:
        print("İndirmek için: py -m robo map --download")
    return 0


# ----------------------------------------------------------------------------
# serve
# ----------------------------------------------------------------------------


def cmd_serve(args: argparse.Namespace) -> int:
    import logging

    import uvicorn

    # sunucunun kendi kayıtları (ör. gönderilen bölge kareleri) uvicorn çıktısına düşsün
    logging.basicConfig(level=logging.INFO, format="%(levelname)s:     %(name)s: %(message)s")

    cfg = _cfg()
    host = args.host or cfg["server"]["host"]
    port = args.port or cfg["server"]["port"]
    print(f"Web arayüzü: http://{host}:{port}  (yalnızca bu bilgisayardan erişilir; LAN için bilinçli olarak --host 0.0.0.0)")
    # Açık SSE akışı (/api/events) kapanmayı sonsuza dek bekletmesin: RoboBar "Sunucuyu yeniden başlat" portu hemen alabilsin
    uvicorn.run("robo.server.app:app", host=host, port=port, log_level="info", timeout_graceful_shutdown=2)
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="robo", description="Robot süpürge kontrolü (Tuya)")
    sub = parser.add_subparsers(dest="command", required=True)

    sp = sub.add_parser("discover", help="Ağdaki Tuya cihazlarını listele")
    sp.add_argument("--timeout", type=float, default=12.0)
    sp.set_defaults(func=cmd_discover)

    sp = sub.add_parser("wizard", help="Kurulum sihirbazı")
    sp.add_argument("--access-id")
    sp.add_argument("--access-secret")
    sp.add_argument("--region", default="eu")
    sp.add_argument("--device-id")
    sp.add_argument("--uid", help="Hesaba bağlı cihazları listelemek için kullanıcı kimliği")
    sp.set_defaults(func=cmd_wizard)

    sp = sub.add_parser("status", help="Cihaz durumu")
    sp.add_argument("--cloud", action="store_true", help="Bulut üzerinden oku")
    sp.set_defaults(func=cmd_status)

    sp = sub.add_parser("cmd", help="Eylem gönder")
    sp.add_argument("action", help="start|pause|resume|dock|locate|mode|suction|water|direction|volume")
    sp.add_argument("--value")
    sp.set_defaults(func=cmd_cmd)

    sp = sub.add_parser("set", help="Ham DP değeri gönder")
    sp.add_argument("code")
    sp.add_argument("value")
    sp.set_defaults(func=cmd_set)

    sp = sub.add_parser("map", help="Harita dosyaları")
    sp.add_argument("--download", action="store_true")
    sp.add_argument("--history", action="store_true")
    sp.add_argument("--limit", type=int, default=10)
    sp.set_defaults(func=cmd_map)

    sp = sub.add_parser("serve", help="Web arayüzünü başlat")
    sp.add_argument("--host")
    sp.add_argument("--port", type=int)
    sp.set_defaults(func=cmd_serve)

    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
