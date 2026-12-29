import unittest

from brain.win_app_proofs import (
    admits_failure,
    form_fill_proof,
    move_never_ran,
    not_found_unlooked,
    scroll_progress_proof,
    select_all_wipe,
    tab_or_window_change_proof,
    whatsapp_dm_vs_group_guard,
)
from ff_types import Ran


class TestBrainWinAppProofs(unittest.TestCase):
    def test_whatsapp_dm_vs_group_variants(self):
        self.assertIsNotNone(whatsapp_dm_vs_group_guard("message Priya", "Priya's Birthday Group"))
        self.assertIsNotNone(whatsapp_dm_vs_group_guard("text Rahul", "Rahul & Family"))
        self.assertIsNone(whatsapp_dm_vs_group_guard("message Priya", "Priya Sharma"))
        self.assertIsNone(whatsapp_dm_vs_group_guard("message Priya's group", "Priya's Birthday Group"))

    def test_failure_wipe_move_and_not_found(self):
        self.assertIsNotNone(admits_failure("Unable to send message"))
        self.assertIsNone(admits_failure("Message sent and verified"))
        self.assertIsNotNone(select_all_wipe("add note", [Ran("press", keys=("ctrl", "a")), Ran("press", keys=("delete",))]))
        self.assertIsNone(select_all_wipe("clear all text", [Ran("press", keys=("ctrl", "a")), Ran("press", keys=("delete",))]))
        self.assertIsNotNone(move_never_ran("move report.pdf", [Ran("press", keys=("ctrl", "c"))]))
        self.assertIsNone(move_never_ran("move report.pdf", [Ran("press", keys=("ctrl", "x")), Ran("press", keys=("ctrl", "v"))]))
        self.assertIsNotNone(not_found_unlooked("find bob", "File not found", []))
        self.assertIsNone(not_found_unlooked("find bob", "File not found", [Ran("scroll")]))

    def test_form_tab_and_scroll_proofs(self):
        self.assertIsNone(form_fill_proof({"name": "Aryan"}, [{"role": "edit", "label": "Full Name", "value": "Aryan D"}]))
        self.assertIsNotNone(form_fill_proof({"name": "Aryan"}, [{"role": "edit", "label": "Full Name", "value": "Other"}]))
        self.assertIsNotNone(tab_or_window_change_proof("close_tab", "Docs", "Docs"))
        self.assertIsNone(tab_or_window_change_proof("close_tab", "Docs", "Inbox"))
        self.assertIsNotNone(scroll_progress_proof(250.0, 250.5, "scroll"))
        self.assertIsNone(scroll_progress_proof(250.0, 500.0, "scroll"))


if __name__ == "__main__":
    unittest.main()
