"""Web servisi testi: sahte cihaz + FastAPI TestClient.

Sahte cihaz, kendi olay döngüsüyle ayrı bir iş parçacığında çalışır; TestClient
uygulamayı kendi döngüsünde çalıştırır.

Çalıştırma:  py -m unittest tests.test_server -v
"""

from __future__ import annotations

import asyncio
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fastapi.testclient import TestClient  # noqa: E402

from robo import config, rooms  # noqa: E402
from robo.schema import DpSchema  # noqa: E402
from robo.server.app import create_app  # noqa: E402
from tests.test_client_integration import DEVICE_ID, KEY, PORT, FakeDevice  # noqa: E402
from tests.test_mapdata import make_v2_fixture  # noqa: E402

SCHEMA = {
    "functions": [
        {"code": "switch", "type": "Boolean", "name": "Güç"},
        {"code": "mode", "type": "Enum", "values": '{"range":["auto","edge","spot"]}'},
        {"code": "direction_control", "type": "Enum", "values": '{"range":["forward","stop"]}'},
    ],
    "status": [{"code": "battery", "type": "Integer", "values": '{"min":0,"max":100}'}],
}


def make_client() -> TestClient:
    app = create_app()
    app.state.service.cfg = {        "device": {
            "id": DEVICE_ID,
            "ip": "127.0.0.1",
            "port": PORT,
            "local_key": KEY.decode(),
            "name": "Test",
        },
        "cloud": {"access_id": "", "access_secret": "", "region": "eu"},
        "schema": SCHEMA,
        "server": {"host": "127.0.0.1", "port": 0, "poll_seconds": 3600},
    }
    app.state.service.schema = DpSchema.from_config(SCHEMA)
    return TestClient(app)


def start_device() -> tuple[FakeDevice, asyncio.AbstractEventLoop]:
    device = FakeDevice()
    loop = asyncio.new_event_loop()
    threading.Thread(target=loop.run_forever, daemon=True).start()
    asyncio.run_coroutine_threadsafe(device.start(), loop).result(5)
    return device, loop


def stop_device(device: FakeDevice, loop: asyncio.AbstractEventLoop) -> None:
    asyncio.run_coroutine_threadsafe(device.stop(), loop).result(5)
    loop.call_soon_threadsafe(loop.stop)


