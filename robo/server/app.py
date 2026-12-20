"""Web arayüzü ve API servisi (FastAPI).

Tarayıcı <-> (REST + SSE) <-> VacuumService <-> Tuya LAN 3.3 (TCP 6668)
                                      |
                                      +--> Tuya Cloud API (harita dosyaları; yerel ağdan
                                           ulaşılamadığında komut ve durum)

Komutlar önce yerel ağdan denenir. localKey yoksa ya da cihaza yerel ağdan
ulaşılamıyorsa (örneğin sunucu evin dışındaysa) aynı komut bulut API'si ile
gönderilir. DP'ler her iki yolda da kod adıyla (``power_go`` gibi) taşınır.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import math
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .. import config, livepose, rooms as roomlib, zones as zonelib, zonetools
from ..cloud import TuyaCloudClient, TuyaCloudError
from ..lan.client import LanError, TuyaLanClient
from ..mapdata import MapFormatError, decode_tuya_map
from ..model import ACTIVITY_LABELS, CommandError, VacuumStatus, resolve_action
from ..schema import DpSchema, SchemaError
from .mapedit import MapEditor, register as register_mapedit
from .setup import register as register_setup

log = logging.getLogger("robo.server")
STATIC_DIR = Path(__file__).resolve().parent / "static"
MAP_TYPES = {0: "layout", 1: "route", 2: "route-incremental", 3: "planning"}


class CommandRequest(BaseModel):
    action: str
    value: Any = None


class MoveRequest(BaseModel):
    direction: str


class ZonesRequest(BaseModel):
    zones: list[list[float]] = Field(max_length=roomlib.MAX_RECTS)  # [x1, y1, x2, y2] mm, robotun güncel harita çerçevesi
    suction: str | None = None
    passes: int = 1


class RoomRequest(BaseModel):
    room_id: int
    suction: str | None = None
    passes: int = 1


SUCTION_LEVELS = ("gentle", "normal", "strong")
MIN_ZONE_MM = 300  # bir kenar en az 30 cm


class DpRequest(BaseModel):
    code: str
    value: Any = None


class VacuumService:
    """Cihaz bağlantisini, son durumu ve aboneleri tutar."""

    def __init__(self) -> None:
        self.cfg: dict[str, Any] = config.load()
        self._cfg_mtime: float = self._mtime()
        self.schema = DpSchema.from_config(self.cfg.get("schema"))
        self.client: TuyaLanClient | None = None
        self.dps: dict[str, Any] = {}
        self.error: str | None = None
        self.last_update: float | None = None
        self.subscribers: set[asyncio.Queue] = set()
        self.via: str | None = None  # son durumun geldiği yol: "lan" | "cloud"
        self._cloud: TuyaCloudClient | None = None
        self._last_cloud_move: tuple[Any, float] = (None, 0.0)
        self._tasks: list[asyncio.Task] = []
        self._lock = asyncio.Lock()
        self.ready = asyncio.Event()  # cihazdan ilk durum alındı
        self.zone_settle = 5.0  # 0x3a'dan sonra durum kontrolüne kadar bekleme (sn)
        self.zone_timing = zonetools.Timing(zone_settle=5.0)  # yasak alan sorgu/gönderim beklemeleri (testlerde 0)
        self._live: dict[str, Any] | None = None
        self._live_fetch = 0.0
        self._live_change = 0.0
        self._live_last_pt: tuple[float, float] | None = None
        self._live_request_at = 0.0
        self._live_lock = asyncio.Lock()
        self._live_act: str | None = None
        self._zone_lock = asyncio.Lock()
        self._rooms_cache: dict[str, Any] | None = None
        self._room_info: dict[int, dict] = {}

    # ------------------------------------------------------------------
    # Yapılandırma
    # ------------------------------------------------------------------

    def _mtime(self) -> float:
        return config.CONFIG_PATH.stat().st_mtime if config.CONFIG_PATH.exists() else 0.0

    def reload_if_changed(self) -> None:
        """config.json değiştiyse yeniden yükle (sihirbaz çalıştırılmış olabilir)."""
        if self._mtime() == self._cfg_mtime:
            return
        self._cfg_mtime = self._mtime()
        self.cfg = config.load()
        self.schema = DpSchema.from_config(self.cfg.get("schema"))
        if self.client is not None:
            self.client.dp_map = self.schema.dp_map
        if self._cloud is not None:
            self._cloud.close()
            self._cloud = None  # kimlikler değişmiş olabilir
        # Döngü her turda lan_ready/cloud_ready'yi yeniden okur; yeniden başlatmaya gerek yok
        self.publish()

    async def apply_config(self) -> None:
        """Kurulum ekranından yeni hesap/cihaz kaydedildi: eski cihaza ait her şeyi bırak."""
        async with self._lock:
            client, self.client = self.client, None
            if client is not None:
                await client.close()
            self.dps, self.error, self.via, self.last_update = {}, None, None, None
            self.ready.clear()
            self._live, self._live_last_pt, self._live_change, self._live_fetch = None, None, 0.0, 0.0
            self._rooms_cache = None
            self._room_info.clear()
            if self._cloud is not None:
                self._cloud.close()
                self._cloud = None
            self._cfg_mtime = None
            self.reload_if_changed()

    @property
    def lan_ready(self) -> bool:
        return config.is_lan_ready(self.cfg) and len(self.cfg["device"]["local_key"]) == 16

    @property
    def connected(self) -> bool:
        return bool(self.client and self.client.connected)

    @property
    def cloud_ready(self) -> bool:
        return config.is_cloud_ready(self.cfg) and bool(self.cfg["device"].get("id"))

    def cloud(self) -> TuyaCloudClient | None:
        """Paylaşılan bulut istemcisi (belirteç istekler arasında yeniden kullanılır)."""
        if not config.is_cloud_ready(self.cfg):
            return None
        if self._cloud is None:
            c = self.cfg["cloud"]
            self._cloud = TuyaCloudClient(c["access_id"], c["access_secret"], c.get("region", "eu"))
        return self._cloud

    # ------------------------------------------------------------------
    # Yaşam döngüsü
    # ------------------------------------------------------------------

    async def start(self) -> None:
        self._tasks = [asyncio.create_task(self._run()), asyncio.create_task(self._live_request_loop())]

    async def stop(self) -> None:
        for task in self._tasks:
            task.cancel()
        if self.client:
            await self.client.close()
        if self._cloud is not None:
            self._cloud.close()

    async def _run(self) -> None:
        """Bağlan; koparsa yeniden dene; periyodik olarak tazele.

        Yerel ağ kullanılamıyorsa ve arayüz açıksa durum seyrek aralıkla buluttan alınır.
        """
        poll = float((self.cfg.get("server") or {}).get("poll_seconds", 30))
        last_cloud_poll = 0.0

        async def cloud_poll_if_due() -> None:
            nonlocal last_cloud_poll
            interval = float((self.cfg.get("server") or {}).get("cloud_poll_seconds", 120))
            if self.cloud_ready and self.subscribers and time.monotonic() - last_cloud_poll >= interval:
                last_cloud_poll = time.monotonic()
                try:
                    await self._cloud_status()
                except HTTPException:
                    pass  # hata self.error'a yazıldı ve yayınlandı

        while True:
            if not self.lan_ready:
                await cloud_poll_if_due()
                await asyncio.sleep(2)
                continue
            try:
                if self.client is None:
                    dev = self.cfg["device"]
                    self.client = TuyaLanClient(
                        dev["id"], dev["ip"], dev["local_key"], port=int(dev.get("port", 6668)),
                        dp_map=self.schema.dp_map,
                    )
                    self.client.on_update = self._on_update
                client = self.client   # apply_config araya girip self.client'ı boşaltabilir
                if not client.connected:
                    await client.connect()
                await client.status()
                if client is not self.client:
                    continue
                self.error = None
                self.via = "lan"
                self.ready.set()
                self.publish()
                for _ in range(int(poll / 1.0) if poll else 30):
                    await asyncio.sleep(1)
                    if client is not self.client or not client.connected:
                        break
            except asyncio.CancelledError:
                raise
            except (LanError, OSError) as exc:
                if self.cloud_ready:
                    await cloud_poll_if_due()  # yerel ağ yok (ev dışı): durumu buluttan al
                else:
                    self.error = str(exc)
                    self.publish()
                await asyncio.sleep(5)

    async def _on_update(self, changed: dict[str, Any], merged: dict[str, Any]) -> None:
        self.dps = merged
        self.last_update = time.time()
        self.via = "lan"
        self.publish()

    async def _cloud_status(self) -> dict[str, Any]:
        """Güncel DP değerlerini buluttan al (``[{code, value}]`` -> ``{code: value}``)."""
        cloud = self.cloud()
        if cloud is None or not self.cloud_ready:
            raise HTTPException(400, "Bulut kimlikleri yok (`py -m robo wizard`)")
        try:
            items = await asyncio.to_thread(cloud.get_status, self.cfg["device"]["id"])
        except (TuyaCloudError, OSError) as exc:
            self.error = f"Bulut: {exc}"
            self.publish()
            raise HTTPException(502, self.error) from exc
        except Exception as exc:  # noqa: BLE001  (httpx ağ hataları)
            self.error = f"Bulut bağlantısı kurulamadı: {exc}"
            self.publish()
            raise HTTPException(502, self.error) from exc
        self.dps = {**self.dps, **{i["code"]: i.get("value") for i in items if isinstance(i, dict) and "code" in i}}
        self.last_update = time.time()
        self.error = None
        self.via = "cloud"
        self.ready.set()
        self.publish()
        return self.dps

    # ------------------------------------------------------------------
    # Durum
    # ------------------------------------------------------------------

    async def wait_ready(self, timeout: float = 3.0) -> None:
        """İlk durum gelmesini en fazla ``timeout`` saniye bekle."""
        if not self.lan_ready and self.cloud_ready and not self.dps:
            try:
                await asyncio.wait_for(self._cloud_status(), timeout + 5)
            except (HTTPException, asyncio.TimeoutError):
                pass
        elif self.lan_ready and not self.dps:
            try:
                await asyncio.wait_for(self.ready.wait(), timeout)
            except asyncio.TimeoutError:
                pass

    def state(self) -> dict[str, Any]:
        self.reload_if_changed()
        st = VacuumStatus.from_dps(self.dps, self.schema)
        dev = self.cfg["device"]
        return {
            "device": {"id": dev.get("id"), "name": dev.get("name"), "ip": dev.get("ip"), "category": dev.get("category")},
            "configured": self.lan_ready or self.cloud_ready,
            "lan_ready": self.lan_ready,
            "cloud_ready": self.cloud_ready,
            "connected": self.connected or (self.via == "cloud" and self.error is None),
            "via": self.via,
            "error": self.error,
            "last_update": self.last_update,
            "activity": st.activity,
            "activity_label": ACTIVITY_LABELS.get(st.activity, st.activity),
            "battery": st.battery,
            "fault": st.fault,
            "status": st.status,
            "mode": st.mode,
            "suction": st.suction,
            "water_level": st.water_level,
            "clean_time_min": st.clean_time_min,
            "clean_area_m2": st.clean_area_m2,
            "charging": st.charging,
            "paused": st.paused,
            "volume": st.volume,
            "dps": self.dps,
            "schema": self.schema.to_config(),
        }

    def publish(self) -> None:
        """Abonelere (SSE) güncel durumu ilet; kuyruk doluysa atla."""
        if not self.subscribers:
            return
        data = json.dumps(self.state(), ensure_ascii=False, default=str)
        for queue in list(self.subscribers):
            try:
                queue.put_nowait(data)
            except asyncio.QueueFull:
                pass

    async def subscribe(self):
        queue: asyncio.Queue = asyncio.Queue(maxsize=64)
        self.subscribers.add(queue)
        try:
            yield f"data: {json.dumps(self.state(), ensure_ascii=False, default=str)}\n\n"
            while True:
                data = await queue.get()
                yield f"data: {data}\n\n"
        except asyncio.CancelledError:
            pass
        finally:
            self.subscribers.discard(queue)

    # ------------------------------------------------------------------
    # Komutlar
    # ------------------------------------------------------------------

    async def _ensure_connected(self) -> TuyaLanClient:
        if not self.lan_ready:
            raise HTTPException(400, "Yerel kontrol için kurulum tamamlanmadı (localKey yok)")
        async with self._lock:
            dev = self.cfg["device"]
            if self.client is None:
                self.client = TuyaLanClient(
                    dev["id"], dev["ip"], dev["local_key"], port=int(dev.get("port", 6668)),
                    dp_map=self.schema.dp_map,
                )
                self.client.on_update = self._on_update
            if not self.client.connected:
                try:
                    await self.client.connect()
                except LanError as exc:
                    raise HTTPException(503, f"Cihaza bağlanılamadı: {exc}") from exc
            return self.client

    async def refresh(self) -> dict[str, Any]:
        self._require_ready()
        if self.lan_ready:
            try:
                client = await self._ensure_connected()
                await client.status()
                self.error = None
                self.via = "lan"
                self.publish()
                return self.state()
            except (HTTPException, LanError) as exc:
                if not self.cloud_ready:
                    self.error = str(getattr(exc, "detail", exc))
                    raise HTTPException(503, self.error) from exc
                log.info("Yerel ağ kullanılamadı (%s); buluttan soruluyor", exc)
        await self._cloud_status()
        return self.state()

    async def command(self, action: str, value: Any = None) -> dict[str, Any]:
        self._require_ready()
        try:
            dps = resolve_action(action, value, self.schema, self.dps)
        except (CommandError, SchemaError) as exc:
            raise HTTPException(400, str(exc)) from exc
        return {"sent": dps, **(await self._send(dps))}

    async def move(self, direction: str) -> dict[str, Any]:
        """Manuel hareket dürtüsü. Arayüz tuş basılıyken bunu sık aralıkla çağırır.

        Hız için onay ve durum beklenmez. Bulutta çağrı kotası korunsun diye
        aynı yön en fazla saniyede bir gönderilir ("stop" hep gönderilir).
        """
        self._require_ready()
        try:
            dps = resolve_action("direction", direction, self.schema, self.dps)
        except (CommandError, SchemaError) as exc:
            raise HTTPException(400, str(exc)) from exc
        if self.lan_ready:
            try:
                client = await self._ensure_connected()
                await client.set_dps(dps, wait_ack=False)
                self.via = "lan"
                return {"sent": dps, "via": "lan"}
            except (HTTPException, LanError) as exc:
                if not self.cloud_ready:
                    raise HTTPException(503, str(getattr(exc, "detail", exc))) from exc
        value = next(iter(dps.values()))
        now = time.monotonic()
        last_value, last_at = self._last_cloud_move
        if value != "stop" and value == last_value and now - last_at < 1.0:
            return {"sent": dps, "via": "cloud", "throttled": True}
        self._last_cloud_move = (value, now)
        cloud = self.cloud()
        try:
            await asyncio.to_thread(
                cloud.send_commands, self.cfg["device"]["id"], [{"code": c, "value": v} for c, v in dps.items()]
            )
        except Exception as exc:  # noqa: BLE001
            raise HTTPException(502, f"Bulut komutu gönderilemedi: {exc}") from exc
        self.via = "cloud"
        return {"sent": dps, "via": "cloud"}

    async def set_dp(self, code: str, value: Any) -> dict[str, Any]:
        self._require_ready()
        try:
            value = self.schema.validate(code, value)
        except SchemaError as exc:
            raise HTTPException(400, str(exc)) from exc
        return await self._send({code: value})

    def _require_ready(self) -> None:
        if not self.lan_ready and not self.cloud_ready:
            raise HTTPException(
                400, "Önce kurulumu tamamlayın: localKey ve bulut kimlikleri yok (`py -m robo wizard`)"
            )

    async def _send(self, dps: dict[str, Any]) -> dict[str, Any]:
        """Önce yerel ağ; ulaşılamazsa (ve bulut kimlikleri varsa) bulut."""
        if self.lan_ready:
            try:
                return await self._send_lan(dps)
            except HTTPException as exc:
                if not self.cloud_ready:
                    raise
                log.info("Yerel ağ kullanılamadı (%s); komut buluttan gönderiliyor", exc.detail)
        return await self._send_cloud(dps)

    async def _send_lan(self, dps: dict[str, Any]) -> dict[str, Any]:
        client = await self._ensure_connected()
        try:
            await client.set_dps(dps)
        except LanError as exc:
            raise HTTPException(503, str(exc)) from exc
        self.via = "lan"
        await asyncio.sleep(0.6)
        try:
            await client.status()
        except LanError:
            pass  # cihaz güncellemeyi kendisi gönderebilir
        self.publish()
        return self.state()

    async def _send_cloud(self, dps: dict[str, Any]) -> dict[str, Any]:
        cloud = self.cloud()
        if cloud is None:
            raise HTTPException(400, "Bulut kimlikleri yok (`py -m robo wizard`)")
        commands = [{"code": code, "value": value} for code, value in dps.items()]
        try:
            ok = await asyncio.to_thread(cloud.send_commands, self.cfg["device"]["id"], commands)
        except TuyaCloudError as exc:
            if str(exc.code) == "2001":
                raise HTTPException(503, "Cihaz çevrimdışı (bulut cihaza ulaşamıyor)") from exc
            raise HTTPException(502, f"Bulut komutu reddetti: {exc}") from exc
        except Exception as exc:  # noqa: BLE001  (httpx ağ hataları)
            raise HTTPException(502, f"Bulut bağlantısı kurulamadı: {exc}") from exc
        if not ok:
            raise HTTPException(502, "Bulut komutu kabul etmedi")
        # Bulut cihazdan yeni değeri birkaç saniye içinde alır; iyimser olarak uygula
        self.dps = {**self.dps, **dps}
        self.last_update = time.time()
        self.error = None
        self.via = "cloud"
        self.publish()
        await asyncio.sleep(1.5)
        try:
            await self._cloud_status()
        except HTTPException:
            pass  # komut gitti; durum sonraki yoklamada gelir
        return self.state()

    # ------------------------------------------------------------------
    # Bölge / oda temizliği (tools/send_zones.py ile aynı yol: bulut command_trans 0x3a)
    # ------------------------------------------------------------------

    def room_map(self) -> dict[str, Any]:
        try:
            return roomlib.load_room_map()
        except (OSError, ValueError) as exc:
            raise HTTPException(503, "Oda haritası okunamadı (room-map.json eksik/bozuk); haritayı yeniden kurun") from exc

    def room_info(self, room_id: int) -> dict[str, Any]:
        """Oda dikdörtgenleri (harita çalışma sırasında değişmediği için önbellekli)."""
        if room_id not in self._room_info:
            self._room_info[room_id] = roomlib.room_rects(self.room_map(), room_id)
        return self._room_info[room_id]

    def rooms_preview(self) -> dict[str, Any]:
        if self._rooms_cache is not None:
            return self._rooms_cache
        rm = self.room_map()
        out = []
        for r in rm["rooms"] + [{"id": 0, "name": "Room0", "pos": None}]:
            try:
                info = self.room_info(r["id"])
            except KeyError:
                continue
            out.append({"id": r["id"], "name": r["name"], "area_m2": info["area_m2"], "coverage": info["coverage"],
                        "zones_mm": [[round(v * 1000) for v in z] for z in info["rects"]]})
        self._rooms_cache = {"extent_mm": [round(v, 1) for v in self._extent_mm()], "rooms": out, "note": "Oda segmenti komutu yok; oda, zemin hücrelerini örten bölge dikdörtgenlerine çevrilir"}
        return self._rooms_cache

    def _extent_mm(self) -> tuple[float, float, float, float]:
        rm = self.room_map()
        return (rm["x0"] * 1000, (rm["yTop"] - rm["h"] * rm["cell"]) * 1000, (rm["x0"] + rm["w"] * rm["cell"]) * 1000, rm["yTop"] * 1000)

    async def _zone_tool(self, fn, *args) -> dict[str, Any]:
        """Yasak alan sorgu/gönderim: bulut gerekir, bölge kilidi paylaşılır (aynı anda tek iş: 409)."""
        if not self.cloud_ready:
            raise HTTPException(400, "Yasak alanlar bulut kimlikleri gerektirir (`py -m robo wizard`)")
        if self._zone_lock.locked():
            raise HTTPException(409, "Başka bir robot işlemi sürüyor")
        async with self._zone_lock:
            try:
                return await asyncio.to_thread(fn, self.cloud(), self.cfg["device"]["id"], *args)
            except zonetools.ZoneToolError as exc:
                raise HTTPException(502, str(exc)) from exc
            except zonelib.ZoneError as exc:
                raise HTTPException(400, str(exc)) from exc
            except TuyaCloudError as exc:
                if str(exc.code) == "2001":
                    raise HTTPException(503, "Cihaz çevrimdışı (bulut cihaza ulaşamıyor)") from exc
                raise HTTPException(502, f"Bulut komutu reddetti: {exc}") from exc
            except Exception as exc:  # noqa: BLE001  (httpx ağ hataları)
                raise HTTPException(502, f"Bulut bağlantısı kurulamadı: {exc}") from exc

    async def forbidden_query(self) -> dict[str, Any]:
        """Robottaki yasak alanları oku (0x39). Robotu hareket ettirmez."""
        return await self._zone_tool(lambda c, d: zonetools.query(c, d, self.zone_timing))

    async def forbidden_send(self, items: Any) -> dict[str, Any]:
        """Yasak alanları gönder (0x38; robottaki listenin YERİNE geçer). ``items``: [{x1,y1,x2,y2 (mm), name}]."""
        try:
            rects = zonetools.validate_forbidden(items, self._extent_mm())
        except zonetools.ZoneToolError as exc:
            raise HTTPException(400, str(exc)) from exc
        return await self._zone_tool(lambda c, d: zonetools.send_forbidden(c, d, rects, self.zone_timing))

    async def clean_zones(self, zones_mm: list[list[float]], suction: str | None = None, passes: int = 1) -> dict[str, Any]:
        """Bölge temizliği (0x3a). ``suction`` verilmezse tools/send_zones.py gibi "normal" gönderilir (her zaman ayarlanır).

        Aynı anda tek iş: sürüyorsa 409. Komuttan sonra durum buluttan okunamazsa ``confirmed: false`` döner ve
        ``mode=zone`` GÖNDERİLMEZ (eski durumla karar verilmez).
        """
        if not self.cloud_ready:
            raise HTTPException(400, "Bölge temizliği bulut kimlikleri gerektirir (`py -m robo wizard`)")
        if not 1 <= len(zones_mm) <= roomlib.MAX_RECTS:
            raise HTTPException(400, f"1 ile {roomlib.MAX_RECTS} arasında bölge gerekli")
        if passes not in (1, 2, 3):
            raise HTTPException(400, "Geçiş sayısı 1-3 olmalı")
        suction = suction or "normal"
        if suction not in SUCTION_LEVELS:
            raise HTTPException(400, f"Emiş gücü geçersiz: {suction}")
        ext = self._extent_mm()
        rects = []
        for z in zones_mm:
            if len(z) != 4 or not all(math.isfinite(v) for v in z):
                raise HTTPException(400, "Bölge [x1, y1, x2, y2] (mm) olmalı")
            # harita kapsamına kırp (kapsam dışı bölge robot haritasında anlamsız)
            x1, x2 = max(ext[0], min(z[0], z[2])), min(ext[2], max(z[0], z[2]))
            y1, y2 = max(ext[1], min(z[1], z[3])), min(ext[3], max(z[1], z[3]))
            if x2 - x1 < MIN_ZONE_MM - 1e-6 or y2 - y1 < MIN_ZONE_MM - 1e-6:
                raise HTTPException(400, "Bölge çok küçük ya da harita dışında (en az 30 cm)")
            rects.append(zonelib.rect(x1 / 1000, y1 / 1000, x2 / 1000, y2 / 1000))
        log.info("Bölge temizliği isteği: %d bölge (m, robot çerçevesi) %s, emiş %s, %d geçiş",
                 len(rects), [[round(p[0][0], 2), round(p[0][1], 2), round(p[2][0], 2), round(p[2][1], 2)] for p in rects], suction, passes)
        try:
            frame = zonelib.encode_zone_clean(rects, passes)
        except zonelib.ZoneError as exc:
            raise HTTPException(400, str(exc)) from exc
        if self._zone_lock.locked():
            raise HTTPException(409, "Başka bir bölge temizliği gönderiliyor")
        async with self._zone_lock:
            return await self._send_zone_job(frame, len(rects), passes, suction)

    async def _send_zone_job(self, frame: bytes, n: int, passes: int, suction: str) -> dict[str, Any]:
        cloud = self.cloud()
        device_id = self.cfg["device"]["id"]

        async def send(commands: list[dict[str, Any]]) -> None:
            try:
                ok = await asyncio.to_thread(cloud.send_commands, device_id, commands)
            except TuyaCloudError as exc:
                if str(exc.code) == "2001":
                    raise HTTPException(503, "Cihaz çevrimdışı (bulut cihaza ulaşamıyor)") from exc
                raise HTTPException(502, f"Bulut komutu reddetti: {exc}") from exc
            except Exception as exc:  # noqa: BLE001
                raise HTTPException(502, f"Bulut bağlantısı kurulamadı: {exc}") from exc
            if not ok:
                raise HTTPException(502, "Bulut komutu kabul etmedi")

        async def fresh_status() -> str | None:
            """Komuttan SONRA buluttan okunan durum; okunamazsa None (eski dps kullanılmaz)."""
            try:
                return (await self._cloud_status()).get("status")
            except HTTPException:
                return None

        await send([{"code": "suction", "value": suction}])
        await send([{"code": "command_trans", "value": zonelib.b64(frame)}])
        started_with, confirmed = "0x3a", True
        await asyncio.sleep(self.zone_settle)
        status = await fresh_status()
        if status is None:
            confirmed = False
        elif status in ("charge_done", "standby", "charging", "sleep"):
            # tools/send_zones.py ile aynı: bölgeyi kaydedip başlatmak için mod=zone
            await send([{"code": "mode", "value": "zone"}])
            started_with = "0x3a + mode=zone"
            await asyncio.sleep(self.zone_settle)
            status = await fresh_status()
        return {"ok": True, "confirmed": confirmed, "zones": n, "passes": passes, "suction": suction, "started_with": started_with,
                "frame_hex": frame.hex(), "status": status,
                "mode": self.dps.get("mode") if status is not None else None,
                **({} if confirmed else {"warning": "Bölge gönderildi ama robotun başladığı doğrulanamadı (durum okunamadı)"})}

    async def clean_room(self, room_id: int, suction: str | None = None, passes: int = 1) -> dict[str, Any]:
        try:
            info = self.room_info(room_id)
        except KeyError as exc:
            raise HTTPException(404, str(exc)) from exc
        zones_mm = [[round(v * 1000) for v in z] for z in info["rects"]]
        return {**(await self.clean_zones(zones_mm, suction, passes)), "room_id": room_id, "coverage": info["coverage"]}

    # ------------------------------------------------------------------
    # Canlı konum (bulut realtime-map rota dosyası)
    # ------------------------------------------------------------------

    LIVE_TTL_ACTIVE, LIVE_TTL_IDLE, LIVE_STALE_S, LIVE_REQUEST_EVERY = 2.5, 30.0, 45.0, 30.0

    async def live_pose(self) -> dict[str, Any]:
        """Yalnızca okur (cihaza yazmaz). İlk gözlem, nokta gerçekten değişene kadar yaşı bilinmeyen/eski sayılır."""
        st = VacuumStatus.from_dps(self.dps, self.schema)
        active = st.activity in ("cleaning", "returning")
        async with self._live_lock:
            now = time.time()
            if st.activity != self._live_act:
                self._live_act = st.activity
                if active:
                    self._live = None  # etkin duruma geçişte önbelleği at
            ttl = self.LIVE_TTL_ACTIVE if active else self.LIVE_TTL_IDLE
            if self._live is None or now - self._live_fetch >= ttl:
                self._live_fetch = now
                self._live = await self._fetch_live(now)
            live = dict(self._live)
            changed = self._live_change
        live["active"] = active
        live["age_s"] = round(now - changed, 1) if live.get("x") is not None and changed else None
        live["stale"] = live.get("x") is None or live["age_s"] is None or live["age_s"] > self.LIVE_STALE_S
        live["ts"] = now
        return live

    async def _live_request_loop(self) -> None:
        while True:
            await asyncio.sleep(5)
            try:
                await self._maybe_request_path()
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001
                log.exception("get_path döngüsü")

    async def _maybe_request_path(self) -> None:
        """İsteğe bağlı: cihaza ``request=get_path`` yazar. Yalnızca config server.live_request açıksa,
        robot temizlerken ve en çok 30 sn'de bir; arka plan görevidir, GET /api/live/pose'tan çağrılmaz."""
        if not (self.cfg.get("server") or {}).get("live_request"):
            return
        if VacuumStatus.from_dps(self.dps, self.schema).activity != "cleaning":
            return
        if time.time() - self._live_request_at < self.LIVE_REQUEST_EVERY:
            return
        self._live_request_at = time.time()
        try:
            await self._send({"request": "get_path"})
        except HTTPException as exc:
            log.info("get_path isteği gönderilemedi: %s", exc.detail)

    async def _fetch_live(self, now: float) -> dict[str, Any]:
        base = {"x": None, "y": None, "theta": None, "path": [], "source": "cloud-realtime-map"}
        cloud = self.cloud()
        if cloud is None:
            return {**base, "source": "none", "reason": "Bulut kimlikleri yok"}
        try:
            files = await asyncio.to_thread(cloud.realtime_map, self.cfg["device"]["id"])
            routes = [f for f in files if f.get("map_url") and f.get("map_type") in (1, 0)]
            if not routes:
                return {**base, "reason": "Bulutta anlık rota dosyası yok"}
            data = await asyncio.to_thread(cloud.download, routes[0]["map_url"])
            pts = livepose.path_m(await asyncio.to_thread(decode_tuya_map, data))
        except MapFormatError as exc:
            return {**base, "reason": f"Rota dosyası çözülemedi: {exc}"}
        except Exception as exc:  # noqa: BLE001
            log.info("Canlı rota alınamadı (%s)", type(exc).__name__)
            return {**base, "reason": "Bulut rota isteği başarısız"}
        if not pts:
            return {**base, "reason": "Rota boş"}
        if pts[-1] != self._live_last_pt:
            if self._live_last_pt is not None:   # ilk gözlem değişim sayılmaz: yaş bilinmiyor
                self._live_change = now
            self._live_last_pt = pts[-1]
        return {**base, "x": round(pts[-1][0], 3), "y": round(pts[-1][1], 3),
                "theta": livepose.heading(pts), "path": livepose.downsample(pts)}

    # ------------------------------------------------------------------
    # Harita
    # ------------------------------------------------------------------

    async def map_realtime(self) -> dict[str, Any]:
        cloud = self.cloud()
        if cloud is None:
            raise HTTPException(400, "Harita için bulut kimlikleri gerekli (`py -m robo wizard`)")
        device_id = self.cfg["device"]["id"]
        try:
            files = await asyncio.to_thread(cloud.realtime_map, device_id)
            config.MAPS_DIR.mkdir(parents=True, exist_ok=True)
            out = []
            for f in files:
                item = {"map_type": f.get("map_type"), "name": MAP_TYPES.get(f.get("map_type"), "unknown")}
                if f.get("map_url"):
                    data = await asyncio.to_thread(cloud.download, f["map_url"])
                    path = config.MAPS_DIR / f"realtime-{item['name']}.bin"
                    path.write_bytes(data)
                    item.update(
                        size=len(data),
                        sha256=hashlib.sha256(data).hexdigest()[:16],
                        head_hex=data[:24].hex(),
                        url=f"/api/map/file/{path.name}",
                    )
                out.append(item)
            return {"ok": True, "files": out, "fetched_at": time.time()}
        except Exception as exc:  # noqa: BLE001
            log.exception("harita alınamadı")
            raise HTTPException(502, f"Harita alınamadı: {exc}") from exc

    async def map_history(self) -> dict[str, Any]:
        cloud = self.cloud()
        if cloud is None:
            raise HTTPException(400, "Harita için bulut kimlikleri gerekli (`py -m robo wizard`)")
        try:
            listing = await asyncio.to_thread(cloud.map_file_list, self.cfg["device"]["id"])
        except TuyaCloudError as exc:
            raise HTTPException(502, str(exc)) from exc
        items = []
        for d in listing.get("datas") or []:
            items.append({"id": d.get("id"), "time": d.get("time"), "extend": d.get("extend")})
        return {"ok": True, "total": listing.get("total_count", len(items)), "items": items}

    async def map_history_decoded(self, file_id: int) -> dict[str, Any]:
        """Geçmiş ``app_map`` dosyasını resmî API'den indir ve v2 modele çevir."""
        cloud = self.cloud()
        if cloud is None:
            raise HTTPException(400, "Harita için bulut kimlikleri gerekli (`py -m robo wizard`)")
        try:
            links = await asyncio.to_thread(cloud.map_download, self.cfg["device"]["id"], file_id)
            url = links.get("app_map")
            if not url:
                raise HTTPException(404, "Bu kayıtta app_map dosyası yok")
            data = await asyncio.to_thread(cloud.download, url)
            decoded = await asyncio.to_thread(decode_tuya_map, data)
        except HTTPException:
            raise
        except MapFormatError as exc:
            raise HTTPException(422, f"Harita biçimi çözülemedi: {exc}") from exc
        except Exception as exc:  # noqa: BLE001 - imzalı URL içerebilen ağ hatalarını sızdırma
            log.info("Geçmiş harita indirilemedi/çözülemedi (%s)", type(exc).__name__)
            raise HTTPException(502, "Geçmiş harita indirilemedi") from exc

        config.MAPS_DIR.mkdir(parents=True, exist_ok=True)
        path = config.MAPS_DIR / f"history-{file_id}-app-map.bin"
        await asyncio.to_thread(path.write_bytes, data)
        return {
            "ok": True,
            "file_id": file_id,
            "size": len(data),
            "sha256": hashlib.sha256(data).hexdigest(),
            "file_url": f"/api/map/file/{path.name}",
            "map": decoded.to_dict(),
        }


