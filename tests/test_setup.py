"""Tuya hesabı kurulum uçları ve cihaz verisinin arşivlenmesi (sahte bulut, geçici klasör)."""

import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from fastapi.testclient import TestClient

from robo import config
from robo.cloud import TuyaCloudError
from robo.server import setup
from robo.server.app import create_app
from robo.server.mapedit import MapEditor

SECRET = "gizli-anahtar-123"
BODY = {"access_id": "kimlik", "access_secret": SECRET, "region": "eu", "device_id": "yenicihaz001", "ip": "192.168.1.20"}


class FakeCloud:
    def __init__(self, access_id, secret, region):
        self.secret = secret

    def get_token(self):
        if self.secret == "yanlis":
            raise TuyaCloudError(1004, "sign invalid")

    def get_device(self, device_id):
        return {"id": device_id, "name": "Süpürge", "local_key": "0123456789abcdef", "category": "sd"}

    def get_specifications(self, device_id):
        return {"functions": [], "status": []}

    def get_functions(self, device_id):
        return []

    def close(self):
        pass


class SetupTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.maps = self.root / "data" / "maps"
        self.room_map = self.root / "robo" / "server" / "static" / "menubar" / "room-map.json"
        for p in (self.maps / "live-map.bin", self.room_map):
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text("{}")
        for target, attr, value in ((config, "CONFIG_PATH", self.root / "config.json"), (setup, "TuyaCloudClient", FakeCloud)):
            patcher = mock.patch.object(target, attr, value)
            patcher.start()
            self.addCleanup(patcher.stop)

        async def runner(cmd, timeout):
            return 1, "", "sahte"

        self.editor = MapEditor(root=self.root, maps_dir=self.maps, viewer_dir=self.root / "viewer3d", runner=runner, auto=False)
        self.app = create_app(self.editor)

    def client(self, host="127.0.0.1", url="http://127.0.0.1:8787"):
        return TestClient(self.app, client=(host, 5000), base_url=url)

    def test_save_never_returns_secret_and_archives_old_device(self):
        config.save({"device": {"id": "eskicihaz001", "ip": "192.168.1.9"}, "cloud": {}})
        res = self.client().post("/api/setup", json=BODY)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertTrue(res.json()["changed"] and res.json()["archived"])
        self.assertNotIn(SECRET, res.text + self.client().get("/api/setup").text)
        cfg = config.load()
        self.assertEqual((cfg["device"]["id"], cfg["device"]["ip"], cfg["cloud"]["access_secret"]), ("yenicihaz001", "192.168.1.20", SECRET))
        self.assertFalse(self.room_map.exists())
        self.assertEqual(len(list((self.root / "data" / "archive").glob("eskicihaz001-*/room-map.json"))), 1)

    def test_same_device_keeps_data_and_stored_secret(self):
        self.client().post("/api/setup", json=BODY)
        self.room_map.parent.mkdir(parents=True, exist_ok=True)
        self.room_map.write_text("{}")
        res = self.client().post("/api/setup", json={**BODY, "access_secret": "", "ip": ""})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertFalse(res.json()["changed"])
        self.assertTrue(self.room_map.exists())
        self.assertEqual(config.load()["cloud"]["access_secret"], SECRET)
        self.assertEqual(config.load()["device"]["ip"], "192.168.1.20")

    def test_rejected_input_writes_nothing(self):
        for body in ({**BODY, "access_secret": "yanlis"}, {**BODY, "device_id": "../x/y/z"}, {**BODY, "region": "xx"}, {**BODY, "ip": "8.8.8.8"}):
            self.assertEqual(self.client().post("/api/setup", json=body).status_code, 400, body)
        self.assertFalse(config.CONFIG_PATH.exists())
        self.assertTrue(self.room_map.exists())

    def test_only_this_computer_can_write(self):
        self.assertEqual(self.client(host="192.168.1.50").post("/api/setup", json=BODY).status_code, 403)
        self.assertEqual(self.client(url="http://evil.example").post("/api/setup", json=BODY).status_code, 403)
        res = self.client().post("/api/setup", content=json.dumps(BODY), headers={"Content-Type": "text/plain"})
        self.assertIn(res.status_code, (415, 422))
        remote = self.client(host="192.168.1.50").get("/api/setup").json()
        self.assertEqual(set(remote), {"device_id", "configured", "editable"})
        self.assertFalse(config.CONFIG_PATH.exists())


if __name__ == "__main__":
    unittest.main()
