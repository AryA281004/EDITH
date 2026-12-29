import unittest

from act.killswitch import KillSwitch


class TestActKillSwitch(unittest.TestCase):
    def test_single_esc_does_not_stop(self):
        ks = KillSwitch(window_s=1.0)
        self.assertFalse(ks.on_escape(5.0))
        self.assertFalse(ks.stopped)

    def test_double_esc_outside_window_does_not_stop(self):
        ks = KillSwitch(window_s=1.0)
        self.assertFalse(ks.on_escape(1.0))
        self.assertFalse(ks.on_escape(2.5))
        self.assertFalse(ks.stopped)

    def test_double_esc_inside_window_stops_and_holds_until_reset(self):
        ks = KillSwitch(window_s=1.0)
        self.assertFalse(ks.on_escape(1.0))
        self.assertTrue(ks.on_escape(1.9))
        self.assertTrue(ks.stopped)
        self.assertEqual(ks.reason, "Esc pressed twice")
        ks.trigger("second reason")
        self.assertEqual(ks.reason, "Esc pressed twice")
        ks.reset_for_new_command()
        self.assertFalse(ks.stopped)
        self.assertIsNone(ks.reason)

    def test_mouse_move_threshold(self):
        ks = KillSwitch(mouse_move_px=25.0)
        self.assertFalse(ks.on_user_mouse_move(500, 500))
        ks.record_agent_cursor(100, 100)
        self.assertFalse(ks.on_user_mouse_move(115, 110))
        self.assertTrue(ks.on_user_mouse_move(130, 100))
        self.assertTrue(ks.stopped)
        self.assertIn("mouse", ks.reason.lower())

    def test_negative_time_delta_ignored(self):
        ks = KillSwitch(window_s=1.0)
        self.assertFalse(ks.on_escape(10.0))
        self.assertFalse(ks.on_escape(9.5))
        self.assertFalse(ks.stopped)


if __name__ == "__main__":
    unittest.main()
