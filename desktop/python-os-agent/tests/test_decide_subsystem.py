import unittest

from decide.addressed import is_addressed
from decide.failure import FailureKind, classify_failure
from decide.local import LocalDecider
from decide.split import split_compound_command


class TestDecideSubsystem(unittest.TestCase):
    def test_addressed_wake_stop_and_ambient(self):
        self.assertTrue(is_addressed("stop"))
        self.assertTrue(is_addressed("Hey EDITH, open Chrome", wake_required=True))
        self.assertFalse(is_addressed("open Chrome", wake_required=True))
        self.assertFalse(is_addressed("yeah haha"))
        self.assertTrue(is_addressed("open Notepad"))
        self.assertTrue(is_addressed("Priya", active_session=True))

    def test_failure_classifier(self):
        self.assertEqual(classify_failure("stale_target").kind, FailureKind.STALE_TARGET)
        self.assertFalse(classify_failure("system_prompt_in_front").retryable)
        self.assertFalse(classify_failure("secret_exfiltration").retryable)
        self.assertEqual(classify_failure("read_only_field").kind, FailureKind.READ_ONLY)
        self.assertEqual(classify_failure("no_effect").kind, FailureKind.NO_EFFECT)
        self.assertEqual(classify_failure("timeout").kind, FailureKind.TIMEOUT)

    def test_local_decider(self):
        d = LocalDecider()
        self.assertTrue(d.is_risky("send message to Priya").answer)
        self.assertFalse(d.is_risky("open Calculator").answer)
        self.assertFalse(d.looks_complete("still loading page").answer)
        self.assertTrue(d.looks_complete("verified message sent").answer)

    def test_compound_command_splitter_preserves_quotes_and_saying(self):
        self.assertEqual(
            split_compound_command("open Notepad and type hello"),
            ["open Notepad", "type hello"],
        )
        self.assertEqual(
            split_compound_command('open WhatsApp and message Priya saying "meet at 5 and bring laptop"'),
            ["open WhatsApp", 'message Priya saying "meet at 5 and bring laptop"'],
        )
        self.assertEqual(
            split_compound_command("open Chrome, go to GitHub, then search freefall"),
            ["open Chrome", "go to GitHub", "search freefall"],
        )


if __name__ == "__main__":
    unittest.main()
