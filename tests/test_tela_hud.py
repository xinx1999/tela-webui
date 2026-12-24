from __future__ import annotations

import unittest

from webui.engine.tela_hud import (
    CURSOR_HIDE,
    CURSOR_SHOW,
    TelaHudParser,
    is_placeholder_frame,
    is_usable_frame,
    should_replace_hud_frame,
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


class FrameReplacementTests(unittest.TestCase):
    def make_frame(self, seed: int, rows: int = 13) -> list[str]:
        return [""] + [pixel_row(seed + index) for index in range(rows - 1)]

    def test_empty_frame_never_replaces_good_frame(self) -> None:
        previous = self.make_frame(1)
        self.assertFalse(should_replace_hud_frame(previous, [""]))
        self.assertFalse(should_replace_hud_frame(previous, []))

    def test_partial_redraw_rows_do_not_replace_complete_frame(self) -> None:
        previous = self.make_frame(1)
        for rows in (1, 2, 5, 10, 12):
            partial = [""] + [pixel_row(9 + index) for index in range(rows - 1)]
            self.assertFalse(should_replace_hud_frame(previous, partial))

    def test_complete_frame_replaces_previous(self) -> None:
        previous = self.make_frame(1)
        candidate = self.make_frame(5)
        self.assertTrue(should_replace_hud_frame(previous, candidate))

    def test_first_usable_frame_is_accepted(self) -> None:
        candidate = self.make_frame(3)
        self.assertTrue(should_replace_hud_frame([], candidate))
        self.assertTrue(should_replace_hud_frame(None, candidate))

    def test_parser_still_emits_complete_final_frame(self) -> None:
        frames: list[list[str]] = []
        parser = TelaHudParser(on_frame=lambda rows: frames.append(list(rows)), emit_interval=0)
        rows = self.make_frame(1)
        parser.feed(CURSOR_HIDE)
        for row in rows:
            parser.feed(row + "\n")
        parser.feed(CURSOR_SHOW)
        self.assertTrue(frames)
        self.assertEqual(frames[-1], rows)

    def test_server_guard_keeps_last_complete_frame_across_partial_emits(self) -> None:
        stored: list[str] = []
        frames: list[list[str]] = []

        def on_frame(rows: list[str]) -> None:
            frames.append(list(rows))
            nonlocal stored
            if should_replace_hud_frame(stored, rows):
                stored = list(rows)

        parser = TelaHudParser(on_frame=on_frame, emit_interval=0)
        first = self.make_frame(1)
        parser.feed(CURSOR_HIDE)
        for row in first:
            parser.feed(row + "\n")
        parser.feed(CURSOR_SHOW)
        self.assertEqual(stored, first)

        second = self.make_frame(6)
        parser.feed(CURSOR_HIDE)
        parser.feed(second[0] + "\n")
        parser.feed(second[1] + "\n")
        # Partial redraw arrived but the complete previous frame stays intact.
        self.assertEqual(stored, first)
        for row in second[2:]:
            parser.feed(row + "\n")
        parser.feed(CURSOR_SHOW)
        self.assertEqual(stored, second)


if __name__ == "__main__":
    unittest.main()