class ServerTests(unittest.TestCase):
    def test_state_command_and_static(self) -> None:
        device, loop = start_device()
        try:
            with make_client() as client:
                state = client.get("/api/state").json()
                self.assertTrue(state["configured"])
                self.assertTrue(state["connected"])
                self.assertEqual(state["battery"], 100)
                self.assertEqual(state["activity"], "idle")
                self.assertEqual(state["schema"]["functions"][1]["code"], "mode")

                # Eylem -> DP çözümleme ve doğrulama
                res = client.post("/api/command", json={"action": "start"})
                self.assertEqual(res.status_code, 200, res.text)
                self.assertEqual(res.json()["sent"], {"switch": True})
                self.assertTrue(res.json()["dps"]["switch"])
                self.assertEqual(device.dps["switch"], True)

                res = client.post("/api/command", json={"action": "mode", "value": "edge"})
                self.assertEqual(res.json()["sent"], {"mode": "edge"})

                res = client.post("/api/command", json={"action": "mode", "value": "turbo"})
                self.assertEqual(res.status_code, 400)
                self.assertIn("geçersiz", res.json()["error"])

                res = client.post("/api/dps", json={"code": "switch", "value": "false"})
                self.assertEqual(res.json()["dps"]["switch"], False)

                # Manuel hareket: hızlı uç, onay beklemez
                res = client.post("/api/move", json={"direction": "forward"})
                self.assertEqual(res.status_code, 200, res.text)
                self.assertEqual(res.json()["sent"], {"direction_control": "forward"})
                res = client.post("/api/move", json={"direction": "stop"})
                self.assertEqual(res.json()["via"], "lan")
                res = client.post("/api/move", json={"direction": "jump"})
                self.assertEqual(res.status_code, 400)

                # Cihazda bu DP yok
                res = client.post("/api/command", json={"action": "locate"})
                self.assertEqual(res.status_code, 400)

                self.assertEqual(client.get("/").status_code, 200)
                self.assertIn("Robot Süpürge", client.get("/").text)
                self.assertEqual(client.get("/app.js").status_code, 200)
                self.assertEqual(client.get("/manifest.webmanifest").status_code, 200)
                # arayüz dosyaları önbellekten sorgusuz kullanılmaz (uygulama penceresi güncel sürümü görsün)
                for path in ("/", "/app.js", "/menubar/map.html", "/menubar/editor.css", "/menubar/editor.js"):
                    res = client.get(path)
                    self.assertEqual(res.status_code, 200, path)
                    self.assertEqual(res.headers.get("cache-control"), "no-cache", path)
                self.assertEqual(client.get("/menubar/lidar.html").status_code, 200)

                # Bulut kimliği yokken harita ucu anlaşılır hata verir
                res = client.get("/api/map/realtime")
                self.assertEqual(res.status_code, 400)
                self.assertIn("bulut", res.json()["error"])
        finally:
            stop_device(device, loop)

    def test_not_configured(self) -> None:
        app = create_app()
        app.state.service.cfg = config.load()
        app.state.service.cfg["device"]["local_key"] = ""
        app.state.service.cfg["cloud"].update(access_id="", access_secret="")  # gerçek config'ten bağımsız
        with TestClient(app) as client:
            state = client.get("/api/state").json()
            self.assertFalse(state["configured"])
            res = client.post("/api/command", json={"action": "start"})
            self.assertEqual(res.status_code, 400)
            self.assertIn("kurulum", res.json()["error"])


class FakeCloud:
    """TuyaCloudClient yerine geçen sahte bulut; gönderilen komutları kaydeder."""

    def __init__(self) -> None:
        self.dps = {"switch": False, "battery": 80, "mode": "auto"}
        self.sent: list[list[dict]] = []

    def get_status(self, device_id: str) -> list[dict]:
        return [{"code": k, "value": v} for k, v in self.dps.items()]

    def send_commands(self, device_id: str, commands: list[dict]) -> bool:
        self.sent.append(commands)
        for c in commands:
            self.dps[c["code"]] = c["value"]
        return True

    def map_download(self, device_id: str, file_id: int) -> dict[str, str]:
        return {"app_map": f"https://files.invalid/{file_id}?signature=private"}

    def download(self, url: str) -> bytes:
        return make_v2_fixture()

    def close(self) -> None:
        pass


def make_cloud_client(local_key: str = "", port: int = PORT) -> tuple[TestClient, FakeCloud]:
    client = make_client()
    service = client.app.state.service
    service.cfg["device"].update(local_key=local_key, port=port)
    service.cfg["cloud"].update(access_id="id", access_secret="secret")
    fake = FakeCloud()
    service._cloud = fake
    return client, fake


