"""Parse Tela's piped ANSI live-preview HUD into redrawable terminal rows.

Tela renders its sampling preview as a virtual screen: it hides the cursor,
moves the cursor up, rewrites a handful of rows made of ANSI-coloured half-block
characters, and finally shows the cursor again.  There is no image file to poll,
so the WebUI keeps the latest virtual-screen rows and lets the browser paint
them with the original colours.
"""

from __future__ import annotations

import re
import time
from typing import Any, Callable

CURSOR_HIDE = "\x1b[?25l"
CURSOR_SHOW = "\x1b[?25h"
ERASE_LINE = "\x1b[K"

_CURSOR_UP = re.compile(r"\x1b\[(\d+)A")
_CURSOR_DOWN = re.compile(r"\x1b\[(\d+)B")
_NON_SGR_ESCAPE = re.compile(
    r"\x1b\[(?!\d+(?:;\d+)*m)[0-9;?]*[ -/]*[@-~]"
)

MAX_ROWS = 40
# Tela 每行包含约 40 个彩色半块字符（每块约 40 字节）及右侧进度文字，
# 截断会同时丢掉画面右半边和 `step N/M`，必须保留整行。
MAX_ROW_CHARS = 8192


def clean_hud_row(text: str) -> str:
    """Keep printable characters and SGR colours, drop cursor/erase commands."""
    value = text.replace("\r", "").replace("\n", "")
    value = value.replace(CURSOR_HIDE, "").replace(CURSOR_SHOW, "")
    value = value.replace(ERASE_LINE, "")
    value = _CURSOR_UP.sub("", value)
    value = _CURSOR_DOWN.sub("", value)
    return _NON_SGR_ESCAPE.sub("", value)


_SGR_TAIL_RE = re.compile(r"^(?:\x1b\[[0-9;]*m)*")
_HALF_PIXEL_RE = re.compile(
    r"\x1b\[38;2;(\d+);(\d+);(\d+)m\x1b\[48;2;(\d+);(\d+);(\d+)m▀"
)
# Tela fills the HUD with this dark checkerboard before the first decoded frame.
PLACEHOLDER_COLORS = {(21, 18, 16), (31, 27, 24)}


def is_placeholder_frame(pictures: list[str]) -> bool:
    """Return True when a frame only contains Tela's startup checkerboard."""
    colors = [
        (int(r1), int(g1), int(b1))
        for r1, g1, b1, _r2, _g2, _b2 in _HALF_PIXEL_RE.findall("".join(pictures))
    ]
    return bool(colors) and all(color in PLACEHOLDER_COLORS for color in colors)


def is_usable_frame(pictures: list[str]) -> bool:
    """True only when the frame carries real preview pixels.

    Mid-redraw frames can contain just an empty row (or a status-only row)
    and the startup frame is a flat checkerboard; neither may replace the
    last good preview.
    """
    return any(picture.strip() for picture in pictures) and not is_placeholder_frame(pictures)


def should_replace_hud_frame(previous: list[str] | None, candidate: list[str]) -> bool:
    """Accept a usable frame unless it is a shrunk partial redraw.

    Tela redraws the HUD row by row and emits growing partial row sets while a
    full frame is being written.  Replacing a complete frame with such a
    partial (or an empty row set) drops the preview.
    """
    if not is_usable_frame(candidate):
        return False
    previous_rows = sum(1 for row in (previous or []) if str(row).strip())
    candidate_rows = sum(1 for row in candidate if str(row).strip())
    return candidate_rows >= previous_rows


def split_hud_row(row: str) -> tuple[str, str]:
    """Split one HUD row into its half-block picture and right-side status text.

    Tela appends terminal status columns after the preview grid.  The WebUI
    keeps only the picture in the preview panel and moves the status columns
    into the live log.
    """
    index = row.rfind("▀")
    if index < 0:
        return "", row
    end = index + len("▀")
    end += _SGR_TAIL_RE.match(row[end:]).end()
    return row[:end], row[end:].strip()


