"""Robot süpürgenin durumunu DP'lerden okunabilir bir modele çevirme ve
kullanıcı düzeyindeki eylemleri (başlat, dock'a gönder...) DP komutlarına çevirme.

Tuya'nın "sd" (robot süpürge) kategorisindeki kod adları üreticiden üreticiye
değişir; bu yüzden her alan için birden fazla aday kod tanımlıdır ve cihazın gerçek
şemasında hangisi varsa o kullanılır.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from .schema import DpSchema, SchemaError

# Alan -> olası DP kodları (öncelik sırasıyla)
FIELD_CODES: dict[str, tuple[str, ...]] = {
    "power": ("switch", "power", "power_go"),
    "paused": ("pause",),
    "status": ("status", "work_status", "work_mode"),
    "mode": ("mode", "clean_mode", "sweep_mode"),
    "suction": ("suction", "fan_speed", "speed"),
    "water_level": ("cistern", "water_level", "mop_level"),
    "direction": ("direction_control", "direction"),
    "battery": ("battery", "electricity_left", "battery_level"),
    "fault": ("fault", "error_code", "fault_code"),
    "clean_time": ("clean_time", "cleaning_time"),
    "clean_area": ("clean_area", "cleaning_area"),
    "total_clean_time": ("total_clean_time", "total_time"),
    "total_clean_area": ("total_clean_area", "total_area"),
    "total_clean_count": ("total_clean_count", "clean_count"),
    "return_to_dock": ("switch_charge", "return_home", "charge_go", "recharge"),
    "charging": ("charge_status", "is_charge", "charging"),
    "locate": ("seek", "find_me", "location"),
    "volume": ("volume", "volume_set", "voice_volume"),
    "mute": ("mute",),
    "map_id": ("mapid", "map_id", "map"),
}


def _first(dps: dict[str, Any], codes: tuple[str, ...]) -> Any:
    for code in codes:
        if code in dps:
            return dps[code]
    return None


@dataclass
class VacuumStatus:
    """DP'lerden türetilen, okunabilir durum."""

    power: bool | None
    paused: bool | None
    status: str | None
    mode: str | None
    suction: str | None
    water_level: str | None
    direction: str | None
    battery: int | None
    fault: int | None
    clean_time_min: int | None
    clean_area_m2: float | None
    return_to_dock: bool | None
    charging: bool | None
    locate: bool | None
    volume: int | None
    mute: bool | None
    activity: str
    raw: dict[str, Any]

    @classmethod
    def from_dps(cls, dps: dict[str, Any], schema: DpSchema | None = None) -> "VacuumStatus":
        battery = _first(dps, FIELD_CODES["battery"])
        clean_time = _first(dps, FIELD_CODES["clean_time"])
        clean_area = _first(dps, FIELD_CODES["clean_area"])
        status = cls._text(_first(dps, FIELD_CODES["status"]))
        status_label = cls._label(schema, FIELD_CODES["status"], dps, status)
        paused = cls._bool(_first(dps, FIELD_CODES["paused"]))
        power = cls._bool(_first(dps, FIELD_CODES["power"]))
        fault = cls._int(_first(dps, FIELD_CODES["fault"]))
        st = cls(
            power=power,
            paused=paused,
            status=status_label,
            mode=cls._label(schema, FIELD_CODES["mode"], dps, cls._text(_first(dps, FIELD_CODES["mode"]))),
            suction=cls._label(
                schema, FIELD_CODES["suction"], dps, cls._text(_first(dps, FIELD_CODES["suction"]))
            ),
            water_level=cls._label(
                schema, FIELD_CODES["water_level"], dps, cls._text(_first(dps, FIELD_CODES["water_level"]))
            ),
            direction=cls._text(_first(dps, FIELD_CODES["direction"])),
            battery=cls._int(battery),
            fault=fault,
            clean_time_min=cls._int(clean_time),
            clean_area_m2=(cls._int(clean_area) / 10.0) if cls._int(clean_area) is not None else None,
            return_to_dock=cls._bool(_first(dps, FIELD_CODES["return_to_dock"])),
            charging=cls._bool(_first(dps, FIELD_CODES["charging"])),
            locate=cls._bool(_first(dps, FIELD_CODES["locate"])),
            volume=cls._int(_first(dps, FIELD_CODES["volume"])),
            mute=cls._bool(_first(dps, FIELD_CODES["mute"])),
            activity="",
            raw=dps,
        )
        st.activity = st._activity()
        return st

    # ------------------------------------------------------------------

    @staticmethod
    def _bool(v: Any) -> bool | None:
        return v if isinstance(v, bool) else None

    @staticmethod
    def _int(v: Any) -> int | None:
        try:
            return int(v) if v is not None and not isinstance(v, bool) else None
        except (TypeError, ValueError):
            return None

    @staticmethod
    def _text(v: Any) -> str | None:
        return v if isinstance(v, str) else None

    @staticmethod
    def _label(schema: DpSchema | None, codes: tuple[str, ...], dps: dict[str, Any], value: str | None) -> str | None:
        """Enum değeri; şemada varsa ``code:label`` biçiminde zenginleştir."""
        if value is None or schema is None:
            return value
        for code in codes:
            if code in dps:
                fn = schema.known(code)
                labels = fn.values.get("label") if fn and isinstance(fn.values, dict) else None
                if isinstance(labels, list):
                    for entry in labels:
                        if isinstance(entry, dict) and entry.get("value") == value:
                            return str(entry.get("label") or value)
        return value

    def _activity(self) -> str:
        """UI için tek bir durum sözcüğü türet."""
        if self.fault:
            return "error"
        text = (self.status or "").lower()
        if self.paused:
            return "paused"
        if any(k in text for k in ("pause",)):
            return "paused"
        # Bazı robotlar şarja oturduktan sonra da switch_charge'ı açık bırakır: robotun kendi
        # bildirdiği şarj/istasyon durumu dönüş anahtarından önce gelir.
        docked_text = text.startswith("charg") or any(k in text for k in ("charge_done", "collect_dust", "full"))
        if not docked_text and (self.return_to_dock or any(k in text for k in ("return", "recharge", "going_charge", "goto_charge", "dock"))):
            return "returning"
        if "collect_dust" in text:
            return "docked"
        if self.charging or "charg" in text:
            if any(k in text for k in ("done", "full", "complete")):
                return "docked"
            return "charging"
        # RS 9231 tüm ev temizliğinde "smart", noktaya giderken "goto_pos" bildirir
        if any(k in text for k in ("clean", "sweep", "work", "dry", "mop", "smart", "goto_pos", "spot", "edge", "wall")):
            return "cleaning"
        if any(k in text for k in ("error", "fault")):
            return "error"
        return "idle"

    def to_dict(self) -> dict[str, Any]:
        return {k: v for k, v in self.__dict__.items() if k != "raw"}