class CloudFallbackTests(unittest.TestCase):
    def test_cloud_only_without_local_key(self) -> None:
        client, fake = make_cloud_client(local_key="")
        with client:
            state = client.get("/api/state").json()
            self.assertTrue(state["configured"])
            self.assertFalse(state["lan_ready"])
            self.assertEqual(state["via"], "cloud")
            self.assertTrue(state["connected"])
            self.assertEqual(state["battery"], 80)

            res = client.post("/api/command", json={"action": "start"})
            self.assertEqual(res.status_code, 200, res.text)
            self.assertEqual(fake.sent[-1], [{"code": "switch", "value": True}])
            self.assertTrue(res.json()["dps"]["switch"])

            res = client.post("/api/command", json={"action": "mode", "value": "turbo"})
            self.assertEqual(res.status_code, 400)  # şema doğrulaması bulutta da geçerli
            self.assertEqual(len(fake.sent), 1)

            res = client.post("/api/refresh")
            self.assertEqual(res.status_code, 200, res.text)
            self.assertEqual(res.json()["via"], "cloud")

            with tempfile.TemporaryDirectory() as tmp, mock.patch.object(config, "MAPS_DIR", Path(tmp)):
                res = client.get("/api/map/history/123/decoded")
            self.assertEqual(res.status_code, 200, res.text)
            payload = res.json()
            self.assertEqual(payload["map"]["width"], 2)
            self.assertEqual(payload["map"]["rooms"][0]["name"], "Room1")
            self.assertEqual(len(payload["map"]["path_grid"]), 2)
            self.assertNotIn("private", res.text)

    def test_falls_back_to_cloud_when_lan_unreachable(self) -> None:
        # localKey var ama cihaz bu portta dinlemiyor (ev dışındaki sunucu gibi)
        client, fake = make_cloud_client(local_key=KEY.decode(), port=1)
        with client:
            res = client.post("/api/command", json={"action": "mode", "value": "edge"})
            self.assertEqual(res.status_code, 200, res.text)
            self.assertEqual(fake.sent[-1], [{"code": "mode", "value": "edge"}])
            self.assertEqual(res.json()["via"], "cloud")


