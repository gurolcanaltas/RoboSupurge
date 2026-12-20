"""Tuya 3.3 cihazla asyncio tabanlı TCP istemcisi (port 6668)."""

from __future__ import annotations

import asyncio
import logging
import time
from typing import Any, Awaitable, Callable

from . import protocol as p

log = logging.getLogger("robo.lan")

UpdateCallback = Callable[[dict[str, Any], dict[str, Any]], Awaitable[None]]


class LanError(Exception):
    """Cihazla iletişim kurulamadı veya cihaz hatayı bildirdi."""


class TuyaLanClient:
    """Tek bir cihaza kalıcı TCP bağlantısı.

    Kullanım::

        client = TuyaLanClient(device_id, ip, local_key)
        await client.connect()
        dps = await client.status()
        await client.set_dps({"switch": True})
        await client.close()

    Cihaz, bir DP değiştiğinde kendiliğinden STATUS (cmd 8) çerçevesi gönderir;
    ``on_update`` geri çağrısı bu güncellemeleri alır.
    """

    def __init__(
        self,
        device_id: str,
        host: str,
        local_key: str | bytes,
        port: int = 6668,
        timeout: float = 5.0,
        heartbeat: float = 10.0,
        dp_map: dict[str, str] | None = None,
    ) -> None:
        self.device_id = device_id
        # Cihaz yerel ağda DP'leri numarayla ("1") taşır; uygulama kod adıyla
        # ("power_go") çalışır. Eşleme varsa gönderirken/alırken çevrilir.
        self.dp_map = dp_map or {}
        self.host = host
        self.port = port
        self.key = local_key.encode("utf-8") if isinstance(local_key, str) else local_key
        self.timeout = timeout
        self.heartbeat = heartbeat
        self.on_update: UpdateCallback | None = None

        self.dps: dict[str, Any] = {}
        self.last_status_at: float = 0.0
        self.last_error: str | None = None

        self._reader: asyncio.StreamReader | None = None
        self._writer: asyncio.StreamWriter | None = None
        self._seq = 0
        self._pending: dict[int, asyncio.Future] = {}
        self._reader_task: asyncio.Task | None = None
        self._heartbeat_task: asyncio.Task | None = None
        self._closed = asyncio.Event()

    # ------------------------------------------------------------------
    # Bağlantı
    # ------------------------------------------------------------------

    @property
    def connected(self) -> bool:
        return self._writer is not None and not self._writer.is_closing() and not self._closed.is_set()

    async def connect(self) -> None:
        """Cihaza bağlan ve arka plan okuyucuyu başlat."""
        if self.connected:
            return
        self._closed.clear()
        try:
            self._reader, self._writer = await asyncio.wait_for(
                asyncio.open_connection(self.host, self.port), self.timeout
            )
        except (OSError, asyncio.TimeoutError) as exc:
            self._writer = None
            raise LanError(f"{self.host}:{self.port} bağlanılamadı: {exc}") from exc
        log.info("Bağlanıldı: %s:%s", self.host, self.port)
        self._reader_task = asyncio.create_task(self._read_loop(), name="tuya-reader")
        self._heartbeat_task = asyncio.create_task(self._heartbeat_loop(), name="tuya-heartbeat")

    async def close(self) -> None:
        self._closed.set()
        for task in (self._reader_task, self._heartbeat_task):
            if task and not task.done():
                task.cancel()
        self._reader_task = self._heartbeat_task = None
        if self._writer:
            self._writer.close()
            try:
                await self._writer.wait_closed()
            except Exception:  # noqa: BLE001
                pass
        self._writer = self._reader = None
        for fut in self._pending.values():
            if not fut.done():
                fut.set_exception(LanError("Bağlantı kapatıldı"))
        self._pending.clear()

    # ------------------------------------------------------------------
    # Genel istek/gönderme
    # ------------------------------------------------------------------

    def _next_seq(self) -> int:
        self._seq = (self._seq + 1) & 0xFFFFFFFF
        return self._seq

    async def _send(self, cmd: int, obj: Any) -> int:
        if not self.connected:
            raise LanError("Cihaza bağlı değil")
        seq = self._next_seq()
        data = p.encode_message(self.key, cmd, obj, seq)
        try:
            self._writer.write(data)
            await asyncio.wait_for(self._writer.drain(), self.timeout)
        except (OSError, asyncio.TimeoutError) as exc:
            raise LanError(f"Gönderme başarısız: {exc}") from exc
        return seq

    async def _request(self, cmd: int, obj: Any, timeout: float | None = None) -> Any:
        """Gönder ve aynı sıra numaralı yanıtı bekle."""
        seq = await self._send(cmd, obj)
        fut: asyncio.Future = asyncio.get_running_loop().create_future()
        self._pending[seq] = fut
        try:
            frame = await asyncio.wait_for(fut, timeout or self.timeout)
        except asyncio.TimeoutError as exc:
            raise LanError("Cihaz yanıt vermedi (zaman aşımı)") from exc
        finally:
            self._pending.pop(seq, None)
        if frame.retcode != 0:
            raise LanError(f"Cihaz hatası kodu {frame.retcode}: {self._decode(frame)}")
        return self._decode(frame)

    def _decode(self, frame: p.Frame) -> Any:
        try:
            return p.decode_message(self.key, frame)
        except p.ProtocolError as exc:
            log.warning("Payload çözülemedi (anahtar yanlış olabilir): %s", exc)
            return None

    # ------------------------------------------------------------------
    # Okuma döngüsü
    # ------------------------------------------------------------------

    async def _read_loop(self) -> None:
        buf = b""
        try:
            while not self._closed.is_set():
                chunk = await self._reader.read(4096)
                if not chunk:
                    log.info("Cihaz bağlantıyı kapattı")
                    break
                buf += chunk
                while True:
                    try:
                        frame = p.parse_frame(buf)
                    except p.ProtocolError as exc:
                        log.warning("Bozuk çerçeve atlandı: %s", exc)
                        # Baştaki baytı atıp yeniden ara
                        idx = buf.find(p.PREFIX_BIN, 1)
                        buf = buf[idx:] if idx >= 0 else b""
                        break
                    if frame is None:
                        break
                    buf = buf[frame.total_length :]
                    if not frame.crc_ok:
                        log.warning("CRC hatalı çerçeve (cmd=%s)", frame.cmd)
                    await self._handle_frame(frame)
        except asyncio.CancelledError:
            pass
        except Exception as exc:  # noqa: BLE001
            log.warning("Okuma hatası: %s", exc)
        finally:
            self._mark_disconnected()

    def _mark_disconnected(self) -> None:
        self._writer = self._reader = None
        for fut in self._pending.values():
            if not fut.done():
                fut.set_exception(LanError("Bağlantı kesildi"))
        self._pending.clear()

    async def _handle_frame(self, frame: p.Frame) -> None:
        fut = self._pending.get(frame.seq)
        if fut is not None and not fut.done():
            fut.set_result(frame)
            return
        # Beklenmeyen çerçeve: genellikle cihazın durum güncellemesi
        if frame.cmd in (p.Command.STATUS, p.Command.CONTROL, p.Command.CONTROL_NEW):
            msg = self._decode(frame)
            if isinstance(msg, dict) and isinstance(msg.get("dps"), dict):
                await self._apply_update(msg["dps"])

    def _to_device(self, dps: dict[str, Any]) -> dict[str, Any]:
        return {self.dp_map.get(k, k): v for k, v in dps.items()}

    def _from_device(self, dps: dict[str, Any]) -> dict[str, Any]:
        reverse = {num: code for code, num in self.dp_map.items()}
        return {reverse.get(str(k), str(k)): v for k, v in dps.items()}

    async def _apply_update(self, dps: dict[str, Any]) -> None:
        dps = self._from_device(dps)
        self.dps.update(dps)
        self.last_status_at = time.time()
        if self.on_update:
            try:
                await self.on_update(dps, dict(self.dps))
            except Exception:  # noqa: BLE001
                log.exception("on_update geri çağrısı hata verdi")

    async def _heartbeat_loop(self) -> None:
        try:
            while not self._closed.is_set():
                await asyncio.sleep(self.heartbeat)
                if self.connected:
                    try:
                        await self._request(p.Command.HEART_BEAT, p.build_heartbeat(self.device_id), 3.0)
                    except LanError as exc:
                        log.debug("Kalp atışı: %s", exc)
        except asyncio.CancelledError:
            pass

    # ------------------------------------------------------------------
    # Kullanıcıya açık işlemler
    # ------------------------------------------------------------------

    async def status(self) -> dict[str, Any]:
        """Tüm DP'leri cihazdan sor ve döndür."""
        try:
            msg = await self._request(p.Command.DP_QUERY, p.build_dp_query(self.device_id))
        except LanError as exc:
            self.last_error = str(exc)
            raise
        dps = msg.get("dps") if isinstance(msg, dict) else None
        if not isinstance(dps, dict):
            self.last_error = "Cihaz DP verisi döndürmedi"
            raise LanError(self.last_error)
        self.last_error = None
        await self._apply_update(dps)
        return dict(self.dps)

    async def set_dps(self, dps: dict[str, Any], wait_ack: bool = True) -> None:
        """DP değeri gönder. ``wait_ack`` ise cihaz onayını bekle."""
        dps = self._to_device(dps)
        try:
            if wait_ack:
                await self._request(p.Command.CONTROL, p.build_control(self.device_id, dps))
            else:
                await self._send(p.Command.CONTROL, p.build_control(self.device_id, dps))
        except LanError as exc:
            self.last_error = str(exc)
            raise
        self.last_error = None
