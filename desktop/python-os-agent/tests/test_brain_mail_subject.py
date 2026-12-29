import unittest

from brain.mail_subject import is_subject, kept_subject, typed_into_subject
from ff_types import Ran


class TestBrainMailSubject(unittest.TestCase):
    def test_multilingual_reply_prefixes(self):
        for prefix in ("Re:", "Fwd:", "AW:", "WG:", "TR:", "SV:"):
            el = {"id": 1, "role": "textfield", "label": "Subject", "value": f"{prefix} Roadmap"}
            self.assertTrue(is_subject(el))
            self.assertTrue(kept_subject(el, "reply saying sounds good"), prefix)
            self.assertFalse(kept_subject(el, "update the subject to Q3"), prefix)

    def test_select_all_preserves_subject_focus_tracking(self):
        subj = {"id": 9, "role": "edit", "label": "Subject:", "value": "Re: Invoice"}
        lines = [
            Ran("el_focus", element=subj),
            Ran("press", keys=("control", "a")),
            Ran("type", text="Thanks!"),
        ]
        self.assertEqual(typed_into_subject(lines, "reply to Alex"), subj)

    def test_clicking_away_clears_subject_focus(self):
        subj = {"id": 9, "role": "edit", "label": "Subject:", "value": "Re: Invoice"}
        body = {"id": 10, "role": "textarea", "label": "Message body"}
        lines = [
            Ran("el_focus", element=subj),
            Ran("el_focus", element=body),
            Ran("type", text="Thanks!"),
        ]
        self.assertIsNone(typed_into_subject(lines, "reply to Alex"))


if __name__ == "__main__":
    unittest.main()
