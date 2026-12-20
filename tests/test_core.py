"""Yerel protokol, model ve eylem çözümleme testleri (cihaz gerekmez).

Çalıştırma:  py -m unittest discover -s tests -v
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from robo import config  # noqa: E402
from robo.cloud.client import TuyaCloudClient  # noqa: E402
from robo.lan import protocol as p  # noqa: E402
from robo.lan.discovery import UDP_KEY, decode_udp  # noqa: E402
from robo.model import CommandError, VacuumStatus, resolve_action  # noqa: E402
from robo.schema import DpSchema, SchemaError  # noqa: E402

KEY = b"0123456789abcdef"


class FrameTests(unittest.TestCase):
    def test_roundtrip(self):
        payload = b"hello"
        frame = p.encode_frame(p.Command.CONTROL, payload, seq=7)
        # Giden çerçevede return code alanı yoktur
        parsed = p.parse_frame(frame, expect_retcode=False)
        self.assertEqual((parsed.seq, parsed.cmd, parsed.payload), (7, p.Command.CONTROL, payload))
        self.assertEqual(parsed.total_length, len(frame))
        self.assertEqual(frame[:4], p.PREFIX_BIN)
        self.assertEqual(frame[-4:], p.SUFFIX_BIN)

    def test_incomplete_returns_none(self):
        frame = p.encode_frame(p.Command.STATUS, b"x" * 40, seq=1)
        self.assertIsNone(p.parse_frame(frame[:-1], expect_retcode=False))
        self.assertIsNone(p.parse_frame(frame[:10]))

    def test_bad_prefix_raises(self):
        with self.assertRaises(p.ProtocolError):
            p.parse_frame(b"\x00\x00\x00\x00" + b"\x00" * 20)

    def test_retcode_is_parsed(self):
        # Gelen çerçevede payload alanının ilk 4 baytı return code'dur
        body = b'{"dps":{}}'
        length = 4 + len(body) + 8
        head = p._HEADER.pack(p.PREFIX, 3, 10, length)
        buf = head + p._RETCODE.pack(0) + body
        buf += p._END.pack(__import__("binascii").crc32(buf) & 0xFFFFFFFF, p.SUFFIX)
        parsed = p.parse_frame(buf)
        self.assertEqual(parsed.retcode, 0)
        self.assertEqual(parsed.payload, body)

    def test_crc_mismatch_is_flagged(self):
        frame = bytearray(p.encode_frame(p.Command.STATUS, b"abc"))
        frame[-6] ^= 0xFF  # crc alanını boz
        self.assertFalse(p.parse_frame(bytes(frame), expect_retcode=False).crc_ok)


class MessageTests(unittest.TestCase):
    def test_control_roundtrip(self):
        obj = p.build_control("dev1", {"switch": True}, t=1700000000)
        raw = p.encode_message(KEY, p.Command.CONTROL, obj, seq=2)
        frame = p.parse_frame(raw, expect_retcode=False)
        # CONTROL komutlarında şifreli verinin önünde sürüm başlığı vardır
        self.assertTrue(frame.payload.startswith(b"3.3"))
        self.assertEqual(p.decode_message(KEY, frame), obj)
        self.assertEqual(obj["dps"], {"switch": True})

    def test_dp_query_has_no_version_header(self):
        raw = p.encode_message(KEY, p.Command.DP_QUERY, p.build_dp_query("dev1"), seq=3)
        self.assertFalse(p.parse_frame(raw, expect_retcode=False).payload.startswith(b"3.3"))

    def test_decrypt_device_response(self):
        # Cihazın göndereceği biçimi taklit et
        body = json.dumps({"dps": {"1": True, "2": "auto"}, "t": 1}, separators=(",", ":")).encode()
        payload = p.VERSION_33_HEADER + p.aes_encrypt(KEY, body)
        self.assertEqual(p.decode_payload(KEY, payload), {"dps": {"1": True, "2": "auto"}, "t": 1})

    def test_plain_json_response(self):
        self.assertEqual(p.decode_payload(KEY, b'{"dps":{"1":false}}'), {"dps": {"1": False}})

    def test_error_text_is_returned(self):
        self.assertEqual(p.decode_payload(KEY, b"data unvalid"), "data unvalid")

    def test_wrong_key_is_detected(self):
        payload = p.VERSION_33_HEADER + p.aes_encrypt(KEY, b'{"dps":{}}')
        with self.assertRaises(p.ProtocolError):
            p.aes_decrypt(b"ffffffffffffffff", payload[len(p.VERSION_33_HEADER) :])

    def test_key_length_is_checked(self):
        with self.assertRaises(p.ProtocolError):
            p.aes_encrypt(b"short", b"x")


class UdpTests(unittest.TestCase):
    def test_decode_broadcast(self):
        body = json.dumps({"ip": "192.168.1.118", "gwId": "dev1", "version": "3.3"}).encode()
        msg = p.aes_encrypt(UDP_KEY, body)
        self.assertEqual(decode_udp(msg)["gwId"], "dev1")

    def test_decode_plain(self):
        self.assertEqual(decode_udp(b'{"from":"app","ip":"1.2.3.4"}'), {"from": "app", "ip": "1.2.3.4"})

    def test_decode_garbage(self):
        self.assertIsNone(decode_udp(b"\x00" * 32))


class ModelTests(unittest.TestCase):
    def test_cleaning_state(self):
        st = VacuumStatus.from_dps(
            {"switch": True, "status": "sweep", "battery": 80, "clean_time": 12, "clean_area": 155, "fault": 0}
        )
        self.assertEqual(st.activity, "cleaning")
        self.assertEqual(st.battery, 80)
        self.assertEqual(st.clean_area_m2, 15.5)
        self.assertIsNone(st.mode)

    def test_paused_and_docked(self):
        paused = VacuumStatus.from_dps({"pause": True, "status": "sweep"})
        self.assertEqual(paused.activity, "paused")
        docked = VacuumStatus.from_dps({"status": "charge_done", "charge_status": True})
        self.assertEqual(docked.activity, "docked")
        charging = VacuumStatus.from_dps({"status": "charging"})
        self.assertEqual(charging.activity, "charging")
        # RS 9231: şarjdayken switch_charge açık kalır; durum yine de şarj sayılmalı
        sticky = VacuumStatus.from_dps({"status": "charging", "switch_charge": True, "mode": "chargego"})
        self.assertEqual(sticky.activity, "charging")
        going = VacuumStatus.from_dps({"status": "goto_charge", "switch_charge": True})
        self.assertEqual(going.activity, "returning")
        self.assertEqual(VacuumStatus.from_dps({"status": "goto_charge"}).activity, "returning")
        # tüm ev temizliği sırasında cihaz "smart" bildirir (Boşta görünmemeli)
        self.assertEqual(VacuumStatus.from_dps({"status": "smart", "power_go": True, "mode": "smart"}).activity, "cleaning")
        self.assertEqual(VacuumStatus.from_dps({"status": "goto_pos"}).activity, "cleaning")
        dust = VacuumStatus.from_dps({"status": "amicro_collect_dust", "switch_charge": True})
        self.assertEqual(dust.activity, "docked")
        err = VacuumStatus.from_dps({"status": "fault", "fault": 5})
        self.assertEqual(err.activity, "error")
        self.assertEqual(VacuumStatus.from_dps({}).activity, "idle")

    def test_alt_code_names(self):
        st = VacuumStatus.from_dps({"power_go": True, "electricity_left": 55, "fan_speed": "strong"})
        self.assertTrue(st.power)
        self.assertEqual(st.battery, 55)
        self.assertEqual(st.suction, "strong")


class ActionTests(unittest.TestCase):
    SCHEMA = DpSchema.from_cloud(
        [
            {"code": "switch", "type": "Boolean"},
            {"code": "pause", "type": "Boolean"},
            {"code": "mode", "type": "Enum", "values": '{"range":["auto","edge","spot"]}'},
            {"code": "suction", "type": "Enum", "values": {"range": ["gentle", "normal", "strong"]}},
            {"code": "volume", "type": "Integer", "values": '{"min":0,"max":100}'},
            {"code": "switch_charge", "type": "Boolean"},
        ]
    )

    def test_simple_actions(self):
        s = self.SCHEMA
        self.assertEqual(resolve_action("start", schema=s), {"switch": True})
        self.assertEqual(resolve_action("pause", schema=s), {"pause": True})
        self.assertEqual(resolve_action("resume", schema=s), {"pause": False})
        self.assertEqual(resolve_action("dock", schema=s), {"switch_charge": True})

    def test_settings_are_validated(self):
        s = self.SCHEMA
        self.assertEqual(resolve_action("mode", "edge", schema=s), {"mode": "edge"})
        self.assertEqual(resolve_action("Suction", "Strong", schema=s), {"suction": "strong"})
        with self.assertRaises(SchemaError):
            resolve_action("mode", "turbo", schema=s)
        with self.assertRaises(SchemaError):
            resolve_action("volume", 500, schema=s)

    def test_unsupported_action(self):
        with self.assertRaises(CommandError):
            resolve_action("locate", schema=self.SCHEMA)
        with self.assertRaises(CommandError):
            resolve_action("dance", schema=self.SCHEMA)

    def test_without_schema_uses_reported_dps(self):
        dps = {"power_go": True, "seek": False}
        self.assertEqual(resolve_action("start", dps=dps), {"power_go": True})
        self.assertEqual(resolve_action("locate", dps=dps), {"seek": True})

    def test_start_resumes_when_paused(self):
        self.assertEqual(resolve_action("start", schema=self.SCHEMA, dps={"pause": True}), {"pause": False})


class SignTests(unittest.TestCase):
    """İmza metninin satır yapısı (tinytuya Cloud.py ile aynı biçim)."""

    def _expected(self, string_to_sign: str) -> str:
        import hashlib
        import hmac

        return hmac.new(b"secret", string_to_sign.encode(), hashlib.sha256).hexdigest().upper()

    def test_token_request(self):
        c = TuyaCloudClient("id", "secret", "eu")
        expected = self._expected(f"id1700000000000GET\n{hashlib.sha256(b'').hexdigest()}\n\n/v1.0/token?grant_type=1")
        self.assertEqual(c._sign("", 1700000000000, "GET", "", "/v1.0/token?grant_type=1"), expected)

    def test_request_with_token(self):
        c = TuyaCloudClient("id", "secret", "eu")
        body = '{"commands":[]}'
        expected = self._expected(
            f"idtok1700000000000POST\n{hashlib.sha256(body.encode()).hexdigest()}\n\n/v1.0/iot-03/devices/x/commands"
        )
        self.assertEqual(c._sign("tok", 1700000000000, "POST", body, "/v1.0/iot-03/devices/x/commands"), expected)

    def test_expired_token_refresh_signs_without_token(self):
        """Süresi dolan belirteç yenilenirken istek eski belirteçle imzalanmamalı (Tuya 1004 sign invalid)."""
        c = TuyaCloudClient("id", "secret", "eu")
        c._token, c._token_exp = "eski", 0.0
        seen = []

        def fake_request(method, url, headers=None, content=None):
            seen.append(dict(headers))
            payload = ({"success": True, "result": {"access_token": "yeni", "expire_time": 7200}} if "/v1.0/token" in url
                       else {"success": True, "result": []})
            return type("R", (), {"status_code": 200, "json": lambda self: payload, "text": ""})()

        c._http.request = fake_request
        c._ensure_token()
        self.assertNotIn("access_token", seen[0])
        self.assertIn("secret", seen[0])
        self.assertEqual(c._token, "yeni")


class DirectionTests(unittest.TestCase):
    """Gerçek süpürgenin şeması: "ileri" listede yok, cihaz "foward" kullanıyor."""

    SCHEMA = DpSchema.from_config(
        {
            "functions": [
                {
                    "code": "direction_control",
                    "type": "Enum",
                    "values": '{"range":["backward","turn_left","turn_right","stop"]}',
                }
            ]
        }
    )

    def test_forward_uses_tuya_spelling(self):
        self.assertEqual(resolve_action("direction", "forward", self.SCHEMA), {"direction_control": "foward"})

    def test_listed_directions_pass_validation(self):
        self.assertEqual(resolve_action("direction", "turn_left", self.SCHEMA), {"direction_control": "turn_left"})
        self.assertEqual(resolve_action("direction", "STOP", self.SCHEMA), {"direction_control": "stop"})

    def test_unknown_direction_rejected(self):
        with self.assertRaises(SchemaError):
            resolve_action("direction", "jump", self.SCHEMA)


class DpMapTests(unittest.TestCase):
    """Yerel ağda DP numarası <-> kod adı çevirisi (gerçek süpürgenin eşlemesi)."""

    SPEC = {
        "functions": [{"code": "power_go", "dp_id": 1, "type": "Boolean", "values": "{}"}],
        "status": [
            {"code": "power_go", "dp_id": 1, "type": "Boolean", "values": "{}"},
            {"code": "status", "dp_id": 5, "type": "Enum", "values": '{"range":["standby"]}'},
            {"code": "electricity_left", "dp_id": 8, "type": "Integer", "values": "{}"},
        ],
    }

    def test_schema_builds_map(self):
        schema = DpSchema.from_config(self.SPEC)
        self.assertEqual(schema.dp_map, {"power_go": "1", "status": "5", "electricity_left": "8"})

    def test_client_translates_both_ways(self):
        from robo.lan.client import TuyaLanClient

        c = TuyaLanClient("dev", "127.0.0.1", "0123456789abcdef", dp_map=DpSchema.from_config(self.SPEC).dp_map)
        self.assertEqual(c._to_device({"power_go": True, "unknown": 1}), {"1": True, "unknown": 1})
        asyncio.run(c._apply_update({"1": False, "5": "standby", "8": 100, "103": False}))
        self.assertEqual(c.dps, {"power_go": False, "status": "standby", "electricity_left": 100, "103": False})
        st = VacuumStatus.from_dps(c.dps, DpSchema.from_config(self.SPEC))
        self.assertEqual(st.battery, 100)


class ConfigTests(unittest.TestCase):
    def test_defaults_contain_known_device(self):
        from unittest import mock

        # Gerçek config.json'dan bağımsız: yalnızca varsayılanlar
        with mock.patch.object(config, "CONFIG_PATH", Path(__file__).parent / "_yok_config.json"):
            cfg = config.load()
        self.assertEqual(cfg["device"]["id"], config.DEFAULT_DEVICE["id"])
        self.assertFalse(config.is_lan_ready(cfg))


if __name__ == "__main__":
    unittest.main()
