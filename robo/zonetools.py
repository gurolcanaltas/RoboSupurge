"""Yasak alan (0x38/0x39) ve bölge temizliği (0x3a) iş akışları: ``tools/send_zones.py`` ile sunucu aynı kodu kullanır.

Tüm işlevler EŞZAMANLIDIR (``cloud`` istemcisi bloklar); sunucu ``asyncio.to_thread`` ile çağırır.
``sleep`` ve bekleme süreleri enjekte edilebilir (testlerde 0).
"""

from __future__ import annotations

import base64
import math
import time
from typing import Any, Callable

from . import zones as z

MAX_AREAS = 6          # sürüm-0 çerçevesi 255 baytla sınırlı
MIN_FORBIDDEN_MM = 200  # yasak alanın her kenarı en az 0,20 m
SUCTION_LEVELS = ("gentle", "normal", "strong")
IDLE_STATUSES = ("charge_done", "standby", "charging", "sleep")
NAME_INPUT_MAX = 64     # istemciden gelen ad üst sınırı (robota 19 bayta kırpılarak gider)


class ZoneToolError(RuntimeError):
    """Kullanıcıya gösterilebilir iş akışı hatası."""


class Timing:
    """Bekleme süreleri (sn). Varsayılanlar tools/send_zones.py'nin değerleridir."""

    def __init__(self, poll_interval: float = 1.5, forbidden_settle: float = 2.0, zone_settle: float = 5.0,
                 sleep: Callable[[float], None] = time.sleep) -> None:
        self.poll_interval, self.forbidden_settle, self.zone_settle, self.sleep = poll_interval, forbidden_settle, zone_settle, sleep


def status_of(cloud: Any, dev: str) -> dict:
    return {s["code"]: s.get("value") for s in cloud.get_status(dev)}


def send_trans(cloud: Any, dev: str, raw: bytes, expect: int | None = None, timing: Timing | None = None) -> bytes | None:
    """``command_trans`` gönder; ``expect`` verilirse o komutun yanıtı gelene dek en çok 10 kez yokla."""
    t = timing or Timing()
    cloud.send_commands(dev, [{"code": "command_trans", "value": z.b64(raw)}])
    if expect is None:
        return None
    for _ in range(10):
        t.sleep(t.poll_interval)
        val = base64.b64decode(status_of(cloud, dev).get("command_trans") or "")
        if len(val) > 3 and val[3] == expect:
            return val
    return None


def read_areas(cloud: Any, dev: str, timing: Timing | None = None) -> dict:
    r = send_trans(cloud, dev, z.request(z.CMD_AREA_REPORT), z.CMD_AREA_REPORT, timing)
    if r is None:
        raise ZoneToolError("Robot yasak alan listesini bildirmedi")
    return z.decode_areas(z.parse_frame(r)[1])


def live_rect(r: dict) -> list[tuple[float, float]]:
    return z.rect(r["x1"] / 1000, r["y1"] / 1000, r["x2"] / 1000, r["y2"] / 1000)


def query(cloud: Any, dev: str, timing: Timing | None = None) -> dict:
    return {"ok": True, "action": "query", **read_areas(cloud, dev, timing)}


def send_forbidden(cloud: Any, dev: str, rects: list[dict], timing: Timing | None = None) -> dict:
    """``rects``: [{x1,y1,x2,y2 (mm), name}]. Robottaki listenin YERİNE geçer; geri okuyup doğrular."""
    t = timing or Timing()
    areas = [live_rect(r) for r in rects]
    if len(areas) > MAX_AREAS:
        raise ZoneToolError(f"En fazla {MAX_AREAS} yasak alan gönderilebilir ({len(areas)} var)")
    send_trans(cloud, dev, z.encode_forbidden(areas, names=[r.get("name", "") for r in rects]), None, t)
    t.sleep(t.forbidden_settle)
    back = read_areas(cloud, dev, t)
    return {"ok": len(back["areas"]) == len(areas), "action": "forbidden", "sent": len(areas), **back}


