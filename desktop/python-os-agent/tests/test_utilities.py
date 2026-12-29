import tempfile
import unittest
from pathlib import Path

from activity import ActivityLog
from app_notes import note_for_app
from clock import FakeClock
from config import AgentConfig
from datadir import app_data_dir
from named_press import resolve_named_press
from private_dir import ensure_private_dir
from telemetry import LatencyTelemetry
from typed_text import describe_typed_text


class TestUtilities(unittest.TestCase):
    def test_named_press(self):
        self.assertEqual(resolve_named_press("close tab"), ("control", "w"))
        self.assertEqual(resolve_named_press("press select all"), ("control", "a"))
        self.assertEqual(resolve_named_press("focus address bar"), ("control", "l"))
        self.assertIsNone(resolve_named_press("unknown random phrase"))

    def test_typed_text_and_activity_log_never_leak_secrets(self):
        self.assertEqual(describe_typed_text("123456"), "<6 digits>")
        self.assertEqual(describe_typed_text("hello\nworld"), "<11 chars, 2 lines>")
        self.assertEqual(describe_typed_text(""), "<empty>")
        log = ActivityLog(maxlen=2)
        log.record("type", "password=mysecret123", 12.5)
        log.record("click", "Send", 5.0)
        log.record("done", "ok", 1.0)
        entries = log.recent(5)
        self.assertEqual(len(entries), 2)
        self.assertEqual(entries[0].kind, "click")

    def test_app_notes_clock_telemetry_config_and_dirs(self):
        self.assertIn("DM row", note_for_app("WhatsApp.Root.exe"))
        clk = FakeClock(10.0)
        self.assertEqual(clk.advance(2.5), 12.5)
        tel = LatencyTelemetry()
        for v in (10.0, 20.0, 30.0, 100.0):
            tel.record("plan", v)
        self.assertEqual(tel.summary()["plan"]["max_ms"], 100.0)
        cfg = AgentConfig()
        self.assertTrue(cfg.dry_run)
        self.assertFalse(cfg.consent_granted)
        cfg.validate()
        with self.assertRaises(ValueError):
            AgentConfig(execution_speed="turbo").validate()
        self.assertTrue(str(app_data_dir("EDITH")).lower().endswith("edith"))
        with tempfile.TemporaryDirectory() as td:
            p = ensure_private_dir(Path(td) / "secret_dir")
            self.assertTrue(p.exists())


if __name__ == "__main__":
    unittest.main()
