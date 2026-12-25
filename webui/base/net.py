"""HTTP helpers that keep loopback traffic off system / environment proxies.

AI 提示词助手、本地 Ollama / LM Studio 探测都访问 127.0.0.1。Windows 上系统代理
或 HTTP_PROXY 环境变量（常见于代理软件残留）会让 urllib 把 127.0.0.1 的请求也
交给代理；代理未运行时就会报
"[WinError 10061] 由于目标计算机积极拒绝，无法连接"。
"""

from __future__ import annotations

import urllib.parse
import urllib.request
from typing import Any

LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1", "0.0.0.0"}


def is_loopback_url(url: str) -> bool:
    try:
        host = (urllib.parse.urlsplit(str(url or "")).hostname or "").lower()
    except ValueError:
        return False
    return host in LOOPBACK_HOSTS


def urlopen_direct_if_local(request: Any, timeout: float | None = None):
    """Like ``urllib.request.urlopen`` but never proxies loopback targets."""
    url = (
        request.full_url
        if isinstance(request, urllib.request.Request)
        else str(request)
    )
    if is_loopback_url(url):
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        return opener.open(request, timeout=timeout)
    return urllib.request.urlopen(request, timeout=timeout)
