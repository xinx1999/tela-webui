"""Request guards, token auth, JSON/body I/O helpers."""
from __future__ import annotations

import hmac
import ipaddress
import json
import os
import urllib.request
from http.cookies import SimpleCookie
from typing import TYPE_CHECKING, Any

from webui.base.core import MAX_JSON_BYTES, ApiError, json_dumps
from webui.server_parts.http_base import (
    _LOOPBACK_HOSTS,
    _WEBUI_TOKEN_COOKIE,
    _WILDCARD_BIND_HOSTS,
    _is_ip_literal,
    _split_host_header,
)

if TYPE_CHECKING:
    from webui.server import App


class HttpRequestMixin:
    """Request guards, token auth, JSON/body I/O helpers."""

    @property
    def app(self) -> App:
        return self.server.app

    def log_message(self, format: str, *args: Any) -> None:
        return

    def _request_port(self) -> int:
        try:
            return int(self.server.server_address[1])
        except (AttributeError, IndexError, TypeError, ValueError):
            return 0

    def _client_is_loopback(self) -> bool:
        try:
            address = ipaddress.ip_address(
                str((self.client_address or ("",))[0]).split("%", 1)[0]
            )
        except (ValueError, TypeError, IndexError):
            return False
        if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped:
            address = address.ipv4_mapped
        return address.is_loopback

    def _configured_webui_token(self) -> str:
        return str(os.environ.get("TELA_WEBUI_TOKEN") or "").strip()

    def _provided_webui_token(self) -> str:
        direct = str(self.headers.get("X-Tela-Token") or "").strip()
        if direct:
            return direct
        authorization = str(self.headers.get("Authorization") or "").strip()
        if authorization.lower().startswith("bearer "):
            return authorization[7:].strip()
        cookie = SimpleCookie()
        try:
            cookie.load(str(self.headers.get("Cookie") or ""))
        except Exception:
            cookie = SimpleCookie()
        morsel = cookie.get(_WEBUI_TOKEN_COOKIE)
        if morsel:
            return urllib.parse.unquote(str(morsel.value or ""))
        query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
        return str((query.get("token") or [""])[0])

    def _bootstrap_remote_access(self) -> bool:
        """Exchange a query token for an HttpOnly cookie, then strip it from URL."""
        configured = self._configured_webui_token()
        if not configured:
            return False
        query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
        supplied = str((query.get("token") or [""])[0])
        if not supplied or not hmac.compare_digest(supplied, configured):
            return False
        parsed = urllib.parse.urlsplit(self.path)
        remaining = urllib.parse.urlencode(
            [
                (key, value)
                for key, values in urllib.parse.parse_qs(
                    parsed.query, keep_blank_values=True
                ).items()
                if key != "token"
                for value in values
            ]
        )
        location = urllib.parse.urlunsplit(
            ("", "", parsed.path or "/", remaining, "")
        )
        self.send_response(303)
        self.send_header("Location", location)
        self.send_header(
            "Set-Cookie",
            f"{_WEBUI_TOKEN_COOKIE}={urllib.parse.quote(configured, safe='')}; "
            "Path=/; HttpOnly; SameSite=Strict",
        )
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", "0")
        self.end_headers()
        return True

    def _host_header_allowed(self) -> bool:
        """Reject DNS-rebinding style Host headers while keeping LAN IP access."""
        raw = str(self.headers.get("Host") or "").strip()
        host, port = _split_host_header(raw)
        if not host or port != self._request_port():
            return False
        if host in _LOOPBACK_HOSTS:
            return True
        try:
            bind_host = str(self.server.server_address[0]).strip("[]").lower()
        except (AttributeError, IndexError, TypeError):
            bind_host = ""
        if bind_host in _WILDCARD_BIND_HOSTS:
            return _is_ip_literal(host)
        return host == bind_host

    def _origin_allowed(self) -> bool:
        """Block cross-site browser writes; non-browser clients send no Origin."""
        origin = str(self.headers.get("Origin") or "").strip()
        host_header = str(self.headers.get("Host") or "").strip().lower()
        if origin:
            if origin.lower() == "null":
                return False
            parsed = urllib.parse.urlsplit(origin)
            if parsed.scheme not in {"http", "https"} or not parsed.netloc:
                return False
            return parsed.netloc.lower() == host_header
        site = str(self.headers.get("Sec-Fetch-Site") or "").strip().lower()
        if site and site not in {"same-origin", "none"}:
            return False
        return True

    def _guard_request(self, unsafe: bool) -> None:
        if not self._host_header_allowed():
            raise ApiError("拒绝访问：Host 不受信任。", 403)
        if unsafe and not self._origin_allowed():
            raise ApiError("拒绝访问：请求来源不受信任。", 403)
        if self._client_is_loopback():
            return
        configured = self._configured_webui_token()
        if configured:
            supplied = self._provided_webui_token()
            if supplied and hmac.compare_digest(supplied, configured):
                return
            path = urllib.parse.urlsplit(self.path).path
            if path.startswith("/api/"):
                raise ApiError("局域网操作需要通过访问令牌认证。", 401)
            return
        if unsafe:
            raise ApiError(
                "局域网访问默认只读；设置 TELA_WEBUI_TOKEN 后可使用访问令牌启用远程操作。",
                403,
            )

    def _reject_request(self, error: ApiError) -> None:
        self.close_connection = True
        # Drain the request body before writing the error response. Sending a
        # response and closing the socket while the client is still writing a
        # body triggers a TCP reset, which surfaced as an intermittent
        # ConnectionAbortedError on rejected cross-origin POSTs.
        if str(self.headers.get("Expect") or "").strip().lower() != "100-continue":
            try:
                self._drain_body()
            except (ApiError, OSError):
                pass
        self._send_json(error.status, {"error": error.message}, {"Connection": "close"})

    def _send_bytes(
        self,
        status: int,
        body: bytes,
        content_type: str,
        headers: dict[str, str] | None = None,
        head_only: bool = False,
    ) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        if headers:
            for key, value in headers.items():
                self.send_header(key, value)
        self.end_headers()
        if not head_only:
            self.wfile.write(body)

    def _send_json(
        self, status: int, value: Any, headers: dict[str, str] | None = None
    ) -> None:
        merged = {"Cache-Control": "no-store"}
        if headers:
            merged.update(headers)
        self._send_bytes(
            status,
            json_dumps(value),
            "application/json; charset=utf-8",
            merged,
        )

    def _read_json(self) -> dict[str, Any]:
        media_type = (
            str(self.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
        )
        if media_type != "application/json":
            # 跨站页面无法在不触发 CORS 预检的情况下发送 application/json。
            raise ApiError("请求体必须使用 application/json。", 415)
        length = self._content_length()
        if length > MAX_JSON_BYTES:
            raise ApiError("请求体过大。", 413)
        raw = self.rfile.read(length)
        try:
            parsed = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError) as error:
            raise ApiError("JSON 格式无效。") from error
        if not isinstance(parsed, dict):
            raise ApiError("JSON 顶层必须是对象。")
        return parsed

    def _drain_body(self) -> None:
        """消费未读取的请求体，避免污染 HTTP/1.1 长连接。"""
        length = self._content_length()
        if length <= 0:
            return
        if length > MAX_JSON_BYTES:
            self.close_connection = True
            return
        remaining = length
        while remaining > 0:
            chunk = self.rfile.read(min(65536, remaining))
            if not chunk:
                break
            remaining -= len(chunk)

    def _content_length(self) -> int:
        try:
            return int(self.headers.get("Content-Length") or 0)
        except ValueError as error:
            raise ApiError("Content-Length 无效。") from error

    def _serve_proxy(
        self,
        method: str,
        body: bytes | None = None,
        content_type: str = "",
        head_only: bool = False,
    ) -> None:
        """Forward ``/api/serve/proxy?path=...`` to tela serve.

        SSE responses are relayed chunk-by-chunk; other responses stay
        buffered.  DELETE (v2 video job cancel) is supported next to GET/POST
        so clients can keep using the WebUI origin for the whole v2 API.
        """
        query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
        target = str((query.get("path") or [""])[0] or "").strip()
        if not target.startswith("/"):
            raise ApiError("缺少要转发的路径。")
        accept = str(self.headers.get("Accept") or "")
        serve = self.app.serve
        opener = getattr(serve, "proxy_open", None)
        if not callable(opener):
            status, payload, served_type = serve.proxy(target, method, body, content_type)
            self._send_bytes(status, payload, served_type or "application/json", head_only)
            return
        status, served_type, response = opener(
            target, method, body, content_type, accept=accept
        )
        try:
            if "text/event-stream" in str(served_type or "").lower():
                self._stream_proxy_response(status, served_type, response, head_only)
                return
            payload = response.read()
            self._send_bytes(status, payload, served_type or "application/json", head_only)
        finally:
            response.close()

    def _stream_proxy_response(
        self,
        status: int,
        served_type: str,
        response: Any,
        head_only: bool = False,
    ) -> None:
        """Relay an upstream SSE body without buffering or Content-Length."""
        self.close_connection = True
        self.send_response(status)
        self.send_header("Content-Type", served_type or "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache, no-transform")
        self.send_header("Connection", "close")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()
        if head_only:
            return
        read_chunk = getattr(response, "read1", None) or (lambda size: response.read(size))
        try:
            while True:
                chunk = read_chunk(65536)
                if not chunk:
                    break
                self.wfile.write(chunk)
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
