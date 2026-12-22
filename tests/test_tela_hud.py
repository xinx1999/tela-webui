from __future__ import annotations

import unittest

from webui.tela_hud import (
    CURSOR_HIDE,
    CURSOR_SHOW,
    TelaHudParser,
    is_placeholder_frame,
    is_usable_frame,
    split_hud_row,
)


def pixel_row(seed: int, width: int = 4) -> str:
    red = 20 + seed * 10
    return "".join(
        f"\x1b[38;2;{red};{120 + index};60m\x1b[48;2;{red + 3};30;{90 + index}m▀"
        for index in range(width)
    )


class UsableFrameTests(unittest.TestCase):
    def test_empty_and_blank_frames_are_not_usable(self) -> None:
        self.assertFalse(is_usable_frame([]))
        self.assertFalse(is_usable_frame([""]))
        self.assertFalse(is_usable_frame(["", ""]))
        # split_hud_row turns a status-only row into an empty picture row.
        picture, _text = split_hud_row("step 2/8  116.5 s")
        self.assertEqual(picture, "")
        self.assertFalse(is_usable_frame([picture]))

    def test_placeholder_checkerboard_is_not_usable(self) -> None:
        placeholder = (
            "\x1b[38;2;31;27;24m\x1b[48;2;21;18;16m▀"
            "\x1b[38;2;21;18;16m\x1b[48;2;31;27;24m▀"
        )
        self.assertTrue(is_placeholder_frame([placeholder]))
        self.assertFalse(is_usable_frame([placeholder]))

    def test_real_picture_rows_are_usable(self) -> None:
        frame = ["", pixel_row(1), pixel_row(2)]
        self.assertFalse(is_placeholder_frame(frame))
        self.assertTrue(is_usable_frame(frame))

    def test_split_hud_row_separates_picture_and_status(self) -> None:
        row = pixel_row(1) + "  step 2/8  116.5 s"
        picture, text = split_hud_row(row)
        self.assertEqual(picture, pixel_row(1))
        self.assertEqual(text, "step 2/8  116.5 s")


class HudParserFrameTests(unittest.TestCase):
    def build_parser(self) -> tuple[TelaHudParser, list[list[str]]]:
        frames: list[list[str]] = []
        parser = TelaHudParser(
            on_frame=lambda rows: frames.append(list(rows)),
            emit_interval=0,
        )
        return parser, frames

    def make_frame(self, seed: int, rows: int = 13) -> list[str]:
        return [""] + [pixel_row(seed + index) for index in range(rows - 1)]

    def test_partial_redraw_rows_are_not_emitted_as_frames(self) -> None:
        parser, frames = self.build_parser()
        rows = self.make_frame(1)
        parser.feed(CURSOR_HIDE)
        for row in rows:
            parser.feed(row + "\n")
        # Row-by-row redraw in progress: nothing may overwrite the preview yet.
        self.assertEqual(frames, [])
        parser.feed(CURSOR_SHOW)
        self.assertEqual(len(frames), 1)
        self.assertEqual(frames[0], rows)

    def test_complete_second_frame_replaces_first_without_partials(self) -> None:
        parser, frames = self.build_parser()
        first = self.make_frame(1)
        second = self.make_frame(4)
        parser.feed(CURSOR_HIDE)
        for row in first:
            parser.feed(row + "\n")
        parser.feed(CURSOR_SHOW)
        self.assertEqual(frames, [first])

        parser.feed(CURSOR_HIDE)
        for row in second[:4]:
            parser.feed(row + "\n")
        self.assertEqual(frames, [first])
        for row in second[4:]:
            parser.feed(row + "\n")
        self.assertEqual(frames, [first])
        parser.feed(CURSOR_SHOW)
        self.assertEqual(frames, [first, second])

    def test_cursor_up_redraw_waits_for_complete_frame(self) -> None:
        parser, frames = self.build_parser()
        rows = self.make_frame(2)
        parser.feed(CURSOR_HIDE + "\x1b[13A")
        for row in rows:
            parser.feed(row + "\r\n")
        self.assertEqual(frames, [])
        parser.feed(CURSOR_SHOW)
        self.assertEqual(frames, [rows])


if __name__ == "__main__":
    unittest.main()
