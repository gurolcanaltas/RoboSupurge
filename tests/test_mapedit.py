"""Harita düzenleyici sunucu uçları: zones.json, floors, yeni harita takibi, yasak alan sorgu/gönderim.

Hiçbir test gerçek buluta/robota ya da data/ ile viewer3d/ klasörlerine dokunmaz: geçici yollar ve sahte bulut/çalıştırıcı kullanılır.
"""

from __future__ import annotations

import asyncio
import base64
import importlib.util
import json
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from robo import config, rooms as roomlib, zones as z, zonetools as zt  # noqa: E402
from robo.server.mapedit import MapEditor, validate_zones_doc  # noqa: E402
from tests.test_server import make_cloud_client  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
LIVE_FLOOR = {"id": "live", "name": "Güncel harita", "mapId": "live", "live": True, "res": 0.05, "w": 4, "h": 3,
              "ox": -1.0, "oy": -1.0, "cells": "AAAA", "heat": "AAAA", "rooms": [], "path": [], "pose": [0, 0, 0],
              "charger": [0, 0, 0], "stats": {"area": 1, "count": 2, "time": 3, "last": {"CleanArea": "?"}}}


class FakeRobotCloud:
    """command_trans çerçevelerini anlayan sahte bulut: 0x38 listeyi saklar, 0x39 isteğine rapor döner."""

    def __init__(self) -> None:
        self.sent: list[list[dict]] = []
        self.dps: dict = {"status": "standby", "mode": "smart"}
        self.areas_data = bytes([1, 0])
        self.silent = False

    def send_commands(self, device_id: str, commands: list[dict]) -> bool:
        self.sent.append(commands)
        for c in commands:
            self.dps[c["code"]] = c["value"]
            if c["code"] == "command_trans":
                cmd, data = z.parse_frame(base64.b64decode(c["value"]))
                if cmd == z.CMD_SET_AREA:
                    self.areas_data = data
                elif cmd == z.CMD_AREA_REPORT:
                    self.dps["command_trans"] = "" if self.silent else z.b64(z.frame(z.CMD_AREA_REPORT, self.areas_data))
        return True

    def get_status(self, device_id: str) -> list[dict]:
        return [{"code": k, "value": v} for k, v in self.dps.items()]

    def close(self) -> None:
        pass


def fast_timing() -> zt.Timing:
    return zt.Timing(0, 0, 0, lambda s: None)


def make_editor(tmp: Path, runner=None, **kw) -> MapEditor:
    viewer = tmp / "viewer3d"
    maps = tmp / "maps"
    viewer.mkdir(), maps.mkdir()
    return MapEditor(viewer_dir=viewer, maps_dir=maps, root=tmp, runner=runner, auto=False, node="/bin/node-test", **kw)


def make_app_client(editor: MapEditor):
    client, fake = make_cloud_client(local_key="")
    service = client.app.state.service
    service.zone_timing = fast_timing()
    service.zone_settle = 0.0
    # aynı hizmeti yeni düzenleyiciyle yeniden kaydet
    from fastapi.testclient import TestClient
    from robo.server.app import create_app
    app = create_app(editor)
    app.state.service.cfg = service.cfg
    app.state.service.schema = service.schema
    app.state.service._cloud = FakeRobotCloud()
    app.state.service.zone_timing = fast_timing()
    app.state.service.zone_settle = 0.0
    return TestClient(app), app.state.service._cloud, app.state.service


GOOD_ZONES = {"floors": [{"floor": "Güncel harita", "mapId": "live", "units": "mm",
                          "forbidden": [{"x1": -3000, "y1": -1000, "x2": -1000, "y2": 1000, "name": "Yasak 1"}],
                          "zoneClean": {"suction": "normal", "passes": 1, "blockSize": 0.5, "zones": [{"x1": 0, "y1": 0, "x2": 500, "y2": 500}]},
                          "obstacles": [{"n": 1, "kind": "engel", "name": "", "heightM": 0.45, "sizeM": [0.3, 0.2], "center": [0, 0]}]}]}


class ZonesFileTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.editor = make_editor(Path(self.tmp.name))
        self.client, _, _ = make_app_client(self.editor)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_roundtrip_temp_path(self) -> None:
        with self.client:
            self.assertEqual(self.client.get("/api/mapedit/zones").json(), {"floors": []})  # dosya yok
            body = json.dumps(GOOD_ZONES, ensure_ascii=False, indent=2)
            res = self.client.post("/api/mapedit/zones", content=body.encode("utf-8"), headers={"Content-Type": "application/json"})
            self.assertEqual(res.status_code, 200, res.text)
            self.assertTrue(res.json()["ok"])
            self.assertEqual(json.loads(self.editor.zones_path.read_text(encoding="utf-8")), GOOD_ZONES)
            self.assertEqual(self.client.get("/api/mapedit/zones").json(), GOOD_ZONES)
            self.assertFalse(list(self.editor.viewer_dir.glob("*.tmp")))   # atomik yazım artık bırakmaz
        self.assertNotIn(str(ROOT / "viewer3d"), str(self.editor.zones_path))

    def test_rejects_bad_json_shape_and_size(self) -> None:
        with self.client:
            post = lambda b: self.client.post("/api/mapedit/zones", content=b, headers={"Content-Type": "application/json"})
            self.assertEqual(post(b"{yok").status_code, 400)
            self.assertEqual(post(b"[]").status_code, 400)
            self.assertEqual(post(b'{"floors": "x"}').status_code, 400)
            bad = json.loads(json.dumps(GOOD_ZONES)); bad["floors"][0]["forbidden"][0]["x1"] = "a"
            self.assertEqual(post(json.dumps(bad).encode()).status_code, 400)
            bad = json.loads(json.dumps(GOOD_ZONES)); bad["floors"][0]["zoneClean"]["passes"] = 9
            self.assertEqual(post(json.dumps(bad).encode()).status_code, 400)
            big = json.loads(json.dumps(GOOD_ZONES)); big["floors"][0]["pad"] = "x" * (512 * 1024)
            res = post(json.dumps(big).encode())
            self.assertEqual(res.status_code, 413)
            self.assertFalse(self.editor.zones_path.exists())   # reddedilen yazım dosyayı oluşturmaz

    def test_rejects_nan_and_uses_unique_tmp(self) -> None:
        with self.client:
            res = self.client.post("/api/mapedit/zones", content=b'{"floors": [{"mapId": "live", "forbidden": [{"x1": NaN, "y1": 0, "x2": 1, "y2": 1}]}]}')
            self.assertEqual(res.status_code, 400)
            self.assertFalse(self.editor.zones_path.exists())
            errs = []
            def w():
                try:
                    self.editor.write_zones(json.dumps(GOOD_ZONES).encode())
                except Exception as e:  # noqa: BLE001
                    errs.append(e)
            ts = [threading.Thread(target=w) for _ in range(8)]
            [t.start() for t in ts]; [t.join() for t in ts]
            self.assertEqual(errs, [])
            self.assertEqual(list(self.editor.viewer_dir.glob("*.tmp")) + list(self.editor.viewer_dir.glob(".zones-*")), [])

    def test_validate_doc_unit(self) -> None:
        validate_zones_doc(GOOD_ZONES)
        with self.assertRaises(ValueError):
            validate_zones_doc({"floors": [{"mapId": "live", "forbidden": [{"x1": float("nan"), "y1": 0, "x2": 1, "y2": 1}]}]})


