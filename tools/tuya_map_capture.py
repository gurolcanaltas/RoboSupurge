"""HomeDirect/Tuya harita trafiğini sınırlı olarak yakalayan mitmproxy eklentisi.

Yalnızca kullanıcının kendi telefonundan yönlendirdiği trafik işlenir. API oturum
başlıkları, URL sorguları ve istek gövdeleri günlüğe yazılmaz. Depolama yapılandırma
cevabı AK/SK/token içerebildiği için yalnızca .gitignore kapsamındaki data/ altına
"private" dosya olarak kaydedilir.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlsplit, urlunsplit

STORAGE_CONFIG_ACTION = "thing.m.dev.storage.config.get"
FILE_LIST_ACTION = "thing.m.dev.common.file.list"
PRIVATE_ACTIONS = frozenset({STORAGE_CONFIG_ACTION, FILE_LIST_ACTION})
MAX_API_BYTES = 2 * 1024 * 1024
MAX_MAP_BYTES = 20 * 1024 * 1024


def _request_text(request: Any) -> str:
    """mitmproxy ve basit test nesneleriyle metni güvenli biçimde al."""
    if hasattr(request, "get_text"):
        try:
            return request.get_text(strict=False) or ""
        except (ValueError, UnicodeError):
            return ""
    return getattr(request, "text", "") or ""


def _actions_from_mapping(values: dict[str, Any]) -> str | None:
    for key in ("a", "action", "api"):
        value = values.get(key)
        if isinstance(value, list):
            value = value[0] if value else None
        if isinstance(value, str) and value in PRIVATE_ACTIONS:
            return value
    return None


def request_action(request: Any) -> str | None:
    """Yalnızca bildiğimiz salt-okunur API eylemlerinden birini döndür."""
    action = _actions_from_mapping(parse_qs(urlsplit(request.url).query))
    if action:
        return action

    text = _request_text(request)
    if not text or len(text) > MAX_API_BYTES:
        return None
    content_type = ""
    if getattr(request, "headers", None) is not None:
        content_type = request.headers.get("content-type", "").lower()

    if "json" in content_type or text.lstrip().startswith(("{", "[")):
        try:
            payload = json.loads(text)
        except (ValueError, TypeError):
            payload = None
        if isinstance(payload, dict):
            action = _actions_from_mapping(payload)
            if action:
                return action

    if "application/x-www-form-urlencoded" in content_type or "=" in text:
        action = _actions_from_mapping(parse_qs(text))
        if action:
            return action

    # Bazı mobil SDK sürümleri eylemi gövdede farklı bir zarfta taşır. Bilinmeyen
    # gövdeyi saklamak yerine yalnızca iki bilinen sabiti arıyoruz.
    for candidate in PRIVATE_ACTIONS:
        if candidate in text:
            return candidate
    return None


def public_url(request: Any) -> str:
    """İmzalı sorguyu at; yalnızca şema, sunucu ve yolu bırak."""
    parts = urlsplit(request.url)
    return urlunsplit((parts.scheme, parts.netloc, parts.path, "", ""))


def is_map_download(request: Any) -> bool:
    """Bu araştırmada kullanılan lay.bin/rou.bin ve geçmiş .bin dosyalarını seç."""
    return urlsplit(request.url).path.lower().endswith(".bin")


def _safe_name(value: str) -> str:
    name = Path(urlsplit(value).path).name or "map.bin"
    return re.sub(r"[^A-Za-z0-9._-]", "_", name)[:100]


def _response_body(response: Any) -> bytes:
    """Content-Encoding çözülmüş gövdeyi al; testlerde raw_content de kabul et."""
    body = getattr(response, "content", None)
    if body is None:
        body = getattr(response, "raw_content", None)
    return body or b""


def _atomic_write(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_bytes(data)
    os.replace(temporary, path)


def _append_jsonl(path: Path, value: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as stream:
        stream.write(json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n")


class TuyaMapCapture:
    """Seçili API cevaplarını ve harita dosyalarını ayrı, güvenli alanlara yaz."""

    def __init__(self) -> None:
        project_root = Path(__file__).resolve().parents[1]
        configured = os.environ.get("TUYA_MAP_CAPTURE_DIR")
        self.root = Path(configured) if configured else project_root / "data" / "map-capture"
        session = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        self.session = self.root / f"session-{session}"
        self._sequence = 0

    @property
    def events_path(self) -> Path:
        return self.session / "events.jsonl"

    def load(self, loader: Any) -> None:
        # mitmproxy konsoluna da gizli URL veya kimlik bilgisi yazdırma.
        from mitmproxy import ctx

        self.session.mkdir(parents=True, exist_ok=True)
        ctx.log.info(f"Tuya harita yakalama dizini: {self.session}")

    def response(self, flow: Any) -> None:
        request = flow.request
        response = flow.response
        if response is None:
            return

        action = request_action(request)
        if action in PRIVATE_ACTIONS:
            self._capture_api(flow, action)
            return
        if response.status_code == 200 and is_map_download(request):
            self._capture_map(flow)

    def _base_event(self, flow: Any) -> dict[str, Any]:
        return {
            "time": datetime.now(timezone.utc).isoformat(),
            "method": flow.request.method,
            "url": public_url(flow.request),
            "status": flow.response.status_code,
            "content_type": flow.response.headers.get("content-type", ""),
        }

    def _capture_api(self, flow: Any, action: str) -> None:
        event = self._base_event(flow)
        event["action"] = action
        body = _response_body(flow.response)
        event["response_bytes"] = len(body)
        if flow.response.status_code == 200 and body and len(body) <= MAX_API_BYTES:
            # Bu dosya gizli anahtar/oturum bilgisi içerebilir. events.jsonl'ye
            # içeriğini kopyalamıyoruz; data/ dizini .gitignore kapsamındadır.
            short_name = "storage-config" if action == STORAGE_CONFIG_ACTION else "file-list"
            relative = Path("private") / f"{short_name}.private.json"
            _atomic_write(self.session / relative, body)
            event["private_file"] = relative.as_posix()
        _append_jsonl(self.events_path, event)

    def _capture_map(self, flow: Any) -> None:
        body = _response_body(flow.response)
        event = self._base_event(flow)
        event["response_bytes"] = len(body)
        if not body or len(body) > MAX_MAP_BYTES:
            event["skipped"] = "empty-or-too-large"
            _append_jsonl(self.events_path, event)
            return

        self._sequence += 1
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S.%fZ")
        name = f"{stamp}-{self._sequence:04d}-{_safe_name(flow.request.url)}"
        relative = Path("maps") / name
        _atomic_write(self.session / relative, body)
        event.update(
            file=relative.as_posix(),
            sha256=hashlib.sha256(body).hexdigest(),
            head_hex=body[:24].hex(),
        )
        _append_jsonl(self.events_path, event)
        _atomic_write(
            self.session / "latest-map.json",
            json.dumps(event, ensure_ascii=False, indent=2).encode("utf-8"),
        )


addons = [TuyaMapCapture()]
