import unittest

from brain.redraw import band, band_changed_raw


class TestBrainRedraw(unittest.TestCase):
    def test_band_clamps_and_expands_left_for_checkbox(self):
        self.assertEqual(band([50, 20, 100, 30], 400, 200), (18, 20, 150, 50))
        self.assertEqual(band([10, 0, 100, 30], 400, 200), (0, 0, 110, 30))
        self.assertIsNone(band([500, 500, 100, 30], 400, 200))

    def test_raw_diff_ignores_noise_and_pointer_box(self):
        w, h = 100, 40
        base = [120] * (w * h)
        noise = [v + 10 for v in base]
        self.assertFalse(band_changed_raw(base, noise, w, h, [10, 10, 80, 20]))
        real = list(base)
        for x in range(10, 60):
            real[15 * w + x] = 240
        self.assertTrue(band_changed_raw(base, real, w, h, [10, 10, 80, 20], click=(90, 20)))


if __name__ == "__main__":
    unittest.main()
