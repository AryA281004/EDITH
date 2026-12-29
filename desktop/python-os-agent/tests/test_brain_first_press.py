import unittest

from brain.first_press import candidates, guess
from elements import ElementTable


class TestBrainFirstPress(unittest.TestCase):
    def test_skips_disabled_and_non_pressable(self):
        tbl = ElementTable.from_observation(
            {
                "elements": [
                    {"id": 1, "role": "text", "label": "Save"},
                    {"id": 2, "role": "button", "label": "Save", "enabled": False},
                    {"id": 3, "role": "button", "label": "Save File"},
                ]
            }
        )
        cands = candidates(tbl)
        self.assertEqual([n for n, _ in cands], [3])
        self.assertEqual(guess("save my file", cands), 3)

    def test_returns_none_on_tie(self):
        tbl = ElementTable.from_observation(
            {
                "elements": [
                    {"id": 1, "role": "button", "label": "Open Alpha"},
                    {"id": 2, "role": "button", "label": "Open Beta"},
                ]
            }
        )
        self.assertIsNone(guess("open item", candidates(tbl)))


if __name__ == "__main__":
    unittest.main()
