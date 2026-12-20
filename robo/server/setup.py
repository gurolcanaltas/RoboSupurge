"""Tuya hesabı kurulumu (RoboBar Ayarlar > Tuya hesabı).

* ``GET  /api/setup``  kurulum durumu. Access Secret ve localKey hiçbir zaman geri verilmez.
* ``POST /api/setup``  anahtarları Tuya bulutunda doğrular, localKey ve DP şemasını alır,
  ``config.json``'a yazar ve haritayı yeniden kurdurur.

Panelde şifre olmadığından yazma (ve ayrıntılı okuma) yalnız bu bilgisayardan yapılabilir.
"""

from __future__ import annotations

import asyncio
import ipaddress
import logging
import re
from typing import Any

import httpx
from fastapi import FastAPI, HTTPException, Request
from pydantic import BaseModel, Field

from .. import config, devicedata
from ..cloud import TuyaCloudClient, TuyaCloudError
from ..cloud.client import REGION_HOSTS
from ..lan.discovery import discover

log = logging.getLogger("robo.setup")

LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}
DEVICE_ID_RE = re.compile(r"^[A-Za-z0-9]{6,64}$")   # URL yoluna girer: yalnız harf/rakam
DISCOVER_S = 6.0


class SetupRequest(BaseModel):
    access_id: str = Field(max_length=100)
    access_secret: str = Field("", max_length=200)   # boş: kayıtlı olan korunur
    region: str = Field("eu", max_length=8)
    device_id: str = Field(max_length=100)
    ip: str = Field("", max_length=64)               # boş: ağda aranır


def _is_local(request: Request) -> bool:
    # Host başlığı da denetlenir: başka bir alan adı 127.0.0.1'e yönlendirilerek (DNS rebinding) yazılamasın
    client = request.client.host if request.client else ""
    return client in ("127.0.0.1", "::1") and (request.url.hostname or "") in LOCAL_HOSTS


def status(cfg: dict[str, Any], full: bool) -> dict[str, Any]:
    dev, cloud = cfg.get("device") or {}, cfg.get("cloud") or {}
    out: dict[str, Any] = {
        "device_id": dev.get("id") or "",
        "configured": config.is_lan_ready(cfg) or (config.is_cloud_ready(cfg) and bool(dev.get("id"))),
        "editable": full,
    }
    if full:
        out.update(
            device_name=dev.get("name") or "",
            ip=dev.get("ip") or "",
            has_local_key=bool(dev.get("local_key")),
            access_id=cloud.get("access_id") or "",
            has_secret=bool(cloud.get("access_secret")),
            region=cloud.get("region") or "eu",
            regions=list(REGION_HOSTS),
        )
    return out


def _lookup(access_id: str, secret: str, region: str, device_id: str) -> tuple[dict, list, list]:
    """(cihaz kaydı, functions, status). Senkron: ``asyncio.to_thread`` ile çağrılır."""
    cloud = TuyaCloudClient(access_id, secret, region)
    try:
        cloud.get_token()
        device = cloud.get_device(device_id)
        functions: list = []
        dp_status: list = []
        try:
            specs = cloud.get_specifications(device_id)
            functions, dp_status = specs.get("functions") or [], specs.get("status") or []
        except TuyaCloudError:
            pass
        if not functions:
            try:
                functions = cloud.get_functions(device_id)
            except TuyaCloudError:
                pass
        return device, functions, dp_status
    finally:
        cloud.close()


async def _find_ip(device_id: str) -> str:
    try:
        for found in await discover(timeout=DISCOVER_S):
            if found.get("gwId") == device_id:
                return found.get("ip") or ""
    except OSError as exc:
        log.info("Ağda cihaz aranamadı: %s", exc)
    return ""


def register(app: FastAPI, editor: Any, service: Any) -> None:
    lock = asyncio.Lock()

    @app.get("/api/setup")
    async def get_setup(request: Request) -> dict:
        return status(config.load(), _is_local(request))

    @app.post("/api/setup")
    async def post_setup(req: SetupRequest, request: Request) -> dict:
        if not _is_local(request):
            raise HTTPException(403, "Anahtarlar yalnızca sunucunun çalıştığı bilgisayardan girilebilir")
        if not request.headers.get("content-type", "").startswith("application/json"):
            raise HTTPException(415, "application/json gerekli")
        async with lock:
            cfg = config.load()
            old_cloud, old_dev = cfg.get("cloud") or {}, cfg.get("device") or {}
            access_id, device_id, ip = req.access_id.strip(), req.device_id.strip(), req.ip.strip()
            secret = req.access_secret.strip()
            if not secret and access_id == old_cloud.get("access_id"):
                secret = old_cloud.get("access_secret") or ""
            if not access_id or not secret:
                raise HTTPException(400, "Access ID ve Access Secret gerekli")
            if req.region not in REGION_HOSTS:
                raise HTTPException(400, "Bölge geçersiz")
            if not DEVICE_ID_RE.match(device_id):
                raise HTTPException(400, "Cihaz kimliği (Device ID) yalnız harf ve rakamlardan oluşmalı")
            if ip:
                try:
                    if not ipaddress.ip_address(ip).is_private:
                        raise ValueError
                except ValueError:
                    raise HTTPException(400, "IP adresi yerel ağdan olmalı (örn. 192.168.1.20)") from None

            try:
                device, functions, dp_status = await asyncio.to_thread(_lookup, access_id, secret, req.region, device_id)
            except TuyaCloudError as exc:
                raise HTTPException(400, f"Tuya kabul etmedi ({exc.code}: {exc.msg}). Anahtarları, bölgeyi ve cihazın projeye bağlı olduğunu kontrol edin.") from exc
            except httpx.HTTPError as exc:
                raise HTTPException(502, f"Tuya bulutuna ulaşılamadı ({type(exc).__name__})") from exc

            old_id = old_dev.get("id") or ""
            changed = device_id != old_id
            if changed and editor.checking:
                raise HTTPException(409, "Harita kurulumu sürüyor; bitince tekrar deneyin")

            dev = {"port": 6668, "ip": ""} if changed else dict(old_dev)
            dev.update(
                id=device_id,
                local_key=device.get("local_key") or "",
                name=device.get("name") or dev.get("name") or "Robot süpürge",
                category=device.get("category") or dev.get("category") or "",
                product_key=device.get("product_id") or dev.get("product_key") or "",
                online=device.get("online"),
            )
            dev["ip"] = ip or dev.get("ip") or await _find_ip(device_id)
            schema = {"functions": functions, "status": dp_status}
            if not functions and not changed:
                schema = cfg.get("schema") or schema
            cfg.update(
                device=dev,
                cloud={"access_id": access_id, "access_secret": secret, "region": req.region},
                schema=schema,
            )
            config.save(cfg)   # kayıt başarısız olursa eski cihazın haritasına dokunulmamış olur
            archived = None
            if changed:
                archived = devicedata.archive(old_id, root=editor.root, maps_dir=editor.maps_dir, viewer_dir=editor.viewer_dir)
            await service.apply_config()
            editor.reset()
            editor.start_check(force=True)
            return {**status(cfg, True), "changed": changed, "archived": archived is not None}
