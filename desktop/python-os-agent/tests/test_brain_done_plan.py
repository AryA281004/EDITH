import unittest

from brain.done_plan import latest_words, pending_step


class TestBrainDonePlan(unittest.TestCase):
    def test_latest_words_skips_empty_blocks(self):
        self.assertEqual(latest_words([["first"], ["", "  "]]), ["first"])
        self.assertEqual(latest_words([]), [])

    def test_pending_step_detection(self):
        self.assertIsNotNone(pending_step([["Let me check if it saved."]]))
        self.assertIsNotNone(pending_step([["I will verify the email now."]]))
        self.assertIsNotNone(pending_step([["Next I'll click Send."]]))
        self.assertIsNotNone(pending_step([["I haven't sent the message."]]))
        self.assertIsNone(pending_step([["I verified the email by clicking Sent."]]))
        self.assertIsNone(pending_step([["Opened Calculator successfully."]]))


if __name__ == "__main__":
    unittest.main()
