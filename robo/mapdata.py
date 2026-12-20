"""Tuya/Thing laser harita dosyaları için sınırlı, bağımsız çözücü.

Şu an gerçek Arçelik RS 9231 fixture'ıyla doğrulanan v2 ``app_map`` biçimi
desteklenir: 24 bayt başlık, ham LZ4 blok, oda kayıtları ve isteğe bağlı rota.
Başka sürümleri desteklediğimiz iddiası yoktur.
"""

from __future__ import annotations

import struct
from dataclasses import dataclass
from typing import Any, Iterator

HEADER_SIZE = 24
PATH_HEADER_SIZE = 13
ROOM_RECORD_SIZE = 47
ROOM_NAME_SIZE = 20
MAX_DECOMPRESSED_SIZE = 64 * 1024 * 1024


class MapFormatError(ValueError):
    """Harita baytları bilinen veya güvenli sınırlara uymuyor."""


@dataclass(frozen=True)
class MapHeader:
    version: int
    map_id: str
    map_type: int
    width: int
    height: int
    origin_x: int
    origin_y: int
    resolution: int
    pile_x: int
    pile_y: int
    uncompressed_size: int
    compressed_size: int


@dataclass(frozen=True)
class Room:
    room_id: int
    name: str
    order: int
    sweep_count: int
    mop_count: int
    color_order: int
    sweep_forbidden: int
    mop_forbidden: int
    fan: int
    water_level: int
    y_mode: int
    vertices: tuple[tuple[int, int], ...]

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.room_id,
            "name": self.name,
            "order": self.order,
            "sweep_count": self.sweep_count,
            "mop_count": self.mop_count,
            "color_order": self.color_order,
            "sweep_forbidden": self.sweep_forbidden,
            "mop_forbidden": self.mop_forbidden,
            "fan": self.fan,
            "water_level": self.water_level,
            "y_mode": self.y_mode,
            "vertices": [list(point) for point in self.vertices],
        }


@dataclass(frozen=True)
class VacuumMap:
    header: MapHeader
    pixels: bytes
    rooms: tuple[Room, ...]
    path: tuple[tuple[int, int], ...]
    path_tail: bytes

    def path_grid(self) -> tuple[tuple[float, float], ...]:
        """Gözlenen v2 dönüşümü; ham ``path`` değerleri de saklanır.

        X/10 ve ters Y/10 açık kaynak v1 çözücüyle aynıdır. Başlık orijinini
        ekleme davranışı gerçek RS 9231 fixture'ına göre çıkarılmıştır ve başka
        modellerde yeniden doğrulanmalıdır.
        """
        return tuple(
            ((self.header.origin_x + x) / 10.0, (self.header.origin_y - y) / 10.0)
            for x, y in self.path
        )

    def pixel_rows_rle(self) -> list[list[list[int]]]:
        """Her satırı ``[değer, tekrar]`` çiftleriyle döndür; satır taşması olmaz."""
        width = self.header.width
        return [
            [[value, count] for value, count in _row_rle(self.pixels[y * width : (y + 1) * width])]
            for y in range(self.header.height)
        ]

    def to_dict(self) -> dict[str, Any]:
        h = self.header
        return {
            "format": "tuya-laser-v2",
            "map_id": h.map_id,
            "map_type": h.map_type,
            "version": h.version,
            "width": h.width,
            "height": h.height,
            "origin": {"x": h.origin_x, "y": h.origin_y},
            "resolution": h.resolution,
            "pile": {"x": h.pile_x, "y": h.pile_y},
            "compressed_size": h.compressed_size,
            "uncompressed_size": h.uncompressed_size,
            "pixel_rows_rle": self.pixel_rows_rle(),
            "rooms": [room.to_dict() for room in self.rooms],
            "path_raw": [list(point) for point in self.path],
            "path_grid": [list(point) for point in self.path_grid()],
            "path_tail_hex": self.path_tail.hex(),
        }


def _row_rle(row: bytes) -> Iterator[tuple[int, int]]:
    if not row:
        return
    value = row[0]
    count = 1
    for current in row[1:]:
        if current == value:
            count += 1
        else:
            yield value, count
            value = current
            count = 1
    yield value, count


def _u16(data: bytes, offset: int) -> int:
    return int.from_bytes(data[offset : offset + 2], "big")


def _s16(data: bytes, offset: int) -> int:
    return int.from_bytes(data[offset : offset + 2], "big", signed=True)


def _lz4_length(source: bytes, position: int, initial: int) -> tuple[int, int]:
    length = initial
    if initial != 0x0F:
        return length, position
    while True:
        if position >= len(source):
            raise MapFormatError("LZ4 uzunluk alanı dosya sonunda kaldı")
        part = source[position]
        position += 1
        length += part
        if part != 0xFF:
            return length, position


