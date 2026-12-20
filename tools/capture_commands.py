"""Pasif komut yakalama: uygulamadan robota giden bölge temizliği / yasak alan komutlarını kaydeder.

Robota HİÇBİR kontrol komutu göndermez. Yalnızca:
  * yerel ağ bağlantısı açar, durum sorar (DP_QUERY) ve kalp atışı yollar;
    cihazın kendiliğinden gönderdiği DP raporlarını (özellikle command_trans) kaydeder;
  * bitişte Tuya bulut günlüğünden aynı zaman aralığındaki "komut gönderildi" (tip 5)
    ve "veri raporu" (tip 7) kayıtlarını çeker.

Kullanım:
    py tools/capture_commands.py --seconds 900
    (erken bitirmek için çıktı klasöründe STOP adlı boş bir dosya oluşturun ya da Ctrl+C)

Çıktı: data/command-capture/session-<zaman>/{lan.jsonl, cloud-logs.json, summary.txt}
"""

from __future__ import annotations

import argparse
import asyncio
import base64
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

from robo import config  # noqa: E402
from robo.schema import DpSchema  # noqa: E402


def parse_frames(raw: bytes) -> list[dict]:
    """Tuya lazer süpürge çerçeveleri: aa | uzunluk(u16 BE) | yük | toplam; ab | uzunluk(u32 BE) | yük | toplam."""
    out, i = [], 0
    while i < len(raw):
        head = raw[i]
        if head == 0xAA and i + 3 <= len(raw):
            n, start = int.from_bytes(raw[i + 1 : i + 3], "big"), i + 3
        elif head == 0xAB and i + 5 <= len(raw):
            n, start = int.from_bytes(raw[i + 1 : i + 5], "big"), i + 5
        else:
            out.append({"error": "tanınmayan başlık", "rest": raw[i:].hex()})
            break
        payload = raw[start : start + n]
        csum = raw[start + n] if start + n < len(raw) else None
        out.append({
            "head": f"{head:02x}", "len": n, "cmd": f"{payload[0]:02x}" if payload else None,
            "data": payload[1:].hex(), "checksum_ok": csum == (sum(payload) & 0xFF),
        })
        i = start + n + 1
    return out


def describe(value) -> dict:
    """Ham (base64) DP değerini hex'e ve çerçevelere aç."""
    info: dict = {"value": value}
    if isinstance(value, str):
        try:
            raw = base64.b64decode(value, validate=True)
        except ValueError:
            return info
        if raw and raw[0] in (0xAA, 0xAB):
            info["hex"] = raw.hex()
            info["frames"] = parse_frames(raw)
    return info


async def lan_listen(cfg: dict, out_dir: Path, deadline: float, log) -> None:
    from robo.lan.client import LanError, TuyaLanClient

    dev = cfg["device"]
    if not dev.get("local_key"):
        log("Yerel anahtar yok; yalnızca bulut günlüğü kullanılacak.")
        return
    client = TuyaLanClient(dev["id"], dev["ip"], dev["local_key"], port=int(dev.get("port", 6668)),
                           dp_map=DpSchema.from_config(cfg.get("schema")).dp_map)
    lan_file = (out_dir / "lan.jsonl").open("a", encoding="utf-8")

    async def on_update(changed: dict, _all: dict) -> None:
        rec = {"t": time.time(), "local": time.strftime("%H:%M:%S"), "dps": {k: describe(v) for k, v in changed.items()}}
        lan_file.write(json.dumps(rec, ensure_ascii=False) + "\n")
        lan_file.flush()
        for k, v in rec["dps"].items():
            frames = v.get("frames")
            shown = " | ".join(f"cmd={f.get('cmd')} data={f.get('data')}" for f in frames) if frames else v["value"]
            log(f"[LAN {rec['local']}] {k} = {shown}")

    client.on_update = on_update
    while time.time() < deadline and not (out_dir / "STOP").exists():
        try:
            await client.connect()
            await client.status()
            log("Yerel ağ bağlantısı kuruldu; raporlar dinleniyor.")
            while client.connected and time.time() < deadline and not (out_dir / "STOP").exists():
                await asyncio.sleep(1)
        except LanError as exc:
            log(f"Yerel ağ: {exc} (10 sn sonra yeniden denenecek)")
            await asyncio.sleep(10)
        finally:
            await client.close()
    lan_file.close()


def cloud_logs(cfg: dict, start_ms: int, end_ms: int, log) -> list[dict]:
    from robo.cloud import TuyaCloudClient, TuyaCloudError

    c = cfg["cloud"]
    if not (c.get("access_id") and c.get("access_secret")):
        log("Bulut kimlikleri yok; bulut günlüğü atlandı.")
        return []
    cloud = TuyaCloudClient(c["access_id"], c["access_secret"], c["region"])
    cloud._ensure_token()
    logs, row_key = [], None
    try:
        for _ in range(20):
            query = {"start_time": start_ms, "end_time": end_ms, "size": 100, "type": "5,7"}
            if row_key:
                query["start_row_key"] = row_key
            res = cloud._request("GET", f"/v1.0/devices/{cfg['device']['id']}/logs", query=query) or {}
            logs.extend(res.get("logs") or [])
            row_key = res.get("next_row_key")
            if not res.get("has_next") or not row_key:
                break
    except TuyaCloudError as exc:
        log(f"Bulut günlüğü alınamadı: {exc}")
    finally:
        cloud.close()
    return logs


async def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--seconds", type=int, default=900, help="dinleme süresi (varsayılan 900)")
    args = ap.parse_args()

    cfg = config.load()
    out_dir = config.DATA_DIR / "command-capture" / time.strftime("session-%Y%m%d-%H%M%S")
    out_dir.mkdir(parents=True, exist_ok=True)
    summary = (out_dir / "summary.txt").open("a", encoding="utf-8")

    def log(msg: str) -> None:
        print(msg, flush=True)
        summary.write(msg + "\n")
        summary.flush()

    start = time.time()
    log(f"Yakalama başladı {time.strftime('%H:%M:%S')}; klasör: {out_dir}")
    log(f"Erken bitirmek için: {out_dir / 'STOP'} dosyasını oluşturun.")
    try:
        await lan_listen(cfg, out_dir, start + args.seconds, log)
    except asyncio.CancelledError:
        pass
    end = time.time()
    log(f"Dinleme bitti {time.strftime('%H:%M:%S')}; bulut günlüğü isteniyor…")
    logs = cloud_logs(cfg, int(start * 1000) - 60_000, int(end * 1000) + 60_000, log)
    for item in logs:
        item["decoded"] = describe(item.get("value"))
    (out_dir / "cloud-logs.json").write_text(json.dumps(logs, ensure_ascii=False, indent=2), encoding="utf-8")
    log(f"Bulut günlüğü: {len(logs)} kayıt")
    for item in sorted(logs, key=lambda x: x.get("event_time", 0)):
        d = item["decoded"]
        when = time.strftime("%H:%M:%S", time.localtime(item.get("event_time", 0) / 1000))
        shown = " | ".join(f"cmd={f.get('cmd')} data={f.get('data')}" for f in d.get("frames", [])) or d["value"]
        log(f"[BULUT {when} tip={item.get('event_id')} {item.get('event_from', '')}] {item.get('code')} = {shown}")
    summary.close()
    return 0


if __name__ == "__main__":
    try:
        sys.exit(asyncio.run(main()))
    except KeyboardInterrupt:
        sys.exit(0)
