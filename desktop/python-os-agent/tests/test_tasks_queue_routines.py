import unittest

from elements import ElementTable
from tasks.queue import TaskQueue
from tasks.routines import Routine, RoutineError, Step
from ff_types import Command


class TestTasksQueueAndRoutines(unittest.TestCase):
    def test_priority_and_redirect(self):
        q = TaskQueue()
        q.enqueue("low task", priority=1)
        q.enqueue("high task", priority=10)
        self.assertEqual(q.next_task().prompt, "high task")
        q.redirect("urgent voice stop and open Chrome")
        self.assertEqual(q.pending_count(), 1)
        self.assertEqual(q.next_task().prompt, "urgent voice stop and open Chrome")
        self.assertEqual(q.finish_active("done").status, "done")
        self.assertIsNone(q.active)

    def test_routine_validation_and_truncated_table(self):
        step = Step.read({"action": "press", "role": "button", "label": "Search"}, "find Priya")
        truncated = ElementTable(elements={1: {"role": "button", "label": "Search"}}, truncated=True)
        self.assertIsNone(step.resolve(truncated, "find Priya"))
        clean = ElementTable(elements={1: {"role": "button", "label": "Search"}})
        self.assertEqual(step.resolve(clean, "find Priya"), Command("el_press", {"id": 1}))
        rt = Routine("search", "find Priya", [step])
        self.assertIsNone(rt.resolve_next(9, clean))
        with self.assertRaises(RoutineError):
            Step.read({"action": "press", "role": "button", "label": "password=abc"}, "test")


if __name__ == "__main__":
    unittest.main()
