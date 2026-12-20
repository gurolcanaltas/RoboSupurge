"""Ağdaki Tuya cihazlarını UDP 6666/6667 yayınlarından bulma.

Cihazlar yaklaşık 5 saniyede bir kendilerini yayınlar. Yayın, "genel" bir anahtarla
AES-128-ECB ile şifrelenmiştir; çözülünce şu türde JSON çıkar::

    {"ip":"192.168.1.50","gwId":"bf4b...","active":2,"ablilty":0,
     "encrypt":true,"productKey":"vx6c...","version":"3.3"}
"""

from __future__ import annotations

import asyncio
import json
from hashlib import md5
from typing import Any

from . import protocol as p

# tuya-convert'den: UDP yayınlarını şifrelemek için kullanılan sabit anahtar
UDP_KEY = md5(b"yGAdlopoPVldABfn").digest()
DISCOVERY_PORTS = (6666, 6667)
APP_PORT = 7000


def decode_udp(msg: bytes) -> dict[str, Any] | None:
    """UDP yayınını çözmeyi dene; çözemezse None."""
    payload = msg
    try:
        frame = p.parse_frame(msg)
        if frame is not None:
            payload = frame.payload
    except p.ProtocolError:
        # Çerçevesiz, ham şifreli yayın da olabilir; olduğu gibi dene
        payload = msg
    if payload.startswith(b"{"):
        text = payload.decode("utf-8", errors="replace").strip("\x00")
    else:
        try:
            text = p.aes_decrypt(UDP_KEY, payload).decode("utf-8")
        except (p.ProtocolError, UnicodeDecodeError):
            return None
    try:
        data = json.loads(text)
    except ValueError:
        return None
    return data if isinstance(data, dict) else None


class _Listener(asyncio.DatagramProtocol):
    def __init__(self, found: dict[str, dict[str, Any]], queue: asyncio.Queue) -> None:
        self.found = found
        self.queue = queue

    def datagram_received(self, data: bytes, addr: tuple) -> None:
        decoded = decode_udp(data)
        if not decoded:
            return
        device_id = decoded.get("gwId") or decoded.get("devId")
        if not device_id:
            return  # Uygulamanın arama yayını gibi cihaz olmayan mesajlar
        decoded["ip"] = decoded.get("ip") or addr[0]
        self.found[device_id] = decoded
        self.queue.put_nowait(device_id)


async def discover(timeout: float = 12.0, probe: bool = True) -> list[dict[str, Any]]:
    """``timeout`` süresince dinle; bulunan cihazların listesini döndür.

    İlk bulgu genelde 5 saniye içinde gelir; erken bitirmek için ilk cihaz
    gelmesinden sonra 1 saniye daha dinlenir.
    """
    found: dict[str, dict[str, Any]] = {}
    queue: asyncio.Queue = asyncio.Queue()
    loop = asyncio.get_running_loop()
    transports = []
    for port in DISCOVERY_PORTS:
        transport, _ = await loop.create_datagram_endpoint(
            lambda: _Listener(found, queue), local_addr=("0.0.0.0", port)
        )
        transports.append(transport)

    async def probe_once() -> None:
        # Uygulamanın cihaz arama yayınına benzer bir sorgu gönder; cihazlar
        # periyodik yayın beklenmeden yanıtlar.
        writer = None
        try:
            writer, _ = await loop.create_datagram_endpoint(
                asyncio.DatagramProtocol, remote_addr=("255.255.255.255", APP_PORT)
            )
            writer.sendto(b'{"from":"app"}')
        except OSError:
            pass
        finally:
            if writer:
                writer.close()

    try:
        if probe:
            await probe_once()
        deadline = loop.time() + timeout
        first_seen: float | None = None
        while True:
            remaining = deadline - loop.time()
            if remaining <= 0:
                break
            try:
                await asyncio.wait_for(queue.get(), min(remaining, 1.0))
            except asyncio.TimeoutError:
                if first_seen is not None and loop.time() - first_seen > 1.0:
                    break
                continue
            if first_seen is None:
                first_seen = loop.time()
            # Yeni cihaz gelmeye devam edebilir; kısa süre daha dinle
    finally:
        for transport in transports:
            transport.close()
    return list(found.values())
