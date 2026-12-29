import json
import unittest

from point.gestures import drag_arrow, highlight_box, ripple, spotlight
from point.wire import encode_overlay_event


class TestPointOverlay(unittest.TestCase):
    def test_gestures_clamp_to_0_1000(self):
        self.assertEqual(spotlight(-5, 1200, "Click") , {"kind": "spotlight", "x": 0.0, "y": 1000.0, "label": "Click"})
        self.assertEqual(ripple(500.25, 250.75), {"kind": "ripple", "x": 500.2, "y": 250.8})
        self.assertEqual(highlight_box(10, 20, 300, 400, "Btn")["kind"], "box")
        self.assertEqual(drag_arrow(0, 0, 1500, -10), {"kind": "drag", "x1": 0.0, "y1": 0.0, "x2": 1000.0, "y2": 0.0})

    def test_wire_redacts_secrets_and_clips_status(self):
        raw = encode_overlay_event(
            spotlight(100, 200, "key=secret12345"),
            "Typing password=supersecret " + "x" * 100,
            mode="guide",
        )
        data = json.loads(raw)
        self.assertEqual(data["type"], "overlay_point")
        self.assertEqual(data["mode"], "guide")
        self.assertNotIn("secret12345", data["gesture"]["label"])
        self.assertNotIn("supersecret", data["status"])
        self.assertLessEqual(len(data["status"]), 72)


if __name__ == "__main__":
    unittest.main()
