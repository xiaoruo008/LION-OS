#!/usr/bin/env python3
"""worker.py (protocol v2) 测试。零第三方依赖：python test_worker.py"""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import worker  # noqa: E402


def call(action: str, **payload):
    return worker.handle(
        {"request_id": "t", "action": action, "payload": payload, "version": worker.PROTOCOL_VERSION}
    )


class TestProtocol(unittest.TestCase):
    def test_ping(self):
        res = call("ping")
        self.assertEqual(res["status"], "OK")
        self.assertTrue(res["result"]["pong"])
        self.assertEqual(res["result"]["protocol"], worker.PROTOCOL_VERSION)
        self.assertIn("duration_ms", res)

    def test_error_shape(self):
        res = call("nope")
        self.assertEqual(res["status"], "ERROR")
        self.assertEqual(res["error"]["code"], "UNKNOWN_ACTION")
        self.assertIsNone(res["result"])

    def test_missing_action(self):
        res = worker.handle({"request_id": "x", "payload": {}})
        self.assertEqual(res["error"]["code"], "BAD_REQUEST")

    def test_sha256_matches_hashlib(self):
        payload = b"lion-os-v2" * 500
        with tempfile.NamedTemporaryFile(delete=False) as fh:
            fh.write(payload)
            path = fh.name
        try:
            res = call("sha256", path=path)
            self.assertEqual(res["status"], "OK")
            self.assertEqual(
                res["result"]["digest"], "sha256-" + hashlib.sha256(payload).hexdigest()
            )
            self.assertEqual(res["result"]["bytes"], len(payload))
        finally:
            os.unlink(path)

    def test_missing_file(self):
        res = call("sha256", path="Z:/nope.bin")
        self.assertEqual(res["error"]["code"], "NOT_FOUND")

    def test_capabilities(self):
        res = call("capabilities")
        self.assertTrue(res["result"]["cancel"])
        self.assertIn("llm", res["result"]["adapters"])

    def test_no_task_state_symbols(self):
        forbidden = ("task_queue", "taskqueue", "poll_task", "claim_task")
        with open(worker.__file__, "r", encoding="utf-8") as fh:
            src = fh.read().lower()
        for token in forbidden:
            self.assertNotIn(token, src)

    def test_ass_rendering(self):
        ass = worker.build_ass(
            [{"startMs": 0, "endMs": 1500, "text": "hello"}, {"startMs": 1500, "endMs": 3000, "text": "line\nbreak"}],
            {"fontName": "Arial", "fontSize": 46, "marginV": 180},
        )
        self.assertIn("Dialogue: 0,0:00:00.00,0:00:01.50,UGC,,0,0,0,,hello", ass)
        self.assertIn("line\\Nbreak", ass)
        self.assertIn("Style: UGC,Arial,46", ass)

    def test_ass_visual_styles_backward_compatible(self):
        # 无 sticker 配置时输出仍为单一样式 UGC，且默认 bold=0。
        ass = worker.build_ass([{"startMs": 0, "endMs": 1000, "text": "hi"}], {"fontName": "Arial", "fontSize": 46})
        self.assertIn("Style: UGC,Arial,46,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,", ass)
        self.assertNotIn("UGC_STICKER", ass)

    def test_ass_sticker_style_and_cue_selection(self):
        cues = [
            {"startMs": 0, "endMs": 1000, "text": "plain line"},
            {"startMs": 1000, "endMs": 2000, "text": "STICKER", "styleName": "UGC_STICKER"},
        ]
        style = {
            "bold": 1,
            "fontSize": 58,
            "sticker": {
                "fontName": "Arial", "bold": 1, "fontSize": 72,
                "primaryColour": "#FFFFFF", "backColour": "#A0000000",
                "borderStyle": 3, "outline": 14, "shadow": 1, "marginV": 250, "alignment": 8,
            },
        }
        ass = worker.build_ass(cues, style)
        self.assertIn("Style: UGC,Arial,58", ass)
        self.assertIn("Style: UGC_STICKER,Arial,72", ass)
        self.assertIn(",0,0,3,14,1,8,60,60,250,1", ass)  # BorderStyle=3 -> field 16
        self.assertIn("0:00:01.00,0:00:02.00,UGC_STICKER,,0,0,0,,STICKER", ass)
        self.assertIn("0:00:00.00,0:00:01.00,UGC,,0,0,0,,plain line", ass)

    def test_ass_colour(self):
        self.assertEqual(worker._ass_colour("#FFFFFF"), "&H00FFFFFF")
        self.assertEqual(worker._ass_colour("#000000"), "&H00000000")
        self.assertEqual(worker._ass_colour("#A0000000"), "&HA0000000")


class TestStdio(unittest.TestCase):
    def test_roundtrip(self):
        here = os.path.dirname(os.path.abspath(__file__))
        payload = (
            json.dumps({"request_id": "a", "action": "ping", "payload": {}, "version": 2})
            + "\n"
            + json.dumps({"request_id": "b", "action": "nope", "payload": {}})
            + "\n"
            + json.dumps({"action": "__shutdown__"})
            + "\n"
        )
        proc = subprocess.run(
            [sys.executable, os.path.join(here, "worker.py")],
            input=payload,
            capture_output=True,
            text=True,
            timeout=60,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        lines = [json.loads(x) for x in proc.stdout.strip().splitlines() if x.strip()]
        by_id = {l["request_id"]: l for l in lines}
        self.assertEqual(by_id["a"]["status"], "OK")
        self.assertEqual(by_id["b"]["error"]["code"], "UNKNOWN_ACTION")


if __name__ == "__main__":
    unittest.main(verbosity=2)
