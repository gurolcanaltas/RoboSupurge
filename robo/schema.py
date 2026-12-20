"""DP (data point) şeması: cihazın hangi kodları, hangi tipte ve hangi değerlerle
kabul ettiğini tanımlar.

Şema, kurulum sihirbazı sırasında Tuya IoT Platform'dan çekilir (cihazın
"functions" listesi). Şema yoksa değerler olduğu gibi gönderilir.
"""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field
from typing import Any


class SchemaError(ValueError):
    """DP kodu veya değeri şemaya uymuyor."""


@dataclass
class DpFunction:
    code: str
    name: str = ""
    desc: str = ""
    type: str = ""  # Boolean, Enum, Integer, String, Raw, Bitmap
    values: Any = None  # Enum: range listesi; Integer: min/max; Bitmap: label listesi
    dp_id: int | None = None  # yerel ağ protokolündeki numara ("1", "5" ...)

    @property
    def is_enum(self) -> bool:
        return self.type.lower() in ("enum",)

    @property
    def is_bool(self) -> bool:
        return self.type.lower() in ("bool", "boolean")

    @property
    def is_integer(self) -> bool:
        return self.type.lower() in ("integer", "value", "int")

    @property
    def range(self) -> list[str]:
        """Enum için olası değerler."""
        if isinstance(self.values, dict):
            rng = self.values.get("range", [])
        elif isinstance(self.values, list):
            rng = self.values
        else:
            rng = []
        return [str(v) for v in rng]

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def _parse_values(raw: Any) -> Any:
    if isinstance(raw, str):
        try:
            return json.loads(raw)
        except ValueError:
            return raw
    return raw


def parse_function(item: dict[str, Any]) -> DpFunction:
    return DpFunction(
        code=str(item.get("code", "")),
        name=str(item.get("name", "")),
        desc=str(item.get("desc", "")),
        type=str(item.get("type", "")),
        values=_parse_values(item.get("values")),
        dp_id=int(item["dp_id"]) if str(item.get("dp_id", "")).isdigit() else None,
    )


@dataclass
class DpSchema:
    functions: list[DpFunction] = field(default_factory=list)  # yazılabilir
    status: list[DpFunction] = field(default_factory=list)  # salt okunur

    @classmethod
    def from_cloud(cls, functions: list[dict[str, Any]], status: list[dict[str, Any]] | None = None) -> "DpSchema":
        return cls(
            functions=[parse_function(f) for f in functions or []],
            status=[parse_function(s) for s in status or []],
        )

    @classmethod
    def from_config(cls, data: dict[str, Any] | None) -> "DpSchema":
        data = data or {}
        return cls(
            functions=[parse_function(f) for f in data.get("functions") or []],
            status=[parse_function(s) for s in data.get("status") or []],
        )

    def to_config(self) -> dict[str, Any]:
        return {"functions": [f.to_dict() for f in self.functions], "status": [s.to_dict() for s in self.status]}

    def function(self, code: str) -> DpFunction | None:
        return next((f for f in self.functions if f.code == code), None)

    def known(self, code: str) -> DpFunction | None:
        """Yazılabilir veya salt okunur; şemada tanımlı DP."""
        return self.function(code) or next((s for s in self.status if s.code == code), None)

    @property
    def dp_map(self) -> dict[str, str]:
        """Kod adı -> yerel ağ DP numarası (``{"power_go": "1"}``); numarası bilinenler."""
        return {f.code: str(f.dp_id) for f in [*self.status, *self.functions] if f.dp_id is not None}

    @property
    def writable_codes(self) -> list[str]:
        return [f.code for f in self.functions]

    def first_writable(self, candidates: list[str]) -> str | None:
        """``candidates`` içinden cihazın desteklediği ilk yazılabilir kod."""
        for code in candidates:
            if self.function(code):
                return code
        if not self.functions:
            # Şema yoksa: cihazda görülen DP'ler arasında ara
            for code in candidates:
                if self.known(code):
                    return code
        return None

    def validate(self, code: str, value: Any) -> Any:
        """Değeri tipe göre normalleştir; uymuyorsa ``SchemaError``."""
        fn = self.known(code)
        if fn is None:
            return value  # şema bilinmiyor: olduğu gibi geç
        if fn.is_bool:
            if isinstance(value, str):
                low = value.strip().lower()
                if low in ("true", "1", "on"):
                    value = True
                elif low in ("false", "0", "off"):
                    value = False
            if not isinstance(value, bool):
                raise SchemaError(f"{code}: mantıksal değer bekleniyor (true/false)")
            return value
        if fn.is_integer:
            try:
                num = int(value)
            except (TypeError, ValueError) as exc:
                raise SchemaError(f"{code}: sayı bekleniyor, gelen {value!r}") from exc
            if isinstance(fn.values, dict) and "min" in fn.values and "max" in fn.values:
                lo, hi = fn.values["min"], fn.values["max"]
                if not lo <= num <= hi:
                    raise SchemaError(f"{code}: {num} aralık dışında ({lo}-{hi})")
            return num
        if fn.is_enum:
            text = str(value)
            if fn.range and text not in fn.range:
                # Büyük/küçük harf duyarsız eşleşme dene
                match = next((r for r in fn.range if r.lower() == text.lower()), None)
                if match is None:
                    raise SchemaError(f"{code}: {text!r} geçersiz; olası değerler: {', '.join(fn.range)}")
                return match
            return text
        if fn.type.lower() == "bitmap":
            try:
                return int(value)
            except (TypeError, ValueError) as exc:
                raise SchemaError(f"{code}: bitmap için sayı bekleniyor") from exc
        return value
