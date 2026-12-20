from __future__ import annotations

import struct
import unittest
from pathlib import Path

from robo.mapdata import MapFormatError, _decompress_lz4, decode_tuya_map


def make_v2_fixture() -> bytes:
    """Ev haritası içermeyen, 2x2 piksellik sentetik v2 dosyası."""
    pixels = bytes([224, 15, 23, 241])
    record = bytearray(47)
    struct.pack_into(">4H", record, 0, 1, 0, 0, 0)
    record[8:14] = bytes([255, 0, 0, 0, 0, 0])
    record[26] = 5
    record[27:32] = b"Room1"
    raw = pixels + bytes([1, 1]) + record

    # Tek LZ4 literal dizisi; decoder'ın eşleşme kopyalama yolu ayrıca test edilir.
    compressed = bytes([0xF0, len(raw) - 15]) + raw
    header = struct.pack(
        ">12H", 0x02A0, 0x3101, 2, 2, 1830, 610, 5, 140, 165, 0, len(raw), len(compressed)
    )
    path_header = bytearray(13)
    path_header[:3] = (2).to_bytes(3, "big")
    path = struct.pack(">4h", -1648, 421, -1644, 412)
    tail = bytes.fromhex("aa0002130013aa00021b001b")
    return header + compressed + bytes(path_header) + path + tail


class MapDataTests(unittest.TestCase):
    def test_v2_layout_rooms_path_and_rle(self):
        result = decode_tuya_map(make_v2_fixture())
        self.assertEqual(result.header.width, 2)
        self.assertEqual(result.header.height, 2)
        self.assertEqual(result.pixels, bytes([224, 15, 23, 241]))
        self.assertEqual(result.pixel_rows_rle(), [[[224, 1], [15, 1]], [[23, 1], [241, 1]]])
        self.assertEqual([room.name for room in result.rooms], ["Room1"])
        self.assertEqual(result.path, ((-1648, 421), (-1644, 412)))
        self.assertEqual(result.path_grid(), ((18.2, 18.9), (18.6, 19.8)))
        self.assertEqual(result.path_tail.hex(), "aa0002130013aa00021b001b")
        self.assertEqual(result.to_dict()["format"], "tuya-laser-v2")

    def test_lz4_back_reference(self):
        # Dört literal + aynı dört bayttan sekiz bayt kopya + boş son dizi.
        compressed = b"\x44abcd\x04\x00\x00"
        self.assertEqual(_decompress_lz4(compressed, 12), b"abcdabcdabcd")

    def test_unsupported_version_and_truncation(self):
        fixture = bytearray(make_v2_fixture())
        fixture[0] = 1
        with self.assertRaises(MapFormatError):
            decode_tuya_map(bytes(fixture))
        with self.assertRaises(MapFormatError):
            decode_tuya_map(make_v2_fixture()[:30])

    def test_optional_real_fixture(self):
        path = Path(__file__).resolve().parents[1] / "data" / "maps" / "history-2608511820-app-map.bin"
        if not path.exists():
            self.skipTest("Yerel gerçek harita fixture'ı yok")
        result = decode_tuya_map(path.read_bytes())
        self.assertEqual((result.header.width, result.header.height), (299, 188))
        self.assertEqual([room.name for room in result.rooms], ["Room1", "Room2"])
        self.assertEqual(len(result.path), 418)
        self.assertEqual(len(result.path_tail), 12)


if __name__ == "__main__":
    unittest.main()
