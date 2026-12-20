"""Harita düzenleyici (RoboBar "Harita" penceresi) için sunucu işlevleri.

Eski ``viewer3d/serve.js`` (node, port 8790) işlerinin FastAPI karşılığı; her şey 8787'de aynı kökenden sunulur:

* ``GET /api/mapedit/floors.js``      katlar (viewer3d/floors.js)
* ``GET /api/mapedit/live-floor``     yalnız "Güncel" kat (ısı verisiz; popover blok seçimi için)
* ``GET|POST /api/mapedit/zones``     viewer3d/zones.json (512 KB üst sınır, şekil doğrulaması)
* ``GET|POST /api/mapedit/live``      yeni harita takibi (fetch_live_map.py -> build_floors.js -> build_room.js)
* ``POST /api/mapedit/robot/query``   robottaki yasak alanları oku (0x39)
* ``POST /api/mapedit/robot/forbidden`` yasak alanları gönder (0x38)

Bölge temizliği için mevcut ``POST /api/clean/zones`` kullanılır (daha sıkı doğrulama).
"""

from __future__ import annotations

import asyncio
import json
import logging
import math
import os
import shutil
import sys
import tempfile
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Awaitable, Callable

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse

from .. import config

log = logging.getLogger("robo.mapedit")
ROOT = Path(__file__).resolve().parents[2]
ZONES_MAX_BYTES = 512 * 1024
FETCH_TIMEOUT, FLOORS_TIMEOUT, ROOM_TIMEOUT = 180, 120, 60

Runner = Callable[[list[str], float], Awaitable[tuple[int, str, str]]]


class MapCheckError(RuntimeError):
    pass


async def _kill(proc: asyncio.subprocess.Process) -> None:
    try:
        proc.kill()
    except ProcessLookupError:
        return
    try:
        await asyncio.shield(proc.wait())
    except BaseException:  # noqa: BLE001
        pass


