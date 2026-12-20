"""Sahte Tuya 3.3 cihaza karşı istemci uçtan uca testi.

Sunucu tarafı (istemciyle aynı protokol modülünü kullanan bir taklit cihaz),
istemcinin çerçeve eşleme, komut onayı ve cihazdan gelen güncellemeleri işleme
davranışını doğrular. Gerçek çerçeve biçimi tinytuya 1.21.2 kaynağıyla
karşılaştırılarak doğrulanmıştır.

Çalıştırma:  py -m unittest tests.test_client_integration -v
"""

from __future__ import annotations

import asyncio
import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from robo.lan import protocol as p  # noqa: E402
from robo.lan.client import LanError, TuyaLanClient  # noqa: E402

KEY = b"abcdefabcdefabcd"
DEVICE_ID = "testcihaz0000000001"
PORT = 16668


class FakeDevice:
    """TCP 16668'de dinleyen basit Tuya 3.3 taklidi."""

    def __init__(self) -> None:
        self.dps = {"switch": False, "status": "standby", "battery": 100, "mode": "auto", "fault": 0}
        self.received: list[tuple[int, dict]] = []

    async def start(self) -> None:
        self.server = await asyncio.start_server(self._handle, "127.0.0.1", PORT)

    async def stop(self) -> None:
        self.server.close()
        await self.server.wait_closed()

    def _frame(self, cmd: int, seq: int, payload: bytes, retcode: int = 0) -> bytes:
        body = p._RETCODE.pack(retcode) + payload
        return p.encode_frame(cmd, body, seq)

    async def _handle(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        buf = b""
        try:
            while True:
                data = await reader.read(4096)
                if not data:
                    break
                buf += data
                while True:
                    try:
                        frame = p.parse_frame(buf, expect_retcode=False)
                    except p.ProtocolError:
                        buf = b""
                        break
                    if frame is None:
                        break
                    buf = buf[frame.total_length :]
                    out = await self._respond(frame)
                    if out:
                        writer.write(out)
                        await writer.drain()
        finally:
            writer.close()

    async def _respond(self, frame: p.Frame) -> bytes | None:
        msg = p.decode_message(KEY, frame)
        cmd, seq = frame.cmd, frame.seq
        if cmd == p.Command.HEART_BEAT:
            return self._frame(cmd, seq, b"")
        if cmd == p.Command.DP_QUERY:
            body = json.dumps({"dps": self.dps}, separators=(",", ":")).encode()
            return self._frame(cmd, seq, p.VERSION_33_HEADER + p.aes_encrypt(KEY, body))
        if cmd == p.Command.CONTROL:
            self.received.append((cmd, msg["dps"]))
            self.dps.update(msg["dps"])
            # Önce boş onay, sonra güncellenmiş durumu kendiliğinden gönder
            ack = self._frame(cmd, seq, b"")
            body = json.dumps({"dps": self.dps}, separators=(",", ":")).encode()
            push = self._frame(p.Command.STATUS, seq + 100, p.VERSION_33_HEADER + p.aes_encrypt(KEY, body))
            return ack + push
        return self._frame(cmd, seq, b"", retcode=1)


class ClientIntegrationTests(unittest.TestCase):
    def test_status_command_and_push(self) -> None:
        async def scenario() -> None:
            device = FakeDevice()
            await device.start()
            client = TuyaLanClient(DEVICE_ID, "127.0.0.1", KEY.decode(), port=PORT, heartbeat=3600)
            updates: list[dict] = []

            async def on_update(changed: dict, merged: dict) -> None:
                updates.append(dict(changed))

            client.on_update = on_update
            try:
                await client.connect()
                self.assertTrue(client.connected)

                dps = await client.status()
                self.assertEqual(dps["battery"], 100)
                self.assertEqual(dps["status"], "standby")

                await client.set_dps({"switch": True, "mode": "edge"})
                self.assertEqual(device.received, [(p.Command.CONTROL, {"switch": True, "mode": "edge"})])
                # Cihazın durum güncellemesi okuyucu işlenince dps'e işlenir
                for _ in range(20):
                    if client.dps.get("switch") is True:
                        break
                    await asyncio.sleep(0.02)
                self.assertTrue(client.dps["switch"])
                self.assertEqual(client.dps["mode"], "edge")
                self.assertTrue(any(u.get("switch") is True for u in updates))
            finally:
                await client.close()
                await device.stop()

        asyncio.run(scenario())

    def test_connection_refused(self) -> None:
        async def scenario() -> None:
            client = TuyaLanClient(DEVICE_ID, "127.0.0.1", KEY.decode(), port=PORT, timeout=1.0)
            # Bu portta cihaz yok
            with self.assertRaises(LanError):
                await client.connect()

        asyncio.run(scenario())

    def test_timeout_when_device_silent(self) -> None:
        async def scenario() -> None:
            async def silence(reader, writer) -> None:
                try:
                    await asyncio.sleep(5)
                finally:
                    writer.close()

            server = await asyncio.start_server(silence, "127.0.0.1", PORT)
            client = TuyaLanClient(DEVICE_ID, "127.0.0.1", KEY.decode(), port=PORT, timeout=0.3, heartbeat=3600)
            try:
                await client.connect()
                with self.assertRaises(LanError):
                    await client.status()
            finally:
                await client.close()
                server.close()
                await server.wait_closed()

        asyncio.run(scenario())


if __name__ == "__main__":
    unittest.main()