# ----------------------------------------------------------------------------
# Uygulama
# ----------------------------------------------------------------------------


def create_app(mapedit: MapEditor | None = None) -> FastAPI:
    """``mapedit``: harita düzenleyici (testlerde geçici yollar/sahte süreç çalıştırıcı ile verilir)."""
    @asynccontextmanager
    async def lifespan(app: FastAPI):
        await app.state.service.start()
        app.state.mapedit.start()
        try:
            yield
        finally:
            await app.state.mapedit.stop()
            await app.state.service.stop()

    app = FastAPI(title="Robot süpürge kontrolü", docs_url="/api/docs", lifespan=lifespan)
    service = VacuumService()
    app.state.service = service

    def map_rebuilt() -> None:
        """Harita yeniden kuruldu: oda haritası (room-map.json) önbellekleri geçersiz."""
        roomlib.load_room_map.cache_clear()
        service._rooms_cache = None
        service._room_info.clear()

    app.state.mapedit = mapedit or MapEditor(on_built=map_rebuilt, auto=False)  # periyodik kontrol yalnız modül düzeyindeki `app`te
    if mapedit is not None and mapedit.on_built is None:
        mapedit.on_built = map_rebuilt
    register_mapedit(app, app.state.mapedit, service)
    register_setup(app, app.state.mapedit, service)

    @app.get("/api/state")
    async def get_state() -> dict[str, Any]:
        await service.wait_ready()
        return service.state()

    @app.post("/api/refresh")
    async def post_refresh() -> dict[str, Any]:
        return await service.refresh()

    @app.post("/api/command")
    async def post_command(req: CommandRequest) -> dict[str, Any]:
        return await service.command(req.action, req.value)

    @app.post("/api/move")
    async def post_move(req: MoveRequest) -> dict[str, Any]:
        return await service.move(req.direction)

    @app.post("/api/dps")
    async def post_dp(req: DpRequest) -> dict[str, Any]:
        return await service.set_dp(req.code, req.value)

    @app.post("/api/clean/zones")
    async def post_clean_zones(req: ZonesRequest) -> dict[str, Any]:
        return await service.clean_zones(req.zones, req.suction, req.passes)

    @app.get("/api/clean/rooms")
    async def get_clean_rooms() -> dict[str, Any]:
        return await asyncio.to_thread(service.rooms_preview)

    @app.post("/api/clean/room")
    async def post_clean_room(req: RoomRequest) -> dict[str, Any]:
        return await service.clean_room(req.room_id, req.suction, req.passes)

    @app.get("/api/live/pose")
    async def get_live_pose() -> dict[str, Any]:
        return await service.live_pose()

    @app.get("/api/events")
    async def events():
        return StreamingResponse(
            service.subscribe(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    @app.get("/api/map/realtime")
    async def map_realtime() -> dict[str, Any]:
        return await service.map_realtime()

    @app.get("/api/map/history")
    async def map_history() -> dict[str, Any]:
        return await service.map_history()

    @app.get("/api/map/history/{file_id}/decoded")
    async def map_history_decoded(file_id: int) -> dict[str, Any]:
        return await service.map_history_decoded(file_id)

    @app.get("/api/map/file/{name}")
    async def map_file(name: str):
        path = (config.MAPS_DIR / Path(name).name).resolve()
        if not path.is_file() or path.parent != config.MAPS_DIR.resolve():
            raise HTTPException(404, "Dosya yok")
        return FileResponse(path, media_type="application/octet-stream", filename=path.name)

    @app.exception_handler(HTTPException)
    async def http_error(_, exc: HTTPException):
        return JSONResponse(status_code=exc.status_code, content={"error": exc.detail})

    app.mount("/", RevalidatedStaticFiles(directory=STATIC_DIR, html=True), name="static")
    return app


class RevalidatedStaticFiles(StaticFiles):
    """Arayüz dosyaları (html/js/css) her açılışta ETag ile doğrulanır: uygulama penceresi (WKWebView)
    güncellemeden sonra eski sürümü önbellekten göstermesin. Değişmeyen dosya 304 ile döner."""

    async def get_response(self, path: str, scope):
        resp = await super().get_response(path, scope)
        if path.endswith((".html", ".js", ".css", ".json")) or path in ("", ".") or path.endswith("/"):
            resp.headers.setdefault("Cache-Control", "no-cache")
        return resp


app = create_app(MapEditor())  # sunucu olarak çalışırken yeni harita her MAP_CHECK_MIN dakikada aranır
