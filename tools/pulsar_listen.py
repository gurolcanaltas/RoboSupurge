"""Tuya Message Service (Pulsar) dinleyicisi: buluta gelen cihaz mesajlarını çözüp kaydeder.

    py tools/pulsar_listen.py [saniye]      (varsayılan 180)

Tuya IoT Platform > Cloud > proje > Message Service açık ve Production ortamında kural
(statusReport, devicePropertyMessage, online, offline) etkin olmalı. config.json'daki
access_id/access_secret kullanılır. Çıktı: data/pulsar/pulsar-<zaman>.jsonl (çözülmüş mesajlar).
Yalnızca okur; cihaza bir şey yazmaz.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import ssl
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

import certifi  # noqa: E402  (httpx bağımlılığı; python.org macOS Python'unda sistem sertifikaları yok)
import websockets  # noqa: E402
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes  # noqa: E402
from cryptography.hazmat.primitives.ciphers.aead import AESGCM  # noqa: E402

from robo import config  # noqa: E402

ENDPOINTS = {
    "eu": "wss://mqe.tuyaeu.com:8285/",
    "us": "wss://mqe.tuyaus.com:8285/",
    "cn": "wss://mqe.tuyacn.com:8285/",
    "in": "wss://mqe.tuyain.com:8285/",
}


def md5(s: str) -> str:
    return hashlib.md5(s.encode()).hexdigest()


def decrypt(data_b64: str, secret: str, em: str | None, t: int | None) -> str:
    raw = base64.b64decode(data_b64)
    key = secret[8:24].encode()
    if em == "aes_gcm" or em is None:
        nonce, body = raw[:12], raw[12:]
        for aad in (None, str(t).encode() if t is not None else None):
            try:
                return AESGCM(key).decrypt(nonce, body, aad).decode("utf-8")
            except Exception:  # noqa: BLE001
                continue
        if em == "aes_gcm":
            raise ValueError("AES-GCM çözülemedi")
    dec = Cipher(algorithms.AES(key), modes.ECB()).decryptor()
    out = dec.update(raw) + dec.finalize()
    return out[: -out[-1]].decode("utf-8")


async def main() -> int:
    seconds = float(sys.argv[1]) if len(sys.argv) > 1 else 180.0
    cfg = config.load()
    cloud = cfg["cloud"]
    aid, secret = cloud["access_id"], cloud["access_secret"]
    url = (ENDPOINTS.get(cloud.get("region", "eu"), ENDPOINTS["eu"])
           + f"ws/v2/consumer/persistent/{aid}/out/event/{aid}-sub?ackTimeoutMillis=3000&subscriptionType=Failover")
    headers = {"username": aid, "password": md5(aid + md5(secret))[8:24]}
    out_dir = ROOT / "data" / "pulsar"
    out_dir.mkdir(parents=True, exist_ok=True)
    out = out_dir / f"pulsar-{time.strftime('%Y%m%d-%H%M%S')}.jsonl"
    n = 0
    end = time.monotonic() + seconds
    print(f"bağlanılıyor… ({seconds:.0f} sn dinlenecek) -> {out.relative_to(ROOT)}", flush=True)
    ctx = ssl.create_default_context(cafile=certifi.where())
    async with websockets.connect(url, additional_headers=headers, ssl=ctx, ping_interval=30, open_timeout=15) as ws:
        print("bağlandı", flush=True)
        with out.open("a", encoding="utf-8") as fh:
            while (left := end - time.monotonic()) > 0:
                try:
                    msg = await asyncio.wait_for(ws.recv(), timeout=left)
                except asyncio.TimeoutError:
                    break
                m = json.loads(msg)
                if m.get("messageId"):
                    await ws.send(json.dumps({"messageId": m["messageId"]}))
                rec: dict = {"recv": time.time(), "properties": m.get("properties")}
                try:
                    payload = json.loads(base64.b64decode(m.get("payload", "")).decode("utf-8"))
                    rec["protocol"], rec["t"] = payload.get("protocol"), payload.get("t")
                    em = (m.get("properties") or {}).get("em")
                    rec["data"] = json.loads(decrypt(payload["data"], secret, em, payload.get("t")))
                except Exception as exc:  # noqa: BLE001
                    rec["error"] = f"{type(exc).__name__}: {exc}"
                    rec["raw"] = m
                fh.write(json.dumps(rec, ensure_ascii=False) + "\n")
                fh.flush()
                n += 1
                d = rec.get("data") or {}
                biz = d.get("bizCode") or ("status" if "status" in d else "?")
                codes = [s.get("code") for s in d.get("status", [])] if isinstance(d.get("status"), list) else []
                print(f"{time.strftime('%H:%M:%S')} #{n} proto={rec.get('protocol')} {biz} {codes or ''}"
                      f"{' HATA ' + rec['error'] if 'error' in rec else ''}", flush=True)
    print(f"bitti: {n} mesaj", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
