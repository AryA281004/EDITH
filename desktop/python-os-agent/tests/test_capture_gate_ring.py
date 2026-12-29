import unittest

from capture.displays_win import display_for_point, virtual_bounds
from capture.errors import CaptureError, ConsentRequiredError, VaultRedactedError
from capture.gate import allow_frame_egress
from capture.ring import FrameRing
from ff_types import DisplayGeometry, Frame


class TestCaptureGateAndRing(unittest.TestCase):
    def test_frame_egress_gate_respects_consent_and_vaults(self):
        self.assertEqual(allow_frame_egress(consent_granted=False), (False, "consent_required"))
        self.assertEqual(allow_frame_egress(consent_granted=True, active_app="1Password"), (False, "vault_window_active"))
        self.assertEqual(allow_frame_egress(consent_granted=True, active_app="Chrome"), (True, "ok"))
        self.assertEqual(allow_frame_egress(consent_granted=False, local_only=True), (True, "local_only"))

    def test_ring_evicts_oldest(self):
        ring = FrameRing(size=2)
        ring.push(Frame(10, 10, t=1.0))
        f2 = ring.push(Frame(10, 10, t=2.0, changed=True))
        f3 = ring.push(Frame(10, 10, t=3.0))
        self.assertEqual(ring.latest(5), [f2, f3])
        self.assertEqual(ring.changes, 1)
        self.assertEqual(ring.seq, 3)

    def test_error_hierarchy_and_bounds(self):
        self.assertTrue(issubclass(ConsentRequiredError, CaptureError))
        self.assertTrue(issubclass(VaultRedactedError, CaptureError))
        d1 = DisplayGeometry(0, 0, 0, 1920, 1080)
        d2 = DisplayGeometry(1, -1280, 0, 1280, 720)
        self.assertEqual(virtual_bounds([d1, d2]), (-1280.0, 0.0, 3200.0, 1080.0))
        self.assertEqual(display_for_point([d1, d2], -100, 100), d2)
        self.assertIsNone(display_for_point([d1, d2], 9999, 9999))


if __name__ == "__main__":
    unittest.main()
