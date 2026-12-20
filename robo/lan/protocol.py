"""Tuya yerel ağ (LAN) protokolü, sürüm 3.3: çerçeveleme ve şifreleme.

Çerçeve biçimi ("55AA"), bayt hizaları:

    offset  boyut  alan
    0       4      prefix    0x000055AA
    4       4      seqno     sıra numarası (yanıtta aynen döner)
    8       4      cmd       komut kodu (Command)
    12      4      length    payload + 8 (crc ve suffix dahil)
    16      N      payload
    16+N    4      crc32     prefix'ten payload sonuna kadar
    20+N    4      suffix    0x0000AA55

Giden çerçevede payload, cihaza özel ``localKey`` ile AES-128-ECB ile şifrelenmiş
sıkı JSON'dur. Çoğu komutta şifreli verinin önüne düz metin başlık ("3.3" + 12 sıfır
bayt) eklenir; DP_QUERY gibi komutlarda eklenmez.

Gelen çerçevelerde payload alanının ilk 4 baytı return code'dur; asıl veri ondan
sonra gelir.

Referans: tinytuya 1.21.2 (core/XenonDevice.py, core/message_helper.py) ve
tuya-convert'in UDP keşif anahtarı.
"""

from __future__ import annotations

import binascii
import json
import struct
from dataclasses import dataclass
from enum import IntEnum
from typing import Any

from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

PREFIX = 0x000055AA
PREFIX_BIN = b"\x00\x00\x55\xaa"
SUFFIX = 0x0000AA55
SUFFIX_BIN = b"\x00\x00\xaa\x55"

_HEADER = struct.Struct(">4I")  # prefix, seqno, cmd, length
_END = struct.Struct(">2I")  # crc, suffix
_RETCODE = struct.Struct(">i")
_HEADER_LEN = _HEADER.size  # 16
_END_LEN = _END.size  # 8
_RETCODE_LEN = _RETCODE.size  # 4

# "3.3" + 12 adet sıfır bayt
VERSION_33_HEADER = b"3.3" + b"\x00" * 12
# Şifreli veri başına sürüm başlığı eklenmeyen komutlar
NO_VERSION_HEADER_CMDS = {9, 10, 16, 18}

# Cihazın kendi kendine gönderdiği durum güncellemesi
MAX_PAYLOAD = 1 << 20


class Command(IntEnum):
    """Tuya LAN komut kodları (lan_protocol.h)."""

    CONTROL = 7  # DP değerlerini ayarla
    STATUS = 8  # Cihazın kendiliğinden gönderdiği durum güncellemesi
    HEART_BEAT = 9
    DP_QUERY = 10  # Tüm DP'leri sor
    CONTROL_NEW = 13
    DP_QUERY_NEW = 16
    UPDATEDPS = 18  # Belirli DP'lerin yeniden gönderilmesini iste


class ProtocolError(Exception):
    """Çerçeve veya şifreleme hatası."""


@dataclass
class Frame:
    """Ayrıştırılmış bir çerçeve."""

    seq: int
    cmd: int
    retcode: int
    payload: bytes
    crc_ok: bool
    total_length: int  # Çerçevenin toplam bayt sayısı


# ----------------------------------------------------------------------------
# AES-128-ECB + PKCS7
# ----------------------------------------------------------------------------


def _cipher(key: bytes, encrypt: bool):
    if len(key) != 16:
        raise ProtocolError(f"localKey 16 bayt olmalı (mevcut: {len(key)})")
    algo = algorithms.AES(key)
    if encrypt:
        return Cipher(algo, modes.ECB()).encryptor()
    return Cipher(algo, modes.ECB()).decryptor()


def aes_encrypt(key: bytes, data: bytes) -> bytes:
    pad = 16 - len(data) % 16
    data = data + bytes([pad]) * pad
    enc = _cipher(key, True)
    return enc.update(data) + enc.finalize()


def aes_decrypt(key: bytes, data: bytes) -> bytes:
    if not data or len(data) % 16:
        raise ProtocolError("Şifreli veri 16'nın katı uzunlukta değil")
    dec = _cipher(key, False)
    raw = dec.update(data) + dec.finalize()
    pad = raw[-1]
    if not 1 <= pad <= 16 or raw[-pad:] != bytes([pad]) * pad:
        raise ProtocolError("Geçersiz dolgu: anahtar yanlış olabilir")
    return raw[:-pad]


