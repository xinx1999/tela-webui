"""Thread-safe publish/subscribe event bus for Server-Sent Events.

The WebUI runs a single threaded HTTP server with a background worker.  Job
state changes and log lines are published here from the worker thread and
delivered to every connected /api/events client without polling.
"""
from __future__ import annotations

import json
import queue
import threading
import time
from typing import Any


class EventStreamClosed(Exception):
    """Raised when a slow SSE subscriber must reconnect for a full snapshot."""


class EventSubscriber(queue.Queue[dict[str, Any]]):
    def __init__(self, maxsize: int) -> None:
        super().__init__(maxsize=maxsize)
        self.closed = threading.Event()

    def push(self, message: dict[str, Any], *, critical: bool) -> bool:
        """Queue one message; return False when the subscriber was evicted."""
        with self.mutex:
            if self.closed.is_set():
                return False
            if self._qsize() >= self.maxsize:
                log_index = next(
                    (
                        index
                        for index, item in enumerate(self.queue)
                        if item.get("event") == "log"
                    ),
                    None,
                )
                if log_index is not None:
                    del self.queue[log_index]
                    self.not_full.notify()
                elif critical:
                    # Never discard a jobs/shutdown snapshot. Closing the stream
                    # makes EventSource reconnect and receive a fresh snapshot.
                    self.closed.set()
                    self.not_empty.notify_all()
                    return False
                else:
                    # A log frame may never evict a critical control frame.
                    return True
            self._put(message)
            self.not_empty.notify()
            return True

    def close(self) -> None:
        with self.mutex:
            self.closed.set()
            self.queue.clear()
            self.not_empty.notify_all()

    def get(
        self,
        block: bool = True,
        timeout: float | None = None,
    ) -> dict[str, Any]:
        with self.not_empty:
            if block and timeout is None:
                while not self._qsize() and not self.closed.is_set():
                    self.not_empty.wait()
            elif block:
                deadline = time.monotonic() + max(0.0, timeout or 0.0)
                while not self._qsize() and not self.closed.is_set():
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        raise queue.Empty
                    self.not_empty.wait(remaining)
            elif not self._qsize() and not self.closed.is_set():
                raise queue.Empty
            if self.closed.is_set():
                raise EventStreamClosed
            item = self._get()
            self.not_full.notify()
            return item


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

    def subscribe(self) -> EventSubscriber:
        subscriber = EventSubscriber(maxsize=self._maxsize)
        with self._lock:
            self._subscribers.add(subscriber)
        return subscriber

    def unsubscribe(self, subscriber: EventSubscriber) -> None:
        with self._lock:
            self._subscribers.discard(subscriber)

    def publish(self, event: str, data: dict[str, Any]) -> None:
        message = {"event": event, "data": data}
        critical = event not in {"log", "progress"}
        with self._lock:
            subscribers = list(self._subscribers)
        for subscriber in subscribers:
            if not subscriber.push(message, critical=critical):
                with self._lock:
                    self._subscribers.discard(subscriber)


def format_sse(event: str, data: Any) -> bytes:
    """Encode one SSE frame (multi-line JSON is escaped by json.dumps)."""
    payload = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    return f"event: {event}\ndata: {payload}\n\n".encode("utf-8")