def _decompress_lz4(source: bytes, expected_size: int) -> bytes:
    """Ham LZ4 blok çöz; beklenen boyutu aşan çıktıyı erken reddet."""
    output = bytearray()
    position = 0
    while position < len(source):
        token = source[position]
        position += 1
        literal_length, position = _lz4_length(source, position, token >> 4)
        literal_end = position + literal_length
        if literal_end > len(source):
            raise MapFormatError("LZ4 literal bloğu eksik")
        output.extend(source[position:literal_end])
        position = literal_end
        if len(output) > expected_size:
            raise MapFormatError("LZ4 çıktısı başlıktaki boyutu aşıyor")
        if position == len(source):
            break
        if position + 2 > len(source):
            raise MapFormatError("LZ4 eşleşme ofseti eksik")
        offset = source[position] | (source[position + 1] << 8)
        position += 2
        if offset == 0 or offset > len(output):
            raise MapFormatError("LZ4 eşleşme ofseti geçersiz")
        match_length, position = _lz4_length(source, position, token & 0x0F)
        match_length += 4
        if len(output) + match_length > expected_size:
            raise MapFormatError("LZ4 eşleşmesi beklenen boyutu aşıyor")
        for _ in range(match_length):
            output.append(output[-offset])
    if len(output) != expected_size:
        raise MapFormatError(f"LZ4 boyutu {len(output)}; beklenen {expected_size}")
    return bytes(output)


def _decode_rooms(data: bytes) -> tuple[Room, ...]:
    if not data:
        return ()
    if len(data) < 2:
        raise MapFormatError("Oda bölümü eksik")
    count = data[1]
    position = 2
    rooms = []
    for _ in range(count):
        end = position + ROOM_RECORD_SIZE
        if end > len(data):
            raise MapFormatError("Oda kaydı eksik")
        record = data[position:end]
        name_length = record[26]
        if name_length > ROOM_NAME_SIZE:
            raise MapFormatError("Oda adı 20 bayt sınırını aşıyor")
        name = record[27 : 27 + name_length].decode("utf-8", errors="replace")
        vertex_count = record[46]
        position = end
        vertex_bytes = vertex_count * 4
        if position + vertex_bytes > len(data):
            raise MapFormatError("Oda köşe noktaları eksik")
        vertices = tuple(
            (_s16(data, position + index), _s16(data, position + index + 2))
            for index in range(0, vertex_bytes, 4)
        )
        position += vertex_bytes
        rooms.append(
            Room(
                room_id=_u16(record, 0),
                name=name,
                order=_u16(record, 2),
                sweep_count=_u16(record, 4),
                mop_count=_u16(record, 6),
                color_order=record[8],
                sweep_forbidden=record[9],
                mop_forbidden=record[10],
                fan=record[11],
                water_level=record[12],
                y_mode=record[13],
                vertices=vertices,
            )
        )
    if position != len(data):
        raise MapFormatError(f"Oda bölümünde {len(data) - position} çözülemeyen bayt kaldı")
    return tuple(rooms)


def _decode_path(data: bytes) -> tuple[tuple[tuple[int, int], ...], bytes]:
    if not data:
        return (), b""
    if len(data) < PATH_HEADER_SIZE:
        raise MapFormatError("Rota başlığı eksik")
    count = int.from_bytes(data[:3], "big")
    end = PATH_HEADER_SIZE + count * 4
    if end > len(data):
        raise MapFormatError("Rota noktaları başlıktaki sayıdan az")
    points = tuple(
        (_s16(data, offset), _s16(data, offset + 2))
        for offset in range(PATH_HEADER_SIZE, end, 4)
    )
    # RS 9231 fixture'ında 12 bayt ek alan var. Anlamı doğrulanmadığı için rota
    # noktasına dönüştürmeden ham olarak koruyoruz.
    return points, data[end:]


def decode_tuya_map(data: bytes) -> VacuumMap:
    """Bir v2 ``app_map`` dosyasını doğrula ve ortak modele dönüştür."""
    if len(data) < HEADER_SIZE:
        raise MapFormatError("Harita 24 bayt başlıktan kısa")
    version = data[0]
    if version != 2:
        raise MapFormatError(f"Desteklenmeyen harita sürümü: {version}; yalnızca v2 destekleniyor")

    width = _u16(data, 4)
    height = _u16(data, 6)
    uncompressed_size = int.from_bytes(data[18:22], "big")
    compressed_size = _u16(data, 22)
    if not width or not height or width * height > uncompressed_size:
        raise MapFormatError("Harita boyutları açılmış veri boyutuyla uyumsuz")
    if uncompressed_size > MAX_DECOMPRESSED_SIZE:
        raise MapFormatError("Harita güvenli boyut sınırını aşıyor")
    compressed_end = HEADER_SIZE + compressed_size
    if compressed_end > len(data):
        raise MapFormatError("Sıkıştırılmış harita bloğu eksik")

    header = MapHeader(
        version=version,
        map_id=data[1:3].hex(),
        map_type=data[3],
        width=width,
        height=height,
        origin_x=_s16(data, 8),
        origin_y=_s16(data, 10),
        resolution=_u16(data, 12),
        pile_x=_s16(data, 14),
        pile_y=_s16(data, 16),
        uncompressed_size=uncompressed_size,
        compressed_size=compressed_size,
    )
    raw = _decompress_lz4(data[HEADER_SIZE:compressed_end], uncompressed_size)
    map_area = width * height
    pixels = raw[:map_area]
    rooms = _decode_rooms(raw[map_area:])
    path, path_tail = _decode_path(data[compressed_end:])
    return VacuumMap(header, pixels, rooms, path, path_tail)