def clean(cloud: Any, dev: str, rects: list[dict], suction: str, passes: int, timing: Timing | None = None) -> dict:
    """tools/send_zones.py ``clean``: emiş, 0x3a, durum, gerekirse ``mode=zone``. (Sunucunun ``/api/clean/zones`` yolu
    bunun yerine daha sıkı denetimli ``VacuumService.clean_zones``'u kullanır.)"""
    t = timing or Timing()
    zones = [live_rect(r) for r in rects]
    if not zones:
        raise ZoneToolError("Seçili blok yok")
    if len(zones) > MAX_AREAS:
        raise ZoneToolError(f"Seçim {len(zones)} dikdörtgene bölünüyor; en fazla {MAX_AREAS}. Daha büyük blok seçin ya da seçimi birleştirin.")
    suction = suction if suction in SUCTION_LEVELS else "normal"
    cloud.send_commands(dev, [{"code": "suction", "value": suction}])
    send_trans(cloud, dev, z.encode_zone_clean(zones, int(passes)), None, t)
    t.sleep(t.zone_settle)
    st = status_of(cloud, dev)
    started_with = "0x3a"
    if st.get("status") in IDLE_STATUSES:
        # bazı yazılımlar bölgeyi kaydedip başlatmak için mod=zone bekler
        cloud.send_commands(dev, [{"code": "mode", "value": "zone"}])
        started_with = "0x3a + mode=zone"
        t.sleep(t.zone_settle)
        st = status_of(cloud, dev)
    return {"ok": True, "action": "clean", "zones": len(zones), "suction": suction,
            "started_with": started_with, "status": st.get("status"), "mode": st.get("mode")}


def validate_forbidden(items: Any, ext_mm: tuple[float, float, float, float]) -> list[dict]:
    """Sunucu tarafı yasak alan denetimi. ``ext_mm`` = (x1, y1, x2, y2) canlı harita kapsamı.

    En çok 6; her kenar en az 0,20 m (kapsama kırpıldıktan sonra); koordinatlar sonlu; ad metin.
    Dönüş: temizlenmiş [{x1,y1,x2,y2 (mm, tamsayı), name}].
    """
    if not isinstance(items, list):
        raise ZoneToolError("Yasak alan listesi gerekli")
    if len(items) > MAX_AREAS:
        raise ZoneToolError(f"En fazla {MAX_AREAS} yasak alan gönderilebilir ({len(items)} var)")
    out = []
    for i, r in enumerate(items, 1):
        try:
            vals = [float(r[k]) for k in ("x1", "y1", "x2", "y2")]
        except (KeyError, TypeError, ValueError) as exc:
            raise ZoneToolError(f"Yasak alan {i}: x1, y1, x2, y2 (mm) sayı olmalı") from exc
        if not all(math.isfinite(v) for v in vals):
            raise ZoneToolError(f"Yasak alan {i}: koordinatlar sonlu olmalı")
        name = r.get("name", "")
        if name is None:
            name = ""
        if not isinstance(name, str) or len(name) > NAME_INPUT_MAX:
            raise ZoneToolError(f"Yasak alan {i}: ad metin olmalı (en çok {NAME_INPUT_MAX} karakter)")
        x1, x2 = max(ext_mm[0], min(vals[0], vals[2])), min(ext_mm[2], max(vals[0], vals[2]))
        y1, y2 = max(ext_mm[1], min(vals[1], vals[3])), min(ext_mm[3], max(vals[1], vals[3]))
        if x2 - x1 < MIN_FORBIDDEN_MM - 1e-6 or y2 - y1 < MIN_FORBIDDEN_MM - 1e-6:
            raise ZoneToolError(f"Yasak alan {i} çok küçük ya da harita dışında (her kenar en az 0,20 m)")
        out.append({"x1": round(x1), "y1": round(y1), "x2": round(x2), "y2": round(y2), "name": name.strip()})
    return out