@unittest.skipUnless(rooms.ROOM_MAP.exists(), "harita yok (ilk kurulum)")
class ZoneAndLiveTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client, self.fake = make_cloud_client(local_key="")
        self.service = self.client.app.state.service
        self.service.zone_settle = 0.0

    @staticmethod
    def decode_zone_frame(value: str) -> tuple[int, list[tuple[float, float, float, float]]]:
        import base64
        from robo import zones as z
        cmd, data = z.parse_frame(base64.b64decode(value))
        assert cmd == 0x3A and data[0] == 1
        passes, count, o, out = data[1], data[2], 3, []
        for _ in range(count):
            n = data[o]; o += 1
            pts = [(int.from_bytes(data[o + 4 * k:o + 4 * k + 2], "big", signed=True) / 200,
                    int.from_bytes(data[o + 4 * k + 2:o + 4 * k + 4], "big", signed=True) / 200) for k in range(n)]
            o += 4 * n + 20
            xs, ys = [p[0] for p in pts], [p[1] for p in pts]
            out.append((min(xs), min(ys), max(xs), max(ys)))
        return passes, out

    def test_clean_zones_sends_0x3a_frame(self) -> None:
        from robo import zones as z
        self.fake.dps["status"] = "standby"
        with self.client:
            res = self.client.post("/api/clean/zones", json={"zones": [[-3000, -1000, -1000, 1000]], "suction": "strong", "passes": 2})
            self.assertEqual(res.status_code, 200, res.text)
            self.assertEqual(res.json()["started_with"], "0x3a + mode=zone")
            self.assertTrue(res.json()["confirmed"])
            self.assertEqual(self.fake.sent[0], [{"code": "suction", "value": "strong"}])
            expect = z.encode_zone_clean([z.rect(-3.0, -1.0, -1.0, 1.0)], 2)
            self.assertEqual(self.fake.sent[1], [{"code": "command_trans", "value": z.b64(expect)}])
            self.assertEqual(self.fake.sent[2], [{"code": "mode", "value": "zone"}])
            cmd, data = z.parse_frame(expect)
            self.assertEqual((cmd, data[:3]), (0x3A, bytes([1, 2, 1])))
            self.assertEqual(int.from_bytes(data[4:6], "big", signed=True), -600)  # -3 m = -600 birim (5 mm)

    def test_suction_defaults_to_normal(self) -> None:
        with self.client:
            res = self.client.post("/api/clean/zones", json={"zones": [[-3000, -1000, -1000, 1000]]})
            self.assertEqual(res.status_code, 200, res.text)
            self.assertEqual(self.fake.sent[0], [{"code": "suction", "value": "normal"}])

    def test_clean_zones_validation(self) -> None:
        with self.client:
            for payload in ({"zones": []}, {"zones": [[0, 0, 100, 100]]}, {"zones": [[0, 0, 1000, 1000]], "passes": 9},
                            {"zones": [[0, 0, 1000, 1000]], "suction": "max"}, {"zones": [[0, 0, 1000]]},
                            {"zones": [[1e8, 1e8, 1e9, 1e9]]}, {"zones": [[-3000, -1000, 1e8, -900]]}):
                res = self.client.post("/api/clean/zones", json=payload)
                self.assertEqual(res.status_code, 400, (payload, res.text))
            # istek modeli seviyesinde: en çok 6 bölge
            self.assertEqual(self.client.post("/api/clean/zones", json={"zones": [[0, 0, 1000, 1000]] * 7}).status_code, 422)
            self.assertEqual(self.fake.sent, [])

    def test_zone_clamped_to_map_extent(self) -> None:
        with self.client:
            res = self.client.post("/api/clean/zones", json={"zones": [[-20000, -1000, -8000, 1000]]})
            self.assertEqual(res.status_code, 200, res.text)
            _, zs = self.decode_zone_frame(self.fake.sent[-1][0]["value"]) if self.fake.sent[-1][0]["code"] == "command_trans" else self.decode_zone_frame(self.fake.sent[-2][0]["value"])
            self.assertGreaterEqual(zs[0][0], -8.65 - 1e-9)

    def test_rooms_preview_and_every_room_cleans(self) -> None:
        from robo import rooms
        with self.client:
            rooms_json = self.client.get("/api/clean/rooms").json()["rooms"]
            ids = {r["id"] for r in rooms_json}
            self.assertTrue({0, 1, 2} <= ids)
            for r in rooms_json:
                self.assertLessEqual(len(r["zones_mm"]), 6)
                self.assertGreater(len(r["zones_mm"]), 0, r["id"])
                # 1 m² altı LIDAR kırıntısı (harita yeniden bölümlenince oluşabilir) 30 cm'lik en küçük bölgeyle kapsanamaz
                if r["area_m2"] >= 1.0:
                    self.assertGreater(r["coverage"], 0.6, r["id"])
                for x1, y1, x2, y2 in r["zones_mm"]:
                    self.assertGreaterEqual(x2 - x1, 299.9, r["id"]); self.assertGreaterEqual(y2 - y1, 299.9, r["id"])
            self.assertEqual({r["id"] for r in rooms.load_room_map()["rooms"]} - ids, set())
            for rid in sorted(ids):
                self.fake.sent.clear()
                res = self.client.post("/api/clean/room", json={"room_id": rid})
                self.assertEqual(res.status_code, 200, (rid, res.text))
                frame = next(c[0]["value"] for c in self.fake.sent if c[0]["code"] == "command_trans")
                _, zs = self.decode_zone_frame(frame)
                self.assertEqual(len(zs), len(next(r for r in rooms_json if r["id"] == rid)["zones_mm"]))
                for x1, y1, x2, y2 in zs:
                    self.assertGreaterEqual(x2 - x1, 0.299); self.assertGreaterEqual(y2 - y1, 0.299)
            self.assertEqual(self.client.post("/api/clean/room", json={"room_id": 77}).status_code, 404)

    def test_status_read_failure_does_not_send_mode_zone(self) -> None:
        self.fake.dps["status"] = "standby"
        orig = self.fake.get_status
        calls = []
        def flaky(dev):
            calls.append(1)
            if len(calls) > 1:
                raise OSError("ağ yok")
            return orig(dev)
        self.fake.get_status = flaky
        with self.client:
            self.client.get("/api/state")  # ilk durum okuması
            self.fake.sent.clear()
            res = self.client.post("/api/clean/zones", json={"zones": [[-3000, -1000, -1000, 1000]]})
            self.assertEqual(res.status_code, 200, res.text)
            body = res.json()
            self.assertFalse(body["confirmed"])
            self.assertIn("warning", body)
            self.assertNotIn([{"code": "mode", "value": "zone"}], self.fake.sent)

    def test_concurrent_zone_job_gets_409(self) -> None:
        with self.client:
            self.service._zone_lock = _LockedLock()
            res = self.client.post("/api/clean/zones", json={"zones": [[-3000, -1000, -1000, 1000]]})
            self.assertEqual(res.status_code, 409)
            self.assertEqual(self.fake.sent, [])

    def _route_client(self, status: str = "cleaning"):
        from tests.test_mapdata import make_v2_fixture
        self.fake.realtime_map = lambda dev: [{"map_type": 1, "map_url": "https://files.invalid/r"}]
        self.fake.download = lambda url: make_v2_fixture()
        self.fake.dps["status"] = status

    def test_live_pose_first_observation_is_stale_until_point_changes(self) -> None:
        from tests.test_mapdata import make_v2_fixture
        self._route_client()
        calls = []
        self.fake.realtime_map = lambda dev: (calls.append(1), [{"map_type": 1, "map_url": "u"}])[1]
        with self.client:
            self.client.get("/api/state")
            p = self.client.get("/api/live/pose").json()
            self.assertAlmostEqual(p["x"], -8.22, 2)   # fixture: ham (-1644,412)/200
            self.assertAlmostEqual(p["y"], 2.06, 2)
            self.assertEqual(p["path"][0], [-8.24, 2.105])
            self.assertTrue(p["stale"])               # ilk gözlem: yaş bilinmiyor
            self.assertIsNone(p["age_s"])
            self.assertEqual(p["source"], "cloud-realtime-map")
            self.client.get("/api/live/pose")
            self.assertEqual(len(calls), 1)           # TTL içinde bulut yeniden sorulmaz
            # robot ilerledi: son nokta değişir -> artık canlı
            import struct
            moved = bytearray(make_v2_fixture())
            moved[-12 - 4:-12] = struct.pack(">2h", -1600, 400)
            self.fake.download = lambda url: bytes(moved)
            self.service._live_fetch = 0.0
            p = self.client.get("/api/live/pose").json()
            self.assertFalse(p["stale"], p)
            self.assertLess(p["age_s"], 2)
            self.assertEqual(self.fake.sent, [])      # GET cihaza yazmaz

    def test_live_pose_cache_invalidated_on_activity_change(self) -> None:
        self.fake.realtime_map = lambda dev: []
        calls = []
        self.fake.realtime_map = lambda dev: (calls.append(1), [])[1]
        with self.client:
            self.client.get("/api/state")
            self.client.get("/api/live/pose")   # boşta
            self.service.dps["status"] = "cleaning"
            self.client.get("/api/live/pose")
            self.assertEqual(len(calls), 2)

    def test_live_pose_none_when_no_files(self) -> None:
        self.fake.realtime_map = lambda dev: []
        with self.client:
            p = self.client.get("/api/live/pose").json()
            self.assertIsNone(p["x"])
            self.assertTrue(p["stale"])
            self.assertIn("rota", p["reason"])

    def test_get_path_request_is_background_only(self) -> None:
        self.fake.realtime_map = lambda dev: []
        self.service.cfg["server"]["live_request"] = True
        self.service.dps["status"] = "cleaning"
        with self.client:
            self.client.get("/api/live/pose")
            self.assertNotIn([{"code": "request", "value": "get_path"}], self.fake.sent)  # GET yazmaz
            asyncio.run(self.service._maybe_request_path())
            self.assertIn([{"code": "request", "value": "get_path"}], self.fake.sent)
            n = len(self.fake.sent)
            asyncio.run(self.service._maybe_request_path())
            self.assertEqual(len(self.fake.sent), n)   # 30 sn aralık
        self.service.cfg["server"]["live_request"] = False
        self.service._live_request_at = 0.0
        before = len(self.fake.sent)
        asyncio.run(self.service._maybe_request_path())
        self.assertEqual(len(self.fake.sent), before)  # ayar kapalıyken yazmaz


class _LockedLock:
    def locked(self) -> bool:
        return True


if __name__ == "__main__":
    unittest.main()
