"""Tests for the pre-render red/yellow/green host memory check."""
from __future__ import annotations

import os
import unittest

from webui.engine import memory_guard
from webui.engine.memory_guard import GIB, MIB, HostMemory


def _snapshot(
    *,
    headroom: int,
    commit_available: int,
    commit_limit: int = 26 * GIB,
    physical_total: int = 16 * GIB,
    physical_available: int | None = None,
) -> HostMemory:
    reserve = memory_guard.reserve_bytes(physical_total)
    return HostMemory(
        physical_total_bytes=physical_total,
        physical_available_bytes=(
            physical_available if physical_available is not None else 8 * GIB
        ),
        commit_limit_bytes=commit_limit,
        commit_available_bytes=commit_available,
        reserve_bytes=reserve,
        headroom_bytes=headroom,
        budget_bytes=None,
    )


PAGE_OK = [{"path": "D:\\pagefile.sys", "initial_mb": 45000, "max_mb": 65536}]
PAGE_SMALL = [{"path": "C:\\pagefile.sys", "initial_mb": 2048, "max_mb": 16384}]
NEED = 512 * MIB  # safety line = need + 512 MiB = 1 GiB


class TrafficLightTests(unittest.TestCase):
    def test_green_when_headroom_well_above_safety_line(self) -> None:
        snapshot = _snapshot(headroom=3 * GIB, commit_available=9 * GIB)
        light = memory_guard.traffic_light(snapshot, NEED, pagefiles=PAGE_OK)
        self.assertEqual(light["level"], "ok")
        self.assertEqual(light["label"], "绿灯")
        self.assertTrue(light["applicable"])
        self.assertEqual(light["required_gib"], 1.0)
        self.assertAlmostEqual(light["need_gib"], 0.5, places=2)
        self.assertIn("提交内存充足", light["summary"])
        self.assertEqual(light["reasons"], [])

    def test_yellow_when_margin_thin_or_pagefile_small(self) -> None:
        thin = _snapshot(headroom=GIB + 256 * MIB, commit_available=6 * GIB)
        light = memory_guard.traffic_light(thin, NEED, pagefiles=PAGE_OK)
        self.assertEqual(light["level"], "warn")
        self.assertEqual(light["label"], "黄灯")
        self.assertIn("偏紧", light["summary"])
        self.assertTrue(light["reasons"])

    def test_yellow_when_pagefile_small_on_windows(self) -> None:
        # Plenty of current headroom, but a <=32 GB RAM machine with a small
        # page-file ceiling still gets a configuration warning (Windows only).
        if os.name != "nt":
            self.skipTest("Windows 页面文件配置检查仅适用于 Windows")
        small_page = _snapshot(headroom=4 * GIB, commit_available=9 * GIB)
        warning = memory_guard.traffic_light(small_page, NEED, pagefiles=PAGE_SMALL)
        self.assertEqual(warning["level"], "warn")
        self.assertEqual(warning["label"], "黄灯")
        self.assertTrue(any("页面文件" in reason for reason in warning["reasons"]))

    def test_red_when_headroom_below_decode_safety_line(self) -> None:
        snapshot = _snapshot(headroom=512 * MIB, commit_available=3 * GIB)
        light = memory_guard.traffic_light(snapshot, NEED, pagefiles=PAGE_OK)
        self.assertEqual(light["level"], "error")
        self.assertEqual(light["label"], "红灯")
        self.assertIn("提交内存不足", light["summary"])
        self.assertIn("解码", light["summary"])

    def test_image_or_upscale_needs_no_decode_check(self) -> None:
        snapshot = _snapshot(headroom=3 * GIB, commit_available=9 * GIB)
        light = memory_guard.traffic_light(snapshot, 0, pagefiles=PAGE_OK)
        self.assertEqual(light["level"], "ok")
        self.assertFalse(light["applicable"])
        self.assertEqual(light["label"], "无需检查")

    def test_unreadable_snapshot_degrades_gracefully(self) -> None:
        light = memory_guard.traffic_light(None, NEED, pagefiles=[])
        self.assertEqual(light["level"], "warn")
        self.assertFalse(light["applicable"])
        self.assertIn("无法读取", light["summary"])


if __name__ == "__main__":
    unittest.main()
