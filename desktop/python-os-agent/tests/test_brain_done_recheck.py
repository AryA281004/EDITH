import unittest

from brain.done_recheck import results_only, retyped
from ff_types import Ran


class TestBrainDoneRecheck(unittest.TestCase):
    def test_results_only_cases(self):
        self.assertIsNotNone(results_only("find Python docs", "Showing the search results."))
        self.assertIsNotNone(results_only("open the repo", "A list of search results is displayed."))
        self.assertIsNone(results_only("search for Python docs", "Showing the search results."))
        self.assertIsNone(results_only("find Python docs", "Opened docs.python.org."))

    def test_retyped_ignores_select_all_replace(self):
        replaced = [
            Ran("press", turn=1, keys=("ctrl", "a")),
            Ran("type", turn=1, text="cats"),
            Ran("press", turn=2, keys=("ctrl", "a")),
            Ran("type", turn=2, text="cats"),
        ]
        self.assertIsNone(retyped(replaced))

    def test_retyped_catches_repeated_append(self):
        appended = [
            Ran("press", turn=1, keys=("end",)),
            Ran("type", turn=1, text="butter"),
            Ran("press", turn=2, keys=("ctrl", "end")),
            Ran("type", turn=2, text="butter"),
        ]
        self.assertIsNotNone(retyped(appended))


if __name__ == "__main__":
    unittest.main()
