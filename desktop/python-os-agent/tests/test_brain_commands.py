import unittest

from brain.commands import parse_command_block, parse_command_line


class TestBrainCommands(unittest.TestCase):
    def test_parses_all_verbs(self):
        self.assertEqual(parse_command_line("click #3").verb, "el_press")
        self.assertEqual(parse_command_line("focus #7").args, {"id": 7})
        self.assertEqual(parse_command_line('type #2 "hello \\"world\\""').args, {"id": 2, "text": 'hello "world"'})
        self.assertEqual(parse_command_line('type "hey Priya"').verb, "type")
        self.assertEqual(parse_command_line("click 120 340").args, {"x": 120, "y": 340})
        self.assertEqual(parse_command_line("drag 1 2 3 4").verb, "drag")
        self.assertEqual(parse_command_line("scroll down 500").args, {"direction": "down", "amount": 500})
        self.assertEqual(parse_command_line("press ctrl+l").args, {"keys": ["control", "l"]})
        self.assertEqual(parse_command_line('open "WhatsApp"').args, {"app": "WhatsApp"})
        self.assertEqual(parse_command_line("wait 99999").args, {"ms": 5000})
        self.assertEqual(parse_command_line('done "Sent message"').verb, "done")
        self.assertIsNone(parse_command_line("invalid gibberish"))

    def test_block_skips_blank_and_prose_lines(self):
        cmds = parse_command_block("Thinking...\n\nclick #1\ntype #2 \"hi\"\n")
        self.assertEqual(len(cmds), 2)


if __name__ == "__main__":
    unittest.main()
