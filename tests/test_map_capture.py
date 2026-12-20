from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

from tools.tuya_map_capture import (
    FILE_LIST_ACTION,
    STORAGE_CONFIG_ACTION,
    TuyaMapCapture,
    is_map_download,
    public_url,
    request_action,
)


def request(url: str, text: str = "", content_type: str = ""):
    return SimpleNamespace(
        url=url,
        method="POST",
        text=text,
        headers={"content-type": content_type},
    )


class CaptureHelpersTest(unittest.TestCase):
    def test_action_from_query_and_form(self):
        self.assertEqual(
            request_action(request("https://a.tuyaeu.com/api?a=" + STORAGE_CONFIG_ACTION)),
            STORAGE_CONFIG_ACTION,
        )
        self.assertEqual(
            request_action(
                request(
                    "https://a.tuyaeu.com/api",
                    "v=1.0&a=" + FILE_LIST_ACTION + "&postData=private",
                    "application/x-www-form-urlencoded",
                )
            ),
            FILE_LIST_ACTION,
        )

    def test_action_from_json_and_unknown_is_ignored(self):
        self.assertEqual(
            request_action(
                request(
                    "https://a.tuyaeu.com/api",
                    json.dumps({"action": FILE_LIST_ACTION, "token": "private"}),
                    "application/json",
                )
            ),
            FILE_LIST_ACTION,
        )
        self.assertIsNone(request_action(request("https://example.com", "a=other.action")))

    def test_public_url_drops_signed_query(self):
        req = request("https://files.example/layout/lay.bin?Signature=secret&token=secret")
        self.assertEqual(public_url(req), "https://files.example/layout/lay.bin")
        self.assertTrue(is_map_download(req))
        self.assertFalse(is_map_download(request("https://example.com/config.json")))


class CaptureResponseTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.capture = TuyaMapCapture()
        self.capture.session = Path(self.temp.name) / "session"

    def tearDown(self):
        self.temp.cleanup()

    def flow(self, req, body: bytes, status: int = 200):
        return SimpleNamespace(
            request=req,
            response=SimpleNamespace(
                status_code=status,
                raw_content=body,
                headers={"content-type": "application/octet-stream"},
            ),
        )

    def test_map_is_saved_without_signed_url_in_event(self):
        req = request("https://files.example/layout/lay.bin?Signature=secret")
        req.method = "GET"
        self.capture.response(self.flow(req, b"\x00\x01map-data"))

        saved = list((self.capture.session / "maps").glob("*.bin"))
        self.assertEqual(len(saved), 1)
        self.assertEqual(saved[0].read_bytes(), b"\x00\x01map-data")
        event_text = (self.capture.session / "events.jsonl").read_text(encoding="utf-8")
        self.assertNotIn("secret", event_text)
        self.assertNotIn("Signature", event_text)

    def test_private_api_body_is_not_copied_to_event_log(self):
        req = request("https://a.tuyaeu.com/api?a=" + STORAGE_CONFIG_ACTION)
        body = json.dumps({"result": {"ak": "private-ak", "token": "private-token"}}).encode()
        self.capture.response(self.flow(req, body))

        private = self.capture.session / "private" / "storage-config.private.json"
        self.assertEqual(private.read_bytes(), body)
        event_text = (self.capture.session / "events.jsonl").read_text(encoding="utf-8")
        self.assertNotIn("private-ak", event_text)
        self.assertNotIn("private-token", event_text)


if __name__ == "__main__":
    unittest.main()
