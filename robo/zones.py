"""Yasak alan (0x38/0x39) ve bölge temizliği (0x3a/0x3b) komutları — DP 15 ``command_trans``.

Bayt düzeni Tuya'nın MIT lisanslı ``@ray-js/robot-protocol`` (1.0.6) kodlayıcılarından alınmıştır.
Bu robot "sürüm 0" çerçeve kullanır (cihazın kendi raporlarıyla doğrulandı):

    aa | 00 | uzunluk (1 bayt: komut+veri) | komut | veri | toplam (komut+veri baytları mod 256)

Koordinatlar: robotun anlık harita çerçevesinde, 1 birim = 5 mm (yani metre × 200), işaretli 16 bit,
büyük-uçlu. X sağa, Y yukarı (rota noktalarıyla aynı çerçeve).

Koordinatlar her zaman robotun ŞU ANKİ haritasında verilmelidir (maketteki "Güncel harita" katı).
Eski kayıtlı kat arşivlerinden (Grid.map) dönüşümle gönderme denendi ve robot yanlış yere gitti;
``SavedToLive`` yalnızca kayıt için duruyor, kullanmayın.
"""

from __future__ import annotations

import base64
import math
from dataclasses import dataclass

UNITS_PER_M = 200  # 5 mm
NAME_FIELD = 19

CMD_SET_AREA, CMD_AREA_REPORT = 0x38, 0x39
CMD_ZONE_CLEAN, CMD_ZONE_REPORT = 0x3A, 0x3B
CMD_WALL_REPORT = 0x13

MODE_ALL, MODE_NO_SWEEP, MODE_NO_MOP = 0, 1, 2


class ZoneError(ValueError):
    pass


def frame(cmd: int, data: bytes = b"") -> bytes:
    body = bytes([cmd]) + data
    if len(body) > 255:
        raise ZoneError(f"Çerçeve çok uzun ({len(body)} bayt); daha az alan gönderin")
    return bytes([0xAA, 0x00, len(body)]) + body + bytes([sum(body) & 0xFF])


def parse_frame(raw: bytes) -> tuple[int, bytes]:
    if len(raw) < 4 or raw[0] != 0xAA:
        raise ZoneError(f"Tanınmayan çerçeve: {raw.hex()}")
    if raw[1] == 0x00:
        n, start = raw[2], 3
    else:  # sürüm 1: 4 baytlık uzunluk
        n, start = int.from_bytes(raw[2:6], "big"), 6
    body = raw[start : start + n]
    if len(body) != n or start + n >= len(raw) or raw[start + n] != (sum(body) & 0xFF):
        raise ZoneError(f"Bozuk çerçeve: {raw.hex()}")
    return body[0], body[1:]


def _coord(v_m: float) -> bytes:
    raw = round(v_m * UNITS_PER_M)
    if not -32768 <= raw <= 32767:
        raise ZoneError(f"Koordinat aralık dışı: {v_m} m")
    return (raw & 0xFFFF).to_bytes(2, "big")


def _name(name: str) -> bytes:
    # 19 bayta sığdır; çok baytlı UTF-8 karakteri ortadan bölme
    b = name.encode("utf-8")[:NAME_FIELD].decode("utf-8", "ignore").encode("utf-8")
    return bytes([len(b)]) + b.ljust(NAME_FIELD, b"\0")


def _points(points: list[tuple[float, float]]) -> bytes:
    if not 2 <= len(points) <= 255:
        raise ZoneError("Bir alan en az 2 köşe içermeli")
    return bytes([len(points)]) + b"".join(_coord(x) + _coord(y) for x, y in points)


def rect(x1: float, y1: float, x2: float, y2: float) -> list[tuple[float, float]]:
    return [(x1, y1), (x2, y1), (x2, y2), (x1, y2)]


def encode_forbidden(areas: list[list[tuple[float, float]]], mode: int = MODE_ALL,
                     names: list[str] | None = None) -> bytes:
    """0x38 sürüm 1: [01][alan sayısı] + her alan [mod][köşe sayısı][x y …][ad uzunluğu][ad 19B]."""
    data = bytes([1, len(areas)])
    for i, pts in enumerate(areas):
        name = (names[i] if names and i < len(names) else "") or f"Yasak {i + 1}"
        data += bytes([mode]) + _points(pts) + _name(name)
    return frame(CMD_SET_AREA, data)


def encode_zone_clean(zones: list[list[tuple[float, float]]], clean_times: int = 1) -> bytes:
    """0x3a sürüm 1: [01][temizlik sayısı][bölge sayısı] + her bölge [köşe sayısı][x y …][ad uzunluğu][ad 19B]."""
    if not zones:
        raise ZoneError("En az bir bölge gerekli")
    data = bytes([1, clean_times, len(zones)])
    for i, pts in enumerate(zones):
        data += _points(pts) + _name(f"Bolge {i + 1}")
    return frame(CMD_ZONE_CLEAN, data)


def request(cmd: int) -> bytes:
    return frame(cmd)


def _s16(b: bytes, o: int) -> int:
    return int.from_bytes(b[o : o + 2], "big", signed=True)


def decode_areas(data: bytes) -> dict:
    """0x39 raporu (sürüm 1) -> {'version', 'areas': [{'mode', 'points' (m), 'name'}]}."""
    version, count, o, areas = data[0], data[1], 2, []
    for _ in range(count):
        mode = data[o]; o += 1
        if version == 2:
            o += 1
        n = data[o]; o += 1
        pts = [(_s16(data, o + 4 * k) / UNITS_PER_M, _s16(data, o + 4 * k + 2) / UNITS_PER_M) for k in range(n)]
        o += 4 * n
        ln = data[o]; o += 1
        name = data[o : o + ln].decode("utf-8", "replace"); o += NAME_FIELD
        areas.append({"mode": mode, "points": pts, "name": name})
    return {"version": version, "areas": areas}


def b64(raw: bytes) -> str:
    return base64.b64encode(raw).decode("ascii")


@dataclass(frozen=True)
class SavedToLive:
    """GÜVENİLMEZ (gerçek robotta yanlış yere gönderdi). Kayıtlı harita (maket) metre koordinatı -> robotun anlık harita metre koordinatı.

    Ölçülen ters yön: live -> saved = R(theta) · p + t.
    """

    theta: float = math.radians(-91.25)
    tx: float = 2.58
    ty: float = 0.31

    def __call__(self, x: float, y: float) -> tuple[float, float]:
        dx, dy = x - self.tx, y - self.ty
        c, s = math.cos(-self.theta), math.sin(-self.theta)
        return (c * dx - s * dy, s * dx + c * dy)

    def inverse(self, x: float, y: float) -> tuple[float, float]:
        c, s = math.cos(self.theta), math.sin(self.theta)
        return (c * x - s * y + self.tx, s * x + c * y + self.ty)


UST_KAT = SavedToLive()