class TelaHudParser:
    """Stateful virtual-screen parser for a mixed log/HUD stdout stream."""

    def __init__(
        self,
        on_frame: Callable[[list[str]], Any],
        on_status: Callable[[str], Any] | None = None,
        on_log: Callable[[str], Any] | None = None,
        *,
        emit_interval: float = 0.08,
    ) -> None:
        self.on_frame = on_frame
        self.on_status = on_status
        self.on_log = on_log
        self.emit_interval = emit_interval
        self.in_hud = False
        self.rows: list[str] = []
        self.cursor = 0
        self.buf = ""
        self.last_emit = 0.0
        self._dirty = False
        self._cr_wrote_row = False

    def _notify_status(self, text: str) -> None:
        if self.on_status is not None:
            self.on_status(text)

    def _notify_log(self, text: str) -> None:
        if self.on_log is not None and text.strip():
            self.on_log(text)

    def _enter(self) -> None:
        self.in_hud = True
        self.rows = []
        self.cursor = 0
        self.buf = ""
        self._dirty = False
        self._cr_wrote_row = False
        self._notify_status("")

    def _leave(self) -> None:
        self._emit(force=True)
        self.in_hud = False
        self._cr_wrote_row = False
        self._notify_status("")

    def _move_up(self, count: int) -> None:
        """Tela full-frame redraws jump back by the whole HUD height."""
        if count <= 0:
            return
        if count >= 8 or count >= len(self.rows):
            # Tela full redraws jump back by the whole grid height (9+ rows);
            # single-row patches only move 1-2 rows.  Stale rows must not linger.
            self.rows = []
            self.cursor = 0
            self._dirty = False
        else:
            self.cursor = max(0, self.cursor - count)

    def _write_row(self, row: str, *, advance: bool) -> None:
        if self.cursor < 0:
            self.cursor = 0
        if self.cursor > MAX_ROWS:
            self.cursor = MAX_ROWS
        while len(self.rows) < self.cursor:
            self.rows.append("")
        value = row[:MAX_ROW_CHARS]
        if self.cursor < len(self.rows):
            self.rows[self.cursor] = value
        else:
            self.rows.append(value)
        if advance:
            self.cursor += 1
        self._dirty = True

    def _emit(self, *, force: bool = False) -> None:
        if not self._dirty or not self.rows:
            return
        now = time.monotonic()
        if (
            force
            or self.cursor >= len(self.rows)
            or now - self.last_emit >= self.emit_interval
        ):
            self.on_frame(list(self.rows[:MAX_ROWS]))
            self.last_emit = now
            self._dirty = False

    def feed(self, text: str) -> None:
        for char in text:
            self._feed_char(char)

    def flush(self) -> None:
        remainder = self.buf
        self.buf = ""
        if remainder.strip():
            if self.in_hud:
                self._write_row(clean_hud_row(remainder), advance=True)
            else:
                self._notify_log(remainder)
        self._emit(force=True)

    def _feed_char(self, char: str) -> None:
        if char == "\n":
            self._feed_newline()
        elif char == "\r":
            self._feed_carriage_return()
        else:
            self._feed_text(char)

    def _feed_newline(self) -> None:
        line = self.buf
        self.buf = ""
        cr_wrote = self._cr_wrote_row
        self._cr_wrote_row = False

        if CURSOR_HIDE in line:
            self._enter()
            line = line.replace(CURSOR_HIDE, "")
        up = _CURSOR_UP.search(line)
        if up:
            if not self.in_hud:
                self._enter()
            self._move_up(int(up.group(1)))
            line = _CURSOR_UP.sub("", line).lstrip("\r")
        show = CURSOR_SHOW in line
        if show:
            line = line.replace(CURSOR_SHOW, "")

        if self.in_hud:
            row = clean_hud_row(line)
            if cr_wrote and not row:
                self.cursor += 1
            elif row or not show:
                self._write_row(row, advance=True)
            self._emit(force=show)
        else:
            self._notify_log(line)
        if show:
            self._leave()

    def _feed_carriage_return(self) -> None:
        segment = self.buf
        self.buf = ""
        self._cr_wrote_row = False

        if CURSOR_HIDE in segment:
            self._enter()
            segment = segment.replace(CURSOR_HIDE, "")
        show = CURSOR_SHOW in segment
        if show:
            segment = segment.replace(CURSOR_SHOW, "")

        up = _CURSOR_UP.search(segment)
        down = _CURSOR_DOWN.search(segment)
        if up and not down:
            if not self.in_hud:
                self._enter()
            self._move_up(int(up.group(1)))
            rest = clean_hud_row(_CURSOR_UP.sub("", segment))
            if rest:
                self._write_row(rest, advance=False)
                self._cr_wrote_row = True
                self._emit(force=True)
        elif down and self.in_hud:
            if up:
                self._move_up(int(up.group(1)))
                segment = _CURSOR_UP.sub("", segment)
                down = _CURSOR_DOWN.search(segment)
            before = segment[: down.start()] if down else segment
            row = clean_hud_row(before)
            if row:
                self._write_row(row, advance=False)
            if down:
                self.cursor = min(len(self.rows), self.cursor + int(down.group(1)))
            self._emit(force=True)
        elif self.in_hud:
            row = clean_hud_row(segment)
            if row or ERASE_LINE in segment:
                self._write_row(row, advance=False)
                self._cr_wrote_row = True
                self._emit()
        else:
            self._notify_status(clean_hud_row(segment))

        if show:
            self._leave()

    def _feed_text(self, char: str) -> None:
        self.buf += char
        if self.buf.endswith(CURSOR_HIDE):
            self.buf = self.buf[: -len(CURSOR_HIDE)]
            self._enter()
        elif self.buf.endswith(CURSOR_SHOW):
            prefix = self.buf[: -len(CURSOR_SHOW)]
            self.buf = ""
            if self.in_hud and prefix.strip():
                self._write_row(clean_hud_row(prefix), advance=True)
            self._leave()
        elif not self.in_hud and self.buf.endswith(ERASE_LINE):
            prefix = self.buf[: -len(ERASE_LINE)]
            self.buf = ""
            self._notify_status(clean_hud_row(prefix))
