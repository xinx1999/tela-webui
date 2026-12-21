"""Thread-safe publish/subscribe event bus for Server-Sent Events.

The WebUI runs a single threaded HTTP server with a background worker.  Job
state changes and log lines are published here from the worker thread and
delivered to every connected /api/events client without polling.
"""
from __future__ import annotations

import json
import queue
import threading
from typing import Any


class EventBus:
    """Fan-out bus with bounded per-subscriber queues and slow-consumer eviction."""

    def __init__(self, maxsize: int = 128) -> None:
        self._maxsize = maxsize
        self._lock = threading.Lock()
        self._subscribers: set[queue.Queue[dict[str, Any]]] = set()

    @property
    def subscriber_count(self) -> int:
        with self._lock:
            return len(self._subscribers)

    def subscribe(self) -> queue.Queue[dict[str, Any]]:
        subscriber: queue.Queue[dict[str, Any]] = queue.Queue(maxsize=self._maxsize)
        with self._lock:
            self._subscribers.add(subscriber)
        return subscriber

    def unsubscribe(self, subscriber: queue.Queue[dict[str, Any]]) -> None:
        with self._lock:
            self._subscribers.discard(subscriber)

    def publish(self, event: str, data: dict[str, Any]) -> None:
        message = {"event": event, "data": data}
        with self._lock:
            subscribers = list(self._subscribers)
        for subscriber in subscribers:
            try:
                subscriber.put_nowait(message)
            except queue.Full:
                # Drop the oldest pending event so a stalled client never blocks
                # the render worker; prefer the newest state snapshot.
                try:
                    subscriber.get_nowait()
                except queue.Empty:
                    pass
                try:
                    subscriber.put_nowait(message)
                except queue.Full:
                    pass


def format_sse(event: str, data: Any) -> bytes:
    """Encode one SSE frame (multi-line JSON is escaped by json.dumps)."""
    payload = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    return f"event: {event}\ndata: {payload}\n\n".encode("utf-8")
