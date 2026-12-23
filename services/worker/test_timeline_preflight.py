#!/usr/bin/env python3
"""P0-B Worker timeline preflight 回归测试。零第三方依赖。"""

from __future__ import annotations

import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import worker  # noqa: E402


def temp_video():
    fh = tempfile.NamedTemporaryFile(prefix="lion-preflight-", suffix=".mp4", delete=False)
    fh.write(b"\x00" * 32)
    fh.close()
    return fh.name


def timeline(path, duration_ms=1000, in_ms=0, text=None, **extra):
    clip = {
        "path": path,
        "sourceDurationMs": duration_ms,
        "durationMs": 1000,
        "inMs": in_ms,
    }
    clip.update(extra)
    payload = {"clips": [clip], "width": 1080, "height": 1920, "cues": []}
    if text is not None:
        payload["cues"] = [{"startMs": 0, "endMs": 1000, "text": text}]
    return payload


class TestTimelinePreflight(unittest.TestCase):
    def setUp(self):
        self.path = temp_video()

    def tearDown(self):
        if os.path.isfile(self.path):
            os.unlink(self.path)

    def test_source_overrun_is_rejected(self):
        payload = timeline(self.path, duration_ms=1000)
        payload["clips"][0]["durationMs"] = 2000
        with self.assertRaises(worker.WorkerError) as ctx:
            worker.preflight_timeline(payload)
        self.assertEqual(ctx.exception.code, "SOURCE_DURATION_EXCEEDED")

    def test_trim_strategy_adjusts_duration(self):
        payload = timeline(self.path, duration_ms=1000, overrunStrategy="TRIM")
        payload["clips"][0]["durationMs"] = 2200
        normalized, report = worker.preflight_timeline(payload)
        self.assertEqual(normalized["clips"][0]["durationMs"], 1000)
        self.assertEqual(report["timelineDurationMs"], 1000)
        self.assertTrue(any("TRIM" in w for w in report["warnings"]))

    def test_unimplemented_freeze_is_rejected_not_silent(self):
        payload = timeline(self.path, duration_ms=1000, overrunStrategy="FREEZE")
        payload["clips"][0]["durationMs"] = 2000
        with self.assertRaises(worker.WorkerError) as ctx:
            worker.preflight_timeline(payload)
        self.assertEqual(ctx.exception.code, "UNSUPPORTED_STRATEGY")

    def test_subtitle_overlap_is_rejected(self):
        payload = timeline(self.path, duration_ms=2000)
        payload["clips"][0]["durationMs"] = 2000
        payload["cues"] = [
            {"startMs": 0, "endMs": 1200, "text": "one"},
            {"startMs": 1000, "endMs": 2000, "text": "two"},
        ]
        with self.assertRaises(worker.WorkerError) as ctx:
            worker.preflight_timeline(payload)
        self.assertEqual(ctx.exception.code, "SUBTITLE_OVERLAP")

    def test_cue_beyond_timeline_is_rejected(self):
        payload = timeline(self.path, text="late")
        payload["cues"][0]["endMs"] = 1800
        with self.assertRaises(worker.WorkerError) as ctx:
            worker.preflight_timeline(payload)
        self.assertEqual(ctx.exception.code, "CUE_OUT_OF_RANGE")

    def test_long_subtitle_is_wrapped_with_real_or_fallback_metrics(self):
        payload = timeline(
            self.path,
            text="RIDE THE REAL GAS MINI BIKE TODAY",
        )
        payload["width"] = 520
        payload["style"] = {"fontName": "Arial", "fontSize": 34, "marginL": 60, "marginR": 60}
        normalized, report = worker.preflight_timeline(payload)
        self.assertIn("\n", normalized["cues"][0]["text"])
        self.assertIn(report["fontMeasurement"], ("GDI", "HEURISTIC"))
        self.assertLessEqual(len(normalized["cues"][0]["text"].split("\n")), 2)

    def test_subtitle_overflow_is_rejected(self):
        payload = timeline(
            self.path,
            text="UNLEASH THE RIDE OF A LIFETIME ON THIS COMPACT GAS MINI BIKE TODAY",
        )
        payload["width"] = 420
        payload["style"] = {
            "fontName": "Arial", "fontSize": 46, "marginL": 60, "marginR": 60, "maxLines": 1
        }
        with self.assertRaises(worker.WorkerError) as ctx:
            worker.preflight_timeline(payload)
        self.assertEqual(ctx.exception.code, "SUBTITLE_OVERFLOW")

    def test_preflight_action_via_protocol(self):
        res = worker.handle(
            {
                "request_id": "pf",
                "action": "preflight_timeline",
                "payload": timeline(self.path),
                "version": worker.PROTOCOL_VERSION,
            }
        )
        self.assertEqual(res["status"], "OK")
        self.assertEqual(res["result"]["status"], "PASS")
        self.assertEqual(res["result"]["timelineDurationMs"], 1000)

    def test_render_entrypoint_is_gated(self):
        payload = timeline(self.path)
        payload["clips"][0]["durationMs"] = 2000
        payload["outPath"] = os.path.join(tempfile.gettempdir(), "lion-should-not-render.mp4")
        res = worker.handle(
            {
                "request_id": "gate",
                "action": "render_timeline",
                "payload": payload,
                "version": worker.PROTOCOL_VERSION,
            }
        )
        self.assertEqual(res["status"], "ERROR")
        self.assertEqual(res["error"]["code"], "SOURCE_DURATION_EXCEEDED")

    def test_ass_style_uses_explicit_margins(self):
        ass = worker.build_ass(
            [{"startMs": 0, "endMs": 1000, "text": "hello"}],
            {"fontName": "Arial", "fontSize": 46, "marginL": 80, "marginR": 90},
        )
        self.assertIn(",2,80,90,180,1", ass)


if __name__ == "__main__":
    unittest.main(verbosity=2)
