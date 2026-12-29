import unittest

from brain.stream_guard import Delta, StreamGuard


class TestBrainStreamGuard(unittest.TestCase):
    def test_out_of_order_chunks_reassemble_cleanly(self):
        sg = StreamGuard()
        self.assertEqual(sg.feed(Delta("cd", offset=2)), "")
        self.assertEqual(sg.missing, 1)
        self.assertEqual(sg.feed(Delta("ab", offset=0)), "abcd")
        self.assertEqual(sg.missing, 0)

    def test_negative_offset_and_conflicting_chunk_diverge(self):
        sg = StreamGuard()
        sg.feed(Delta("abc", offset=0))
        sg.feed(Delta("xyz", offset=0))
        self.assertIsNotNone(sg.diverged)
        sg2 = StreamGuard()
        sg2.feed(Delta("bad", offset=-1))
        self.assertIsNotNone(sg2.diverged)

    def test_new_attempt_replaces_only_if_prefix_agrees(self):
        sg = StreamGuard()
        self.assertEqual(sg.feed(Delta("hello", offset=0, attempt=0)), "hello")
        self.assertEqual(sg.feed(Delta("hello ", offset=0, attempt=1)), " ")
        self.assertEqual(sg.restarts, 1)
        self.assertIsNone(sg.diverged)


if __name__ == "__main__":
    unittest.main()