ACTIVITY_LABELS = {
    "idle": "Boşta",
    "cleaning": "Temizliyor",
    "paused": "Duraklatıldı",
    "returning": "İstasyona dönüyor",
    "charging": "Şarj oluyor",
    "docked": "İstasyonda",
    "error": "Hata",
}

# Eylem -> (aday DP kodları, gönderilecek değer üretici)
_ACTIONS: dict[str, tuple[tuple[str, ...], Any]] = {
    "start": (FIELD_CODES["power"], True),
    "pause": (("pause",), True),
    "resume": (("pause",), False),
    "stop": (("pause",), True),
    "dock": (FIELD_CODES["return_to_dock"], True),
    "locate": (FIELD_CODES["locate"], True),
}

# Eylem -> (aday DP kodları); değer kullanıcıdan gelir
_SETTING_ACTIONS: dict[str, tuple[str, ...]] = {
    "mode": FIELD_CODES["mode"],
    "suction": FIELD_CODES["suction"],
    "water": FIELD_CODES["water_level"],
    "direction": FIELD_CODES["direction"],
    "volume": FIELD_CODES["volume"],
}


class CommandError(ValueError):
    """Eylem bu cihazda gerçekleştirilemez."""


def resolve_action(
    action: str, value: Any = None, schema: DpSchema | None = None, dps: dict[str, Any] | None = None
) -> dict[str, Any]:
    """Kullanıcı eylemini ``{dp_kodu: değer}`` sözlüğüne çevir.

    Şema bilinmiyorsa (``functions`` boşsa) cihazın son bildirdiği DP'lerden
    (``dps``) yararlanılır.
    """
    action = action.strip().lower()
    dps = dps or {}
    schema = schema or DpSchema()
    if not schema.functions:
        # Şema yok: adaylar arasında cihazın bildirdiği ilk kodu kullan
        def pick(codes: tuple[str, ...]) -> str | None:
            return next((c for c in codes if c in dps), None)

        def has(code: str) -> bool:
            return code in dps

        validate = lambda code, v: v  # noqa: E731
    else:
        pick = schema.first_writable
        has = lambda code: schema.function(code) is not None  # noqa: E731
        validate = schema.validate

    if action == "start":
        if has("pause") and dps.get("pause") is True:
            return {"pause": validate("pause", False)}
        code = pick(FIELD_CODES["power"])
        if code is None:
            raise CommandError("Cihazda başlatma için uygun DP bulunamadı (switch/pause)")
        return {code: validate(code, True)}

    if action == "pause":
        if has("pause"):
            return {"pause": validate("pause", True)}
        code = pick(FIELD_CODES["power"])
        if code is None:
            raise CommandError("Cihazda duraklatma için uygun DP bulunamadı")
        return {code: validate(code, False)}

    if action in ("resume", "stop"):
        codes, val = _ACTIONS[action]
        code = pick(codes)
        if code is None:
            raise CommandError(f"Cihazda '{action}' için uygun DP bulunamadı")
        return {code: validate(code, val)}

    if action in _ACTIONS:
        codes, val = _ACTIONS[action]
        code = pick(codes)
        if code is None:
            raise CommandError(f"Cihazda '{action}' için uygun DP bulunamadı")
        return {code: validate(code, val)}

    if action == "direction":
        code = pick(FIELD_CODES["direction"])
        if code is None:
            raise CommandError("Cihazda manuel yön kontrolü yok")
        text = str(value or "").strip().lower()
        if text in ("forward", "foward"):
            # Tuya'nın standart süpürge şemasında "ileri" yazım hatasıyla "foward"
            # olarak tanımlıdır ve çoğu cihaz bunu değer listesinde göstermez.
            fn = schema.known(code)
            return {code: "forward" if fn is not None and "forward" in fn.range else "foward"}
        return {code: validate(code, text)}

    if action in _SETTING_ACTIONS:
        if value is None:
            raise CommandError(f"'{action}' için bir değer gerekli")
        codes = _SETTING_ACTIONS[action]
        code = pick(codes)
        if code is None:
            raise CommandError(f"Cihazda '{action}' için uygun DP bulunamadı")
        return {code: validate(code, value)}

    if action == "set":
        if not isinstance(value, dict) or not value:
            raise CommandError("'set' için {kod: değer} sözlüğü gerekli")
        return {k: validate(k, v) for k, v in value.items()}

    raise CommandError(f"Bilinmeyen eylem: {action}")


__all__ = [
    "ACTIVITY_LABELS",
    "CommandError",
    "FIELD_CODES",
    "VacuumStatus",
    "SchemaError",
    "resolve_action",
]
