import unittest

from brain.setting_value import toggle_mismatch


class TestBrainSettingValue(unittest.TestCase):
    def test_detects_on_and_off_mismatches_with_handle(self):
        tbl = {12: {"role": "switch", "label": "Bluetooth", "value": "off"}}
        msg = toggle_mismatch("turn on bluetooth", tbl)
        self.assertIn("#12", msg)
        self.assertIsNone(toggle_mismatch("turn off bluetooth", tbl))

        tbl_on = {4: {"role": "checkbox", "label": "Night light", "checked": "true"}}
        self.assertIn("#4", toggle_mismatch("disable night light", tbl_on))
        self.assertIsNone(toggle_mismatch("enable night light", tbl_on))


if __name__ == "__main__":
    unittest.main()