class FloorsTests(unittest.TestCase):
    def test_floors_served_and_live_floor_without_heat(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            editor = make_editor(Path(tmp))
            client, _, _ = make_app_client(editor)
            with client:
                self.assertEqual(client.get("/api/mapedit/floors.js").status_code, 404)
                self.assertEqual(client.get("/api/mapedit/live-floor").status_code, 404)
                editor.floors_path.write_text("window.FLOORS = " + json.dumps([LIVE_FLOOR]) + ";\n", encoding="utf-8")
                r = client.get("/api/mapedit/floors.js")
                self.assertEqual(r.status_code, 200)
                self.assertIn("javascript", r.headers["content-type"])
                self.assertTrue(r.text.startswith("window.FLOORS = "))
                lf = client.get("/api/mapedit/live-floor").json()
                self.assertEqual(lf["id"], "live")
                self.assertNotIn("heat", lf)
                self.assertEqual(lf["stats"]["count"], 2)


class RobustnessTests(unittest.TestCase):
    @unittest.skipUnless(roomlib.ROOM_MAP.exists(), "harita yok (ilk kurulum)")
    def test_corrupt_floors_gives_503_and_extent_exposed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            editor = make_editor(Path(tmp))
            client, _, _ = make_app_client(editor)
            with client:
                editor.floors_path.write_text("window.FLOORS = [{bozuk", encoding="utf-8")
                r = client.get("/api/mapedit/live-floor")
                self.assertEqual(r.status_code, 503)
                self.assertIn("floors.js", r.json()["error"])
                editor.floors_path.write_text("window.FLOORS = " + json.dumps([LIVE_FLOOR]) + ";\n", encoding="utf-8")
                lf = client.get("/api/mapedit/live-floor").json()
                self.assertEqual(len(lf["extent_mm"]), 4)
                self.assertEqual(len(client.get("/api/clean/rooms").json()["extent_mm"]), 4)

    def test_default_host_is_localhost_only(self) -> None:
        src = (ROOT / "robo" / "config.py").read_text(encoding="utf-8")
        self.assertIn('"host": "127.0.0.1"', src)
        self.assertNotIn("0.0.0.0", src)
        self.assertIn('"--host", "127.0.0.1"', (ROOT / "macapp" / "RoboBar.swift").read_text(encoding="utf-8"))

    def test_room_map_failure_not_cached_and_follows_file(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "room-map.json"
            with self.assertRaises(OSError):
                roomlib.load_room_map(p)
            p.write_text("{bozuk", encoding="utf-8")
            with self.assertRaises(ValueError):
                roomlib.load_room_map(p)
            p.write_text('{"a": 1}', encoding="utf-8")
            self.assertEqual(roomlib.load_room_map(p), {"a": 1})
            time.sleep(0.01)
            p.write_text('{"a": 2}', encoding="utf-8")
            self.assertEqual(roomlib.load_room_map(p), {"a": 2})   # yeniden kurulumdan sonra yeni dosya

    def test_periodic_loop_only_while_client_polls(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            editor = make_editor(Path(tmp))
            editor.auto = True
            runs = []
            async def fake_check(force=False):
                runs.append(1)
            editor.check = fake_check
            async def go():
                t = asyncio.create_task(editor.loop(tick=0.01))
                await asyncio.sleep(0.1)
                self.assertEqual(runs, [])          # istemci yok: kontrol yok
                editor.touch()
                await asyncio.sleep(0.1)
                self.assertEqual(len(runs), 1)      # istemci var: bir kontrol (periyot dolmadan tekrar yok)
                editor.last_seen = time.monotonic() - 1000
                n = len(runs); await asyncio.sleep(0.05)
                self.assertEqual(len(runs), n)
                t.cancel()
            asyncio.run(go())

    def test_get_live_is_heartbeat_and_runner_kills_on_cancel(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            editor = make_editor(Path(tmp))
            client, _, _ = make_app_client(editor)
            self.assertFalse(editor.client_active())
            with client:
                client.get("/api/mapedit/live?peek=1")
                self.assertFalse(editor.client_active())   # popover bakışı canlılık sinyali değildir
                client.get("/api/mapedit/live")
            self.assertTrue(editor.client_active())
        from robo.server import mapedit
        async def go():
            task = asyncio.create_task(mapedit.subprocess_runner([sys.executable, "-c", "import time; time.sleep(30)"], 60))
            await asyncio.sleep(0.5)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
        t0 = time.time(); asyncio.run(go()); self.assertLess(time.time() - t0, 5)


class LiveCheckTests(unittest.TestCase):
    def make(self, tmp: Path, fail: str | None = None):
        calls: list[list[str]] = []

        async def runner(cmd, timeout):
            calls.append([Path(cmd[1]).name] if len(cmd) > 1 else cmd)
            name = Path(cmd[1]).name
            await asyncio.sleep(0.05)
            if fail == name:
                return 1, "", "hata satırı\nson hata"
            if name == "fetch_live_map.py":
                (tmp / "maps" / "live-meta.json").write_text(json.dumps({"mapRecord": 7, "pathRecord": 8}), encoding="utf-8")
            return 0, "", ""
        editor = make_editor(tmp, runner=runner)
        built = []
        editor.on_built = lambda: built.append(1)
        return editor, calls, built

    def test_builds_floors_then_room_map_only_when_record_changed(self) -> None:
        with tempfile.TemporaryDirectory() as t:
            tmp = Path(t)
            editor, calls, built = self.make(tmp)
            asyncio.run(editor.check())
            self.assertEqual(calls, [["fetch_live_map.py"], ["build_floors.js"], ["build_room.js"]])   # sıra: kayıt -> 3B -> oda haritası
            self.assertEqual((tmp / "maps" / "live-built.txt").read_text(), "7/8")
            self.assertEqual(built, [1])
            self.assertIsNone(editor.error)
            self.assertEqual(editor.record, 7)
            calls.clear()
            asyncio.run(editor.check())
            self.assertEqual(calls, [["fetch_live_map.py"]])     # kayıt aynı: yeniden kurma yok
            self.assertEqual(built, [1])
            asyncio.run(editor.check(force=True))
            self.assertEqual(calls[1:], [["fetch_live_map.py"], ["build_floors.js"], ["build_room.js"]])

    def test_failures_reported_and_stamp_not_written(self) -> None:
        for fail, text in (("fetch_live_map.py", "son hata"), ("build_floors.js", "3B yeniden kurulamadı: son hata"),
                           ("build_room.js", "Oda haritası kurulamadı: son hata")):
            with tempfile.TemporaryDirectory() as t:
                tmp = Path(t)
                editor, calls, built = self.make(tmp, fail=fail)
                asyncio.run(editor.check())
                self.assertEqual(editor.error, text)
                self.assertFalse(editor.checking)
                self.assertFalse((tmp / "maps" / "live-built.txt").exists())
                self.assertEqual(built, [])
                self.assertIsNotNone(editor.checked_at)

    def test_single_flight_and_status_shape_via_http(self) -> None:
        with tempfile.TemporaryDirectory() as t:
            tmp = Path(t)
            editor, calls, built = self.make(tmp)
            client, _, _ = make_app_client(editor)
            with client:
                st = client.get("/api/mapedit/live").json()
                self.assertEqual(set(st), {"version", "record", "checkedAt", "checking", "error", "built", "everyMin"})
                a = client.post("/api/mapedit/live").json()
                b = client.post("/api/mapedit/live").json()      # ilki sürerken ikinci istek yeni iş başlatmaz
                self.assertTrue(a["checking"] and b["checking"])
                for _ in range(100):
                    if not client.get("/api/mapedit/live").json()["checking"]:
                        break
                    time.sleep(0.05)
                self.assertEqual(calls.count(["fetch_live_map.py"]), 1)
                done = client.get("/api/mapedit/live").json()
                self.assertFalse(done["checking"])
                self.assertIsNone(done["error"])
                self.assertEqual(done["record"], 7)

    def test_node_missing_is_reported(self) -> None:
        with tempfile.TemporaryDirectory() as t:
            tmp = Path(t)
            editor, calls, built = self.make(tmp)
            editor._node = None
            with mock.patch("robo.server.mapedit.find_node", return_value=None):
                asyncio.run(editor.check())
            self.assertIn("Node.js", editor.error)
            self.assertEqual(calls, [["fetch_live_map.py"]])

    def test_default_app_never_autostarts_checker(self) -> None:
        from robo.server.app import create_app
        self.assertFalse(create_app().state.mapedit.auto)


@unittest.skipUnless(roomlib.ROOM_MAP.exists(), "harita yok (ilk kurulum)")
class ForbiddenTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.editor = make_editor(Path(self.tmp.name))
        self.client, self.cloud, self.service = make_app_client(self.editor)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_send_encodes_like_send_zones_cli(self) -> None:
        items = [{"x1": -3000, "y1": -1000, "x2": -1000, "y2": 1000, "name": "Mutfak"},
                 {"x1": 0, "y1": 0, "x2": 500, "y2": 400, "name": "Çok uzun bir yasak alan adı burada"}]
        with self.client:
            res = self.client.post("/api/mapedit/robot/forbidden", json={"forbidden": items})
            self.assertEqual(res.status_code, 200, res.text)
            j = res.json()
            self.assertTrue(j["ok"])
            self.assertEqual(j["sent"], 2)
            self.assertEqual(len(j["areas"]), 2)
        server_frames = [c[0]["value"] for c in self.cloud.sent if c[0]["code"] == "command_trans"]
        expect = z.b64(z.encode_forbidden([z.rect(-3.0, -1.0, -1.0, 1.0), z.rect(0.0, 0.0, 0.5, 0.4)],
                                          names=["Mutfak", "Çok uzun bir yasak alan adı burada"]))
        self.assertEqual(server_frames[0], expect)

        # aynı veriyle tools/send_zones.py forbidden -> aynı 0x38 çerçevesi
        spec = importlib.util.spec_from_file_location("send_zones_cli", ROOT / "tools" / "send_zones.py")
        cli = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cli)
        cli_cloud = FakeRobotCloud()
        doc = {"floors": [{"mapId": "live", "forbidden": items}]}
        with tempfile.TemporaryDirectory() as t:
            p = Path(t) / "zones.json"
            p.write_text(json.dumps(doc), encoding="utf-8")
            cfg = {"device": {"id": "dev"}, "cloud": {"access_id": "a", "access_secret": "b", "region": "eu"}}
            real = zt.Timing
            with mock.patch.object(cli.TuyaCloudClient, "__new__", lambda cls, *a, **k: cli_cloud), \
                    mock.patch.object(cli.config, "load", return_value=cfg), \
                    mock.patch.object(zt, "Timing", lambda: real(0, 0, 0, lambda s: None)), \
                    mock.patch.object(sys, "argv", ["send_zones.py", "forbidden", str(p)]):
                out = cli.main()
        cli_frames = [c[0]["value"] for c in cli_cloud.sent if c[0]["code"] == "command_trans"]
        self.assertEqual(cli_frames[0], server_frames[0])
        self.assertEqual({k: out[k] for k in ("ok", "action", "sent")}, {"ok": True, "action": "forbidden", "sent": 2})
        # CLI clean de aynı 0x3a çerçevesini ve komut sırasını kullanır
        zc = {"floors": [{"mapId": "live", "zoneClean": {"suction": "strong", "passes": 2, "zones": [{"x1": -3000, "y1": -1000, "x2": -1000, "y2": 1000}]}}]}
        cli_cloud2 = FakeRobotCloud()
        with tempfile.TemporaryDirectory() as t:
            p = Path(t) / "zones.json"
            p.write_text(json.dumps(zc), encoding="utf-8")
            with mock.patch.object(cli.TuyaCloudClient, "__new__", lambda cls, *a, **k: cli_cloud2), \
                    mock.patch.object(cli.config, "load", return_value=cfg), \
                    mock.patch.object(zt, "Timing", lambda: real(0, 0, 0, lambda s: None)), \
                    mock.patch.object(sys, "argv", ["send_zones.py", "clean", str(p)]):
                out = cli.main()
        self.assertEqual(cli_cloud2.sent[0], [{"code": "suction", "value": "strong"}])
        self.assertEqual(cli_cloud2.sent[1], [{"code": "command_trans", "value": z.b64(z.encode_zone_clean([z.rect(-3.0, -1.0, -1.0, 1.0)], 2))}])
        self.assertEqual(cli_cloud2.sent[2], [{"code": "mode", "value": "zone"}])
        self.assertEqual((out["zones"], out["started_with"]), (1, "0x3a + mode=zone"))

    def test_validation(self) -> None:
        ok = {"x1": -3000, "y1": -1000, "x2": -1000, "y2": 1000, "name": "A"}
        with self.client:
            post = lambda items: self.client.post("/api/mapedit/robot/forbidden", json={"forbidden": items})
            self.assertEqual(post([ok] * 7).status_code, 400)                        # en çok 6
            self.assertEqual(post([ok] * 6).status_code, 200)
            self.assertEqual(post([{**ok, "x2": ok["x1"] + 150}]).status_code, 400)    # < 0,20 m
            self.assertEqual(post([{**ok, "x1": "a"}]).status_code, 400)
            self.assertEqual(post([{**ok, "name": "x" * 65}]).status_code, 400)
            self.assertEqual(post([{**ok, "x1": 90000, "x2": 91000}]).status_code, 400)  # harita dışı -> kırpılınca boş
            self.assertEqual(post("x").status_code, 400)
            self.assertEqual(self.client.post("/api/mapedit/robot/forbidden", content=b"yok").status_code, 400)
            self.assertEqual(self.client.post("/api/mapedit/robot/forbidden", content=b'{"forbidden": [{"x1": NaN}]}').status_code, 400)
            self.assertEqual(post([]).status_code, 400)                               # boş liste: açık {"clear": true} gerekir
            n0 = len(self.cloud.sent)
            self.assertEqual(self.client.post("/api/mapedit/robot/forbidden", json={"forbidden": [], "clear": True}).status_code, 200)
            self.assertGreater(len(self.cloud.sent), n0)
            big = b'{"forbidden": [], "pad": "' + b"x" * (512 * 1024) + b'"}'
            self.assertEqual(self.client.post("/api/mapedit/robot/forbidden", content=big).status_code, 413)
            n = len(self.cloud.sent)
            self.assertEqual(post([{**ok, "x2": ok["x1"] + 150}]).status_code, 400)
            self.assertEqual(len(self.cloud.sent), n)   # geçersiz istek buluta hiçbir şey göndermez

    def test_clamped_to_live_extent(self) -> None:
        rm = roomlib.load_room_map()
        x0 = rm["x0"] * 1000
        with self.client:
            res = self.client.post("/api/mapedit/robot/forbidden", json={"forbidden": [
                {"x1": x0 - 5000, "y1": -1000, "x2": x0 + 1000, "y2": 1000, "name": "Taşan"}]})
            self.assertEqual(res.status_code, 200, res.text)
        pts = res.json()["areas"][0]["points"]
        self.assertAlmostEqual(min(p[0] for p in pts), round(x0 / 5) * 5 / 1000, places=2)

    def test_name_clipped_to_19_bytes_by_encoder(self) -> None:
        with self.client:
            self.client.post("/api/mapedit/robot/forbidden", json={"forbidden": [
                {"x1": 0, "y1": 0, "x2": 500, "y2": 500, "name": "ğüşiöçĞÜŞİÖÇ-ğüşiöç"}]})
            res = self.client.post("/api/mapedit/robot/query")
        name = res.json()["areas"][0]["name"]
        self.assertLessEqual(len(name.encode("utf-8")), 19)
        self.assertTrue("ğüşiöçĞÜŞİÖÇ-ğüşiöç".startswith(name))

    def test_query_and_no_report(self) -> None:
        with self.client:
            res = self.client.post("/api/mapedit/robot/query")
            self.assertEqual(res.status_code, 200, res.text)
            self.assertEqual(res.json()["areas"], [])
            self.cloud.silent = True
            res = self.client.post("/api/mapedit/robot/query")
            self.assertEqual(res.status_code, 502)
            self.assertIn("bildirmedi", res.json()["error"])

    def test_concurrent_job_gets_409_and_requires_cloud(self) -> None:
        with self.client:
            class Locked:
                def locked(self): return True
            real = self.service._zone_lock
            self.service._zone_lock = Locked()
            self.assertEqual(self.client.post("/api/mapedit/robot/query").status_code, 409)
            self.assertEqual(self.client.post("/api/mapedit/robot/forbidden", json={"forbidden": [], "clear": True}).status_code, 409)
            self.service._zone_lock = real
            self.service.cfg["cloud"].update(access_id="", access_secret="")
            self.assertEqual(self.client.post("/api/mapedit/robot/query").status_code, 400)

    def test_clean_zones_still_enforces_minimum_for_25cm_blocks(self) -> None:
        # 25 cm'lik tek blok 250 mm'lik dikdörtgen verir: sunucu reddeder (istemci 300 mm'ye genişletir)
        with self.client:
            res = self.client.post("/api/clean/zones", json={"zones": [[0, 0, 250, 250]]})
            self.assertEqual(res.status_code, 400)
            res = self.client.post("/api/clean/zones", json={"zones": [[-25, -25, 275, 275]], "passes": 3})
            self.assertEqual(res.status_code, 200, res.text)
            self.assertEqual(res.json()["passes"], 3)


if __name__ == "__main__":
    unittest.main()
