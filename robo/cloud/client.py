"""Tuya IoT Cloud API istemcisi (HMAC-SHA256 imzalı istekler).

Bu, HomeDirect uygulamasının konuştuğu bulutla aynı arka ucu, resmi ve belgeli
API üzerinden kullanır. Amaçları:

* ``localKey`` almak (yerel ağdan kontrol için gereklidir)
* Cihazın DP şemasını (kod, tip, olası değerler) çekmek
* Harita dosyalarının geçici indirme bağlantılarını almak
"""

from __future__ import annotations

import hashlib
import hmac
import json
import time
from typing import Any
from urllib.parse import quote

import httpx

# Veri merkezi -> API ana makinesi. HomeDirect AB bulutunu (tuyaeu.com) kullanır.
REGION_HOSTS = {
    "eu": "openapi.tuyaeu.com",  # Central Europe
    "eu-w": "openapi-weaz.tuyaeu.com",  # Western Europe
    "us": "openapi.tuyaus.com",  # Western America
    "us-e": "openapi-ueaz.tuyaus.com",  # Eastern America
    "cn": "openapi.tuyacn.com",
    "in": "openapi.tuyain.com",
}

EMPTY_SHA256 = hashlib.sha256(b"").hexdigest()

# Belirteç geçersiz/süresi dolmuş olduğunda dönen hata kodları (1010-1016 grubu).
# Bu durumda belirteç yenilenir ve istek bir kez tekrarlanır.
_TOKEN_ERRORS = set(range(1010, 1017))


class TuyaCloudError(Exception):
    """Bulut API'si bir hata bildirdi."""

    def __init__(self, code: int | str | None, msg: str) -> None:
        self.code = code
        self.msg = msg
        super().__init__(f"Tuya Cloud hatası {code}: {msg}")


