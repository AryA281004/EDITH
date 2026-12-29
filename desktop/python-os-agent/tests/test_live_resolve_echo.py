import unittest

from live.echo import is_echo_transcript
from live.resolve import resolve_element, stem
from elements import ElementTable


class TestLiveResolveAndEcho(unittest.TestCase):
    def test_stemming_and_multiword_strict_floor(self):
        self.assertEqual(stem("Settings"), "setting")
        self.assertEqual(stem("Messages"), "message")
        tbl = ElementTable.from_observation(
            {
                "elements": [
                    {"id": 1, "role": "button", "label": "Save Draft", "rect": [0, 0, 80, 30]},
                    {"id": 2, "role": "button", "label": "Save Changes", "rect": [100, 0, 100, 30]},
                ]
            }
        )
        self.assertEqual(resolve_element("Save Changes", tbl)[0], 2)
        self.assertIsNone(resolve_element("Save Forever", tbl))

    def test_ordinals_and_reading_order(self):
        tbl = ElementTable.from_observation(
            {
                "elements": [
                    {"id": 10, "role": "row", "label": "Priya", "rect": [0, 200, 200, 40]},
                    {"id": 11, "role": "row", "label": "Priya", "rect": [0, 80, 200, 40]},
                ]
            }
        )
        self.assertEqual(resolve_element("first Priya row", tbl)[0], 11)
        self.assertEqual(resolve_element("last Priya row", tbl)[0], 10)

    def test_echo_never_mutes_stop_barge_in(self):
        self.assertTrue(is_echo_transcript("opened notepad for you", "I have opened notepad for you"))
        self.assertFalse(is_echo_transcript("stop", "Please stop and wait"))
        self.assertFalse(is_echo_transcript("open WhatsApp", "I have opened notepad for you"))


if __name__ == "__main__":
    unittest.main()