async def subprocess_runner(cmd: list[str], timeout: float) -> tuple[int, str, str]:
    """Alt süreci çalıştır (zaman aşımında öldür). ``(dönüş kodu, stdout, stderr)``."""
    env = dict(os.environ)
    env["PATH"] = os.pathsep.join([env.get("PATH", ""), "/opt/homebrew/bin", "/usr/local/bin", str(Path.home() / ".local" / "bin")])
    proc = await asyncio.create_subprocess_exec(
        *cmd, cwd=str(ROOT), env=env, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    try:
        out, err = await asyncio.wait_for(proc.communicate(), timeout)
    except asyncio.TimeoutError as exc:
        await _kill(proc)
        raise MapCheckError(f"Zaman aşımı ({int(timeout)} sn): {Path(cmd[1]).name}") from exc
    except BaseException:  # CancelledError (sunucu durması dahil): çocuk süreç yetim kalmasın
        await _kill(proc)
        raise
    return proc.returncode or 0, out.decode("utf-8", "replace"), err.decode("utf-8", "replace")


def find_node() -> str | None:
    cand = [os.environ.get("NODE"), shutil.which("node"), "/opt/homebrew/bin/node", "/usr/local/bin/node",
            str(Path.home() / ".local" / "bin" / "node")]
    for c in cand:
        if c and os.path.isfile(c) and os.access(c, os.X_OK):
            return c
    return None


def _last_line(text: str) -> str:
    lines = [l for l in text.strip().splitlines() if l.strip()]
    return lines[-1].strip() if lines else ""


def _no_const(name: str) -> Any:
    raise ValueError(f"{name} geçersiz (NaN/Infinity kabul edilmez)")


def strict_loads(raw: bytes | str) -> Any:
    """NaN/Infinity'yi reddeden JSON ayrıştırma."""
    if isinstance(raw, bytes):
        raw = raw.decode("utf-8")
    return json.loads(raw, parse_constant=_no_const)


class MapDataError(RuntimeError):
    """floors.js okunamadı / bozuk."""


def _num(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def validate_zones_doc(doc: Any) -> None:
    """``zones.json`` şekli: {floors:[{mapId, forbidden:[{x1,y1,x2,y2,name}], zoneClean:{suction,passes,zones[]}, obstacles[]}]}."""
    def bad(msg: str) -> None:
        raise ValueError(msg)
    if not isinstance(doc, dict) or not isinstance(doc.get("floors"), list):
        bad("`floors` listesi gerekli")
    if not 0 < len(doc["floors"]) <= 8:
        bad("1-8 kat gerekli")
    for fi, f in enumerate(doc["floors"], 1):
        if not isinstance(f, dict):
            bad(f"kat {fi}: nesne olmalı")
        if not isinstance(f.get("mapId"), (str, int)) or isinstance(f.get("mapId"), bool):
            bad(f"kat {fi}: mapId gerekli")
        fb = f.get("forbidden", [])
        if not isinstance(fb, list) or len(fb) > 50:
            bad(f"kat {fi}: forbidden en çok 50 öğeli liste olmalı")
        for r in fb:
            if not isinstance(r, dict) or not all(_num(r.get(k)) for k in ("x1", "y1", "x2", "y2")):
                bad(f"kat {fi}: yasak alan x1,y1,x2,y2 sayı olmalı")
            if not isinstance(r.get("name", ""), str):
                bad(f"kat {fi}: yasak alan adı metin olmalı")
        zc = f.get("zoneClean", {})
        if not isinstance(zc, dict):
            bad(f"kat {fi}: zoneClean nesne olmalı")
        zs = zc.get("zones", [])
        if not isinstance(zs, list) or len(zs) > 200:
            bad(f"kat {fi}: zoneClean.zones liste olmalı")
        for r in zs:
            if not isinstance(r, dict) or not all(_num(r.get(k)) for k in ("x1", "y1", "x2", "y2")):
                bad(f"kat {fi}: bölge x1,y1,x2,y2 sayı olmalı")
        if "passes" in zc and zc["passes"] not in (1, 2, 3):
            bad(f"kat {fi}: passes 1-3 olmalı")
        if "suction" in zc and zc["suction"] not in ("gentle", "normal", "strong"):
            bad(f"kat {fi}: suction geçersiz")
        ob = f.get("obstacles", [])
        if not isinstance(ob, list) or len(ob) > 1000 or not all(isinstance(o, dict) for o in ob):
            bad(f"kat {fi}: obstacles nesne listesi olmalı")


class MapEditor:
    def __init__(self, *, viewer_dir: Path | None = None, maps_dir: Path | None = None, root: Path = ROOT,
                 runner: Runner | None = None, check_min: float | None = None, python: str | None = None,
                 node: str | None = None, on_built: Callable[[], None] | None = None, auto: bool = True) -> None:
        self.root = root
        self.viewer_dir = viewer_dir or root / "viewer3d"
        self._maps_dir = maps_dir
        self.runner = runner or subprocess_runner
        self.python = python or sys.executable
        self._node = node
        self.on_built = on_built
        env_min = os.environ.get("MAP_CHECK_MIN")
        self.check_min = check_min if check_min is not None else float(env_min) if env_min else 10.0
        self.auto = auto and self.check_min > 0
        self.checking = False
        self.error: str | None = None
        self.checked_at: str | None = None
        self.built: str | None = None
        self.record: Any = (self._read_json(self.maps_dir / "live-meta.json") or {}).get("mapRecord")
        self._floor_cache: tuple[float, dict] | None = None
        self._write_lock = threading.Lock()
        self.last_seen = 0.0   # son Harita istemcisi yoklaması (time.monotonic)
        self._task: asyncio.Task | None = None
        self._loop_task: asyncio.Task | None = None

    # -- yollar ---------------------------------------------------------------
    @property
    def maps_dir(self) -> Path:
        return self._maps_dir or config.MAPS_DIR

    @property
    def floors_path(self) -> Path:
        return self.viewer_dir / "floors.js"

    @property
    def zones_path(self) -> Path:
        return self.viewer_dir / "zones.json"

    @staticmethod
    def _read_json(p: Path) -> Any:
        try:
            return json.loads(p.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None

    # -- zones.json -----------------------------------------------------------
    def read_zones(self) -> dict:
        doc = self._read_json(self.zones_path)
        return doc if isinstance(doc, dict) else {"floors": []}

    def write_zones(self, raw: bytes) -> None:
        try:
            doc = strict_loads(raw)
        except (UnicodeDecodeError, ValueError) as exc:
            raise ValueError(f"geçersiz JSON ({exc})") from exc
        validate_zones_doc(doc)
        self.zones_path.parent.mkdir(parents=True, exist_ok=True)
        with self._write_lock:  # eşzamanlı kayıtlar sırayla; her biri kendi geçici dosyasını kullanır
            fd, tmp = tempfile.mkstemp(dir=self.zones_path.parent, prefix=".zones-", suffix=".tmp")
            try:
                with os.fdopen(fd, "wb") as fh:
                    fh.write(raw)
                os.replace(tmp, self.zones_path)
            except BaseException:
                try:
                    os.unlink(tmp)
                except OSError:
                    pass
                raise

    # -- katlar ---------------------------------------------------------------
    def version(self) -> float:
        try:
            return self.floors_path.stat().st_mtime * 1000
        except OSError:
            return 0

    def live_floor(self) -> dict | None:
        try:
            mt = self.floors_path.stat().st_mtime
        except OSError:
            return None
        if self._floor_cache and self._floor_cache[0] == mt:
            return self._floor_cache[1]
        try:
            txt = self.floors_path.read_text(encoding="utf-8")
            floors = json.loads(txt[txt.index("["): txt.rindex("]") + 1])
            live = next((f for f in floors if isinstance(f, dict) and f.get("id") == "live"), None)
        except (OSError, ValueError) as exc:
            raise MapDataError("floors.js okunamadı ya da bozuk; haritayı yeniden kurun (Harita > Şimdi kontrol et)") from exc
        if live is None:
            return None
        live.pop("heat", None)
        self._floor_cache = (mt, live)
        return live

    def reset(self) -> None:
        """Cihaz değişti: eski haritaya ait durum bilgisini unut."""
        self.record = self.built = self.error = None
        self._floor_cache = None

    # -- yeni harita takibi ---------------------------------------------------
    def status(self) -> dict:
        return {"version": self.version(), "record": self.record, "checkedAt": self.checked_at, "checking": self.checking,
                "error": self.error, "built": self.built, "everyMin": self.check_min}

    def node_path(self) -> str:
        n = self._node or find_node()
        if not n:
            raise MapCheckError("Node.js bulunamadı (3B model yeniden kurulamadı)")
        return n

    def start_check(self, force: bool = False) -> bool:
        """Kontrolü arka planda başlat. Zaten sürüyorsa False (tek uçuş)."""
        if self.checking:
            return False
        self.checking, self.error = True, None
        self._task = asyncio.get_running_loop().create_task(self._do_check(force))
        return True

    async def check(self, force: bool = False) -> bool:
        if self.checking:
            return False
        self.checking, self.error = True, None
        await self._do_check(force)
        return True

    async def _do_check(self, force: bool) -> None:
        try:
            rc, out, err = await self.runner([self.python, str(self.root / "tools" / "fetch_live_map.py")], FETCH_TIMEOUT)
            if rc != 0:
                raise MapCheckError(_last_line(err or out) or "harita alınamadı")
            meta = self._read_json(self.maps_dir / "live-meta.json") or {}
            key = f"{meta.get('mapRecord')}/{meta.get('pathRecord')}"
            stamp = self.maps_dir / "live-built.txt"
            prev = stamp.read_text(encoding="utf-8").strip() if stamp.exists() else ""
            if force or key != prev:
                node = self.node_path()
                rc, out, err = await self.runner([node, str(self.viewer_dir / "build_floors.js")], FLOORS_TIMEOUT)
                if rc != 0:
                    raise MapCheckError("3B yeniden kurulamadı: " + (_last_line(err or out) or f"kod {rc}"))
                rc, out, err = await self.runner([node, str(self.root / "tools" / "build_room.js")], ROOM_TIMEOUT)
                if rc != 0:
                    raise MapCheckError("Oda haritası kurulamadı: " + (_last_line(err or out) or f"kod {rc}"))
                stamp.parent.mkdir(parents=True, exist_ok=True)
                stamp.write_text(key, encoding="utf-8")
                self.built = datetime.now(timezone.utc).isoformat()
                self._floor_cache = None
                if self.on_built:
                    self.on_built()
                log.info("yeni harita kuruldu: %s", key)
            self.record = meta.get("mapRecord")
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001
            self.error = str(exc)
            log.warning("harita kontrolü: %s", exc)
        finally:
            self.checking = False
            self.checked_at = datetime.now(timezone.utc).isoformat()

    HEARTBEAT_S = 120.0

    def touch(self) -> None:
        """Harita istemcisi canlı (GET/POST /live). Periyodik kontrol yalnız bu sinyal varken çalışır."""
        self.last_seen = time.monotonic()

    def client_active(self) -> bool:
        return self.last_seen > 0 and time.monotonic() - self.last_seen < self.HEARTBEAT_S

    async def loop(self, tick: float = 15.0) -> None:
        last = 0.0
        while True:
            await asyncio.sleep(tick)
            if not self.client_active():
                continue
            if last == 0.0 or time.monotonic() - last >= max(60.0, self.check_min * 60):
                last = time.monotonic()
                await self.check()

    def start(self) -> None:
        if self.auto and self._loop_task is None:
            self._loop_task = asyncio.get_running_loop().create_task(self.loop())

    async def stop(self) -> None:
        tasks = [t for t in (self._loop_task, self._task) if t is not None]
        for t in tasks:
            t.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)


def register(app: FastAPI, editor: MapEditor, service: Any) -> None:
    @app.get("/api/mapedit/floors.js")
    async def floors_js():
        if not editor.floors_path.is_file():
            raise HTTPException(404, "floors.js yok (node viewer3d/build_floors.js)")
        return FileResponse(editor.floors_path, media_type="text/javascript; charset=utf-8", headers={"Cache-Control": "no-store"})

    @app.get("/api/mapedit/live-floor")
    async def live_floor() -> JSONResponse:
        try:
            f = await asyncio.to_thread(editor.live_floor)
        except MapDataError as exc:
            raise HTTPException(503, str(exc)) from exc
        if f is None:
            raise HTTPException(404, "Güncel harita yok")
        try:   # sunucunun kırpma kapsamı (istemci aynı kapsamda genişletir)
            f = {**f, "extent_mm": [round(v, 1) for v in service._extent_mm()]}
        except Exception:  # noqa: BLE001
            pass
        return JSONResponse(f, headers={"Cache-Control": "no-store"})

    @app.get("/api/mapedit/zones")
    async def get_zones() -> dict:
        return editor.read_zones()

    async def read_body(request: Request) -> bytes:
        try:
            if int(request.headers.get("content-length") or 0) > ZONES_MAX_BYTES:
                raise HTTPException(413, "Gövde çok büyük (en çok 512 KB)")
        except ValueError:
            raise HTTPException(400, "Content-Length geçersiz") from None
        body = b""
        async for chunk in request.stream():
            body += chunk
            if len(body) > ZONES_MAX_BYTES:
                raise HTTPException(413, "Gövde çok büyük (en çok 512 KB)")
        return body

    @app.post("/api/mapedit/zones")
    async def post_zones(request: Request) -> dict:
        body = await read_body(request)
        try:
            await asyncio.to_thread(editor.write_zones, body)
        except ValueError as exc:
            raise HTTPException(400, f"Geçersiz zones.json: {exc}") from exc
        except OSError as exc:
            raise HTTPException(500, f"Dosyaya yazılamadı: {exc}") from exc
        return {"ok": True, "file": "viewer3d/zones.json"}

    @app.get("/api/mapedit/live")
    async def get_live(peek: int = 0) -> JSONResponse:
        if not peek:
            editor.touch()   # Harita penceresi açık (yoklama = canlılık sinyali); ?peek=1 (popover) sinyal vermez
        return JSONResponse(editor.status(), headers={"Cache-Control": "no-store"})

    @app.post("/api/mapedit/live")
    async def post_live() -> JSONResponse:
        editor.touch()
        editor.start_check()
        return JSONResponse(editor.status(), headers={"Cache-Control": "no-store"})

    @app.post("/api/mapedit/robot/query")
    async def robot_query() -> dict:
        return await service.forbidden_query()

    @app.post("/api/mapedit/robot/forbidden")
    async def robot_forbidden(request: Request) -> dict:
        raw = await read_body(request)
        try:
            body = strict_loads(raw)
        except ValueError:
            raise HTTPException(400, "Geçerli JSON gövde gerekli") from None
        if not isinstance(body, dict):
            raise HTTPException(400, "JSON nesne gerekli")
        items = body.get("forbidden")
        if isinstance(items, list) and not items and body.get("clear") is not True:
            raise HTTPException(400, "Boş liste tüm yasak alanları siler; bunun için {\"clear\": true} gönderin")
        return await service.forbidden_send(items)