class TuyaCloudClient:
    """Senkron istemci (httpx). Sunucu içinde ``asyncio.to_thread`` ile çağrılır."""

    def __init__(
        self,
        access_id: str,
        access_secret: str,
        region: str = "eu",
        host: str | None = None,
        timeout: float = 15.0,
    ) -> None:
        self.access_id = access_id
        self.secret = access_secret.encode("utf-8")
        self.region = region
        self.host = host or REGION_HOSTS.get(region) or REGION_HOSTS["eu"]
        self._http = httpx.Client(timeout=timeout)
        self._token: str | None = None
        self._token_exp: float = 0.0

    def close(self) -> None:
        self._http.close()

    # ------------------------------------------------------------------
    # İmzalama
    # ------------------------------------------------------------------

    def _sign(self, token: str, t: int, method: str, body: str, path: str) -> str:
        """Tuya'nın "yeni" imza algoritması (2021-06-30 sonrası).

        str = client_id + token + t + method + "\\n" + sha256(body) + "\\n"
              + başlıklar + "\\n" + yol(sorgu dahil, sıralı, kodlanmamış)

        Dikkat: istemci kimliği, belirteç, zaman damgası ve istek yöntemi
        aralarında hiçbir ayırıcı olmadan bitişik yazılır (tinytuya ile aynı).
        """
        body_hash = hashlib.sha256(body.encode("utf-8")).hexdigest()
        string_to_sign = f"{self.access_id}{token}{t}{method}\n{body_hash}\n\n{path}"
        return hmac.new(self.secret, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest().upper()

    def _request(
        self,
        method: str,
        path: str,
        *,
        query: dict[str, Any] | None = None,
        body: Any = None,
        _retry: bool = True,
    ) -> Any:
        method = method.upper()
        body_text = json.dumps(body, separators=(",", ":"), ensure_ascii=False) if body is not None else ""
        headers: dict[str, str] = {"client_id": self.access_id, "sign_method": "HMAC-SHA256", "t": ""}
        if body_text:
            headers["Content-Type"] = "application/json"

        sign_path = path
        url_path = path
        if query:
            # İmza, alfabetik sıralı ve URL-kodlanmamış sorgu üzerinden hesaplanır
            items = sorted(query.items())
            sign_path = path + "?" + "&".join(f"{k}={v}" for k, v in items)
            url_path = path + "?" + "&".join(f"{quote(str(k), safe='')}={quote(str(v), safe='')}" for k, v in items)

        token = self._token or ""
        if not self._token:
            headers["secret"] = self.secret.decode("utf-8")
        else:
            headers["access_token"] = self._token or ""

        t = int(time.time() * 1000)
        headers["t"] = str(t)
        headers["sign"] = self._sign(token, t, method, body_text, sign_path)

        resp = self._http.request(
            method,
            f"https://{self.host}{url_path}",
            headers=headers,
            content=body_text.encode("utf-8") if body_text else None,
        )
        try:
            data = resp.json()
        except ValueError as exc:
            raise TuyaCloudError(resp.status_code, f"Geçersiz yanıt ({resp.text[:200]})") from exc
        if not data.get("success"):
            code, msg = data.get("code"), data.get("msg", "Bilinmeyen hata")
            if code in _TOKEN_ERRORS and self._token and _retry:
                self._token = None
                self.get_token()
                return self._request(method, path, query=query, body=body, _retry=False)
            raise TuyaCloudError(code, msg)
        return data.get("result")

    # ------------------------------------------------------------------
    # Belirteç
    # ------------------------------------------------------------------

    def get_token(self) -> dict[str, Any]:
        """Yeni erişim belirteci al (yaklaşık 2 saat geçerli)."""
        # Belirteç isteği belirteçsiz imzalanmalı: süresi dolmuş belirteç imzaya girerse Tuya 1004 (sign invalid) döner
        self._token = None
        result = self._request("GET", "/v1.0/token", query={"grant_type": 1})
        if not isinstance(result, dict) or not result.get("access_token"):
            raise TuyaCloudError(None, "Belirteç alınamadı")
        self._token = result["access_token"]
        self._token_exp = time.time() + int(result.get("expire_time", 7200))
        return result

    def _ensure_token(self) -> None:
        if not self._token or time.time() > self._token_exp - 60:
            self.get_token()

    # ------------------------------------------------------------------
    # Cihazlar
    # ------------------------------------------------------------------

    def get_device(self, device_id: str) -> dict[str, Any]:
        """Cihaz bilgisi; ``local_key`` ve ``uid`` dahil."""
        self._ensure_token()
        return self._request("GET", f"/v1.0/devices/{device_id}")

    def list_devices(self, uid: str) -> list[dict[str, Any]]:
        """Bir kullanıcıya (uid) bağlı cihazlar; ``local_key`` dahil."""
        self._ensure_token()
        result = self._request("GET", f"/v1.0/users/{uid}/devices")
        return result or []

    def _first_working(self, paths: list[str]) -> Any:
        """Sırayla dene; projeye açık olmayan/var olmayan uçlarda bir sonrakine geç.

        Tuya, projenin abone olduğu API hizmetine göre bazı sürümleri reddeder
        (1108 "uri path invalid", 1106 "permission deny" vb.).
        """
        self._ensure_token()
        last: TuyaCloudError | None = None
        for path in paths:
            try:
                return self._request("GET", path)
            except TuyaCloudError as exc:
                last = exc
        assert last is not None
        raise last

    def get_functions(self, device_id: str) -> list[dict[str, Any]]:
        """Cihazın kontrol edilebilir DP'leri: kod, ad, tip, olası değerler."""
        result = self._first_working(
            [f"/v1.0/iot-03/devices/{device_id}/functions", f"/v1.0/devices/{device_id}/functions"]
        )
        if isinstance(result, dict):  # {"category":..., "functions": [...]}
            result = result.get("functions")
        return result or []

    def get_specifications(self, device_id: str) -> dict[str, Any]:
        """Kontrol + salt okunur DP'lerin tamamı (``functions`` ve ``status``).

        İlk denenen sürüm her DP'nin yerel ağdaki numarasını (``dp_id``) da verir;
        yerel ağ kontrolü bu eşlemeye dayanır.
        """
        return self._first_working(
            [
                f"/v1.1/devices/{device_id}/specifications",
                f"/v1.2/iot-03/devices/{device_id}/specification",
                f"/v1.0/iot-03/devices/{device_id}/specification",
                f"/v1.0/devices/{device_id}/specifications",
            ]
        ) or {}

    def get_status(self, device_id: str) -> list[dict[str, Any]]:
        """Bulut üzerinden güncel DP değerleri."""
        self._ensure_token()
        return self._request("GET", f"/v1.0/iot-03/devices/{device_id}/status") or []

    def send_commands(self, device_id: str, commands: list[dict[str, Any]]) -> bool:
        self._ensure_token()
        result = self._request(
            "POST", f"/v1.0/iot-03/devices/{device_id}/commands", body={"commands": commands}
        )
        return bool(result)

    def get_logs(self, device_id: str, start: int, end: int, size: int = 50) -> list[dict[str, Any]]:
        """Cihaz komut günlükleri (epoch ms aralığı)."""
        self._ensure_token()
        query = {"start_time": start, "end_time": end, "size": size, "type": "1,2,3"}
        return self._request("GET", f"/v1.0/devices/{device_id}/logs", query=query) or []

    # ------------------------------------------------------------------
    # Robot süpürge harita API'leri
    # ------------------------------------------------------------------

    def realtime_map(self, device_id: str) -> list[dict[str, Any]]:
        """Anlık harita dosyalarının geçici bağlantıları (1 saat geçerli).

        Her kayıt ``map_type`` (0 yerleşim, 1 rota, 2 artımlı rota, 3 planlama)
        ve ``map_url`` içerir.
        """
        self._ensure_token()
        return self._request("GET", f"/v1.0/users/sweepers/file/{device_id}/realtime-map") or []

    def map_file_list(
        self, device_id: str, file_type: str = "pic", page_no: int = 1, page_size: int = 50
    ) -> dict[str, Any]:
        """Geçmiş temizlik kayıtları (harita dosyaları dahil).

        ``file_type``: ``pic`` (tek harita) veya ``collect_recode`` (çoklu harita).
        Dönen sözlük ``datas`` (id, time, extend, file_name), ``total_count`` ve
        ``has_more`` anahtarlarını içerir.
        """
        self._ensure_token()
        query = {"file_type": file_type, "page_no": page_no, "page_size": page_size}
        return self._request("GET", f"/v1.0/users/sweepers/file/{device_id}/list", query=query) or {}

    def map_download(self, device_id: str, file_id: int | str) -> dict[str, Any]:
        """Bir geçmiş kaydın indirme bağlantıları (``app_map`` / ``robot_map``)."""
        self._ensure_token()
        return self._request(
            "GET", f"/v1.0/users/sweepers/file/{device_id}/download", query={"id": file_id}
        ) or {}

    def download(self, url: str, max_bytes: int = 20 * 1024 * 1024) -> bytes:
        """Geçici imzalı bağlantıdan dosya indir."""
        resp = self._http.get(url)
        resp.raise_for_status()
        if len(resp.content) > max_bytes:
            raise TuyaCloudError(None, "Harita dosyası beklenenden büyük")
        return resp.content