# ----------------------------------------------------------------------------
# Çerçeve
# ----------------------------------------------------------------------------


def encode_frame(cmd: int, payload: bytes, seq: int = 0) -> bytes:
    """Ham payload'ı çerçeveye sar."""
    header = _HEADER.pack(PREFIX, seq & 0xFFFFFFFF, cmd, len(payload) + _END_LEN)
    body = header + payload
    crc = binascii.crc32(body) & 0xFFFFFFFF
    return body + _END.pack(crc, SUFFIX)


def parse_frame(buf: bytes, expect_retcode: bool = True) -> Frame | None:
    """Tamponun başındaki çerçeveyi ayrıştır.

    Cihazdan gelen çerçevelerde payload alanının başında 4 baytlık return code
    vardır (``expect_retcode=True``); bizim gönderdiğimiz çerçevelerde yoktur.
    Veri henüz tam gelmediyse ``None`` döner; bozuksa ``ProtocolError``.
    """
    retcode_len = _RETCODE_LEN if expect_retcode else 0
    if len(buf) < _HEADER_LEN:
        return None
    prefix, seq, cmd, length = _HEADER.unpack_from(buf, 0)
    if prefix != PREFIX:
        raise ProtocolError(f"Geçersiz çerçeve başlığı: 0x{prefix:08x}")
    if length < retcode_len + _END_LEN or length > MAX_PAYLOAD:
        raise ProtocolError(f"Geçersiz uzunluk alanı: {length}")
    total = _HEADER_LEN + length
    if len(buf) < total:
        return None
    retcode = _RETCODE.unpack_from(buf, _HEADER_LEN)[0] if retcode_len else 0
    payload = buf[_HEADER_LEN + retcode_len : total - _END_LEN]
    crc, suffix = _END.unpack_from(buf, total - _END_LEN)
    crc_ok = (binascii.crc32(buf[: total - _END_LEN]) & 0xFFFFFFFF) == crc
    if suffix != SUFFIX:
        raise ProtocolError(f"Geçersiz çerçeve sonu: 0x{suffix:08x}")
    return Frame(seq, cmd, retcode, payload, crc_ok, total)


# ----------------------------------------------------------------------------
# Mesaj (JSON) seviyesi
# ----------------------------------------------------------------------------


def encode_message(key: bytes, cmd: int, obj: Any, seq: int = 0) -> bytes:
    """JSON nesnesini 3.3 kurallarına göre şifreleyip çerçevele."""
    payload = json.dumps(obj, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    payload = aes_encrypt(key, payload)
    if cmd not in NO_VERSION_HEADER_CMDS:
        payload = VERSION_33_HEADER + payload
    return encode_frame(cmd, payload, seq)


def decode_payload(key: bytes, payload: bytes) -> Any:
    """Gelen payload'ı çözümle; JSON değilse düz metin döner."""
    if payload.startswith(b"3.3"):
        payload = aes_decrypt(key, payload[len(VERSION_33_HEADER) :])
    elif payload.startswith(b"{"):
        pass  # düz metin JSON
    elif len(payload) % 16 == 0 and payload:
        try:
            payload = aes_decrypt(key, payload)
        except ProtocolError:
            pass  # düz metin hata iletisi olabilir
    text = payload.decode("utf-8", errors="replace").strip("\x00").strip()
    if not text:
        return None
    try:
        return json.loads(text)
    except ValueError:
        return text


def decode_message(key: bytes, frame: Frame) -> Any:
    return decode_payload(key, frame.payload)


def build_control(device_id: str, dps: dict, t: int | None = None) -> dict:
    """CONTROL komutunun JSON gövdesi."""
    import time

    return {
        "devId": device_id,
        "uid": device_id,
        "t": str(int(t if t is not None else time.time())),
        "dps": dps,
    }


def build_dp_query(device_id: str, t: int | None = None) -> dict:
    """DP_QUERY komutunun JSON gövdesi."""
    import time

    return {
        "gwId": device_id,
        "devId": device_id,
        "uid": device_id,
        "t": str(int(t if t is not None else time.time())),
    }


def build_heartbeat(device_id: str) -> dict:
    return {"gwId": device_id, "devId": device_id}
