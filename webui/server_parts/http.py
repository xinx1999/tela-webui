"""HTTP request routing, static/media serving and server binding."""
from __future__ import annotations

import sys
from pathlib import Path

if __package__ in (None, ""):
    # Allow both `python webui/server.py` and `python -m webui.server`.
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    __package__ = "webui"

import os
import socket
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from webui.server import App

from webui.server_parts.http_base import (  # noqa: F401 - re-exported for tests
    GET_PATTERNS,
    GET_ROUTES,
    POST_PATTERNS,
    POST_ROUTES,
)
from webui.server_parts.http_get import HttpGetMixin
from webui.server_parts.http_post import HttpPostMixin
from webui.server_parts.http_request import HttpRequestMixin
from webui.server_parts.http_serving import HttpServingMixin


class WebUIHandler(
    HttpRequestMixin,
    HttpServingMixin,
    HttpGetMixin,
    HttpPostMixin,
    BaseHTTPRequestHandler,
):
    server_version = "TelaWebUI/1.0"
    protocol_version = "HTTP/1.1"


class TelaHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    # Windows lets two sockets bind the same port when both use SO_REUSEADDR,
    # which used to leave the previous WebUI listening beside a new one.  Use
    # exclusive binding on Windows; on POSIX SO_REUSEADDR only skips TIME_WAIT
    # and never allows two simultaneous listeners.
    allow_reuse_address = os.name != "nt"

    def __init__(self, address: tuple[str, int], app: App) -> None:
        self.app = app
        super().__init__(address, WebUIHandler)

    def server_bind(self) -> None:
        if os.name == "nt":
            exclusive = getattr(socket, "SO_EXCLUSIVEADDRUSE", None)
            if exclusive is not None:
                try:
                    self.socket.setsockopt(socket.SOL_SOCKET, exclusive, 1)
                except OSError:
                    pass
        super().server_bind()

    def handle_error(self, request: Any, client_address: Any) -> None:
        error_type = sys.exc_info()[0]
        if error_type and issubclass(
            error_type,
            (ConnectionResetError, BrokenPipeError, ConnectionAbortedError),
        ):
            return
        super().handle_error(request, client_address)
