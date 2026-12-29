import unittest

from act.mapping import Mapping
from ff_types import DisplayGeometry, Frame


class TestActMapping(unittest.TestCase):
    def test_primary_1080p_mapping(self):
        m = Mapping.for_frame(Frame(width=1920, height=1080))
        self.assertEqual(m.to_global(0, 0), (0.5, 0.5))
        self.assertEqual(m.to_global(1919, 1079), (1919.5, 1079.5))
        self.assertEqual(m.to_shot(100.0, 200.0), (100, 200))

    def test_negative_origin_secondary_monitor(self):
        d = DisplayGeometry(display_id=2, x=-2560, y=-200, width_pt=2560, height_pt=1440)
        m = Mapping.for_frame(Frame(width=1280, height=720, display=d))
        self.assertEqual(m.to_global(0, 0), (-2559.0, -199.0))
        self.assertEqual(m.to_shot(-2559.0, -199.0), (0, 0))
        self.assertIsNone(m.to_shot(0, 0))
        self.assertEqual(m.scale_delta(5, -10), (10.0, -20.0))

    def test_clamps_out_of_bounds_pixels(self):
        m = Mapping(100, 100, 0.0, 0.0, 200.0, 200.0)
        self.assertEqual(m.to_global(-50, 999), (1.0, 199.0))

    def test_zero_dimension_frame_does_not_divide_by_zero(self):
        m = Mapping(0, 0, 10.0, 20.0, 100.0, 100.0)
        self.assertEqual(m.to_global(5, 5), (10.0, 20.0))
        self.assertEqual(m.scale_delta(5, 5), (0.0, 0.0))


if __name__ == "__main__":
    unittest.main()
