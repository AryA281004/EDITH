"""Unit tests for all Freefall-parity subsystems inside desktop/python-os-agent/.

Derived from Freefall (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import os
import struct
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

from act.keys import normalize_chord, normalize_key, vk_for_key
from act.killswitch import KillSwitch
from act.mapping import Mapping
from act.planned_window import PlannedWindow, keeps_window
from audio.utterance import clean_transcript, is_complete_command
from audio.vad import EnergyVAD, pcm16_rms
from brain.done_plan import pending_step
from brain.done_recheck import results_only, retyped
from brain.first_press import candidates, guess
from brain.mail_subject import is_subject, kept_subject, typed_into_subject
from brain.redraw import band, band_changed_raw
from brain.say_turn import confirm_ask, narration
from brain.setting_value import toggle_mismatch
from brain.start_launch import is_start_key, planned, planned_in_open_search, typed_name
from brain.stream_guard import Delta, StreamGuard
from brain.table_proof import query_matches_url, risky_task, search_proved
from brain.tips import collect_tips
from brain.tips import (
    explorer_move,
    mail_mailboxes,
    music_library,
    notes_title,
    play_pause,
    search_ran,
    whatsapp_msg,
)
from capture.displays_win import display_for_point, virtual_bounds
from capture.ring import FrameRing
from elements import ElementTable
from ff_types import Command, DisplayGeometry, Frame, Ran
from live.echo import is_echo_transcript
from live.resolve import resolve_element
from safety.egress import is_loopback_host, is_ollama_cloud, validate_endpoint_locality
from safety.gate import SafetyGate
from safety.redact import redact
from safety.system_items import classify_system_item
from tasks.queue import TaskQueue
from tasks.routines import Routine, RoutineError, Step


class TestActSubsystem(unittest.TestCase):
    def test_keys_and_chords(self):
        self.assertEqual(normalize_key("ctrl"), "control")
        self.assertEqual(normalize_key("enter"), "return")
        self.assertEqual(normalize_key("cmd"), "win")
        self.assertEqual(normalize_chord("Ctrl + Shift + Esc"), ("control", "shift", "escape"))
        self.assertEqual(vk_for_key("a"), 0x41)
        self.assertEqual(vk_for_key("enter"), 0x0D)
        self.assertEqual(vk_for_key("f12"), 0x7B)

    def test_mapping_round_trip(self):
        d = DisplayGeometry(display_id=1, x=-1920, y=0, width_pt=1920, height_pt=1080)
        m = Mapping.for_frame(Frame(width=960, height=540, display=d))
        gx, gy = m.to_global(0, 0)
        self.assertEqual((gx, gy), (-1919.0, 1.0))
        self.assertEqual(m.to_shot(-1919.0, 1.0), (0, 0))
        self.assertIsNone(m.to_shot(100, 100))
        self.assertEqual(m.scale_delta(10, 20), (20.0, 40.0))

    def test_killswitch_double_esc_and_mouse(self):
        ks = KillSwitch(window_s=1.0, mouse_move_px=30.0)
        self.assertFalse(ks.on_escape(1.0))
        self.assertTrue(ks.on_escape(1.4))
        self.assertTrue(ks.stopped)
        ks.reset_for_new_command()
        self.assertFalse(ks.stopped)
        ks.record_agent_cursor(100, 100)
        self.assertFalse(ks.on_user_mouse_move(110, 110))
        self.assertTrue(ks.on_user_mouse_move(150, 100))

    def test_planned_window_binding(self):
        pw = PlannedWindow()
        win = (101, 500)
        pw.clicked(win)
        self.assertIsNone(pw.at_prompt(win))
        pw.look(win)
        self.assertTrue(keeps_window(Command("type", {"text": "hello"})))
        self.assertFalse(keeps_window(Command("press", {"keys": ["return"]})))
        b = pw.at_prompt((999, 777))
        self.assertIsNotNone(b)
        self.assertEqual(b.window, win)
        pw.ran(Command("open", {"app": "Notepad"}))
        self.assertIsNone(pw.at_prompt(win))


class TestCaptureSubsystem(unittest.TestCase):
    def test_frame_ring_and_displays(self):
        ring = FrameRing(size=3)
        f1 = ring.push(Frame(width=100, height=100, t=1.0, changed=False))
        f2 = ring.push(Frame(width=100, height=100, t=2.0, changed=True))
        self.assertEqual(f1.seq, 1)
        self.assertEqual(f2.seq, 2)
        self.assertEqual(ring.changed_after(1.5), f2)
        self.assertEqual(ring.newest(), f2)
        d1 = DisplayGeometry(0, 0, 0, 1920, 1080)
        d2 = DisplayGeometry(1, 1920, 0, 1280, 720)
        self.assertEqual(virtual_bounds([d1, d2]), (0.0, 0.0, 3200.0, 1080.0))
        self.assertEqual(display_for_point([d1, d2], 2000, 100), d2)


class TestBrainSubsystem(unittest.TestCase):
    def test_done_plan_pending_step(self):
        self.assertIsNotNone(pending_step([["I'll check the result now."]]))
        self.assertIsNotNone(pending_step([["Still waiting for the upload to finish."]]))
        self.assertIsNone(pending_step([["I opened Notepad and verified hello is visible."]]))

    def test_done_recheck(self):
        self.assertIsNotNone(
            results_only("find the Eiffel Tower", "The search results are now showing.")
        )
        self.assertIsNone(
            results_only("search for Eiffel Tower", "The search results are now showing.")
        )
        lines = [
            Ran("press", turn=1, keys=("ctrl", "end")),
            Ran("type", turn=1, text="butter"),
            Ran("press", turn=2, keys=("ctrl", "end")),
            Ran("type", turn=2, text="butter"),
        ]
        self.assertIsNotNone(retyped(lines))

    def test_first_press_guess(self):
        table = ElementTable.from_observation(
            {
                "elements": [
                    {"id": 1, "role": "button", "label": "Cancel"},
                    {"id": 2, "role": "button", "label": "Export PDF"},
                    {"id": 3, "role": "button", "label": "Settings"},
                ]
            }
        )
        self.assertEqual(guess("click export pdf", candidates(table)), 2)
        self.assertIsNone(guess("open something unknown", candidates(table)))

    def test_mail_subject_guard(self):
        subj = {"id": 5, "role": "textfield", "label": "Subject", "value": "Re: Project kickoff"}
        self.assertTrue(is_subject(subj))
        self.assertTrue(kept_subject(subj, "reply to Bob saying I will be there"))
        self.assertFalse(kept_subject(subj, "change the subject to New Plan"))
        lines = [Ran("el_focus", element=subj), Ran("type", text="I will be there")]
        self.assertEqual(typed_into_subject(lines, "reply to Bob"), subj)

    def test_redraw_raw_excludes_pointer(self):
        w, h = 100, 40
        before = [100] * (w * h)
        after = list(before)
        # Only mutate pixels inside pointer box around (50, 20)
        for yy in range(18, 25):
            for xx in range(48, 55):
                after[yy * w + xx] = 250
        self.assertEqual(band([10, 10, 80, 20], w, h), (0, 10, 90, 30))
        self.assertFalse(band_changed_raw(before, after, w, h, [10, 10, 80, 20], click=(50, 20)))
        # Mutate 50 pixels outside pointer box
        for xx in range(10, 60):
            after[12 * w + xx] = 220
        self.assertTrue(band_changed_raw(before, after, w, h, [10, 10, 80, 20], click=(50, 20)))

    def test_say_turn(self):
        self.assertTrue(narration(["I opened Chrome, now I will go to Settings."], "open dark mode"))
        self.assertFalse(narration(["Should I send this email?"], "send email to Bob"))
        self.assertEqual(
            confirm_ask(["Should I send this email to Bob?"], "send email to Bob"),
            "Should I send this email to Bob?",
        )

    def test_setting_value_toggle_mismatch(self):
        tbl = {7: {"role": "switch", "label": "Dark Mode", "value": "off"}}
        msg = toggle_mismatch("turn on dark mode", tbl)
        self.assertIsNotNone(msg)
        self.assertIn("#7", msg)
        self.assertIsNone(toggle_mismatch("turn off dark mode", tbl))

    def test_start_launch_rejects_bidi(self):
        self.assertTrue(is_start_key(Command("press", {"keys": ["win"]})))
        self.assertIsNone(typed_name(Command("type", {"text": "note\u202epad"})))
        self.assertEqual(
            planned(
                Command("press", {"keys": ["win"]}),
                [Command("wait", {"ms": 400}), Command("type", {"text": "Notepad"}), Command("press", {"keys": ["enter"]})],
            ),
            "Notepad",
        )
        self.assertEqual(
            planned_in_open_search(
                Command("type", {"text": "Calc"}), [Command("press", {"keys": ["return"]})]
            ),
            "Calc",
        )

    def test_stream_guard(self):
        sg = StreamGuard()
        self.assertEqual(sg.feed(Delta("world", offset=6, attempt=0)), "")
        self.assertEqual(sg.reordered, 1)
        self.assertEqual(sg.feed(Delta("hello ", offset=0, attempt=0)), "hello world")
        self.assertEqual(sg.feed(Delta("hello ", offset=0, attempt=0)), "")
        self.assertEqual(sg.repeats, 1)
        sg.feed(Delta("WRONG ", offset=0, attempt=0))
        self.assertIsNotNone(sg.diverged)

    def test_table_proof(self):
        self.assertTrue(risky_task("send a WhatsApp message to Priya"))
        self.assertFalse(risky_task("open Calculator"))
        self.assertTrue(query_matches_url("https://example.com/search?q=new+york", "new york"))
        lines = [Ran("type", ok=True, turn=1, text="new york")]
        before = [{"value": "https://example.com/"}]
        after = [{"value": "https://example.com/search?q=new+york"}]
        self.assertTrue(search_proved("search for new york", lines, after, before))


class TestBrainTips(unittest.TestCase):
    def test_whatsapp_tip(self):
        tbl = ElementTable(
            app="WhatsApp",
            window_title="WhatsApp",
            elements={1: {"role": "edit", "label": "Type a message", "value": ""}},
        )
        note = whatsapp_msg.tip("open WhatsApp and message Priya saying hey", tbl, [])
        self.assertIsNotNone(note)
        self.assertIn("Priya", note)
        tbl_draft = ElementTable(
            app="WhatsApp",
            window_title="Priya",
            elements={1: {"role": "edit", "label": "Type a message", "value": "hey"}},
        )
        draft_note = whatsapp_msg.tip("message Priya saying hey", tbl_draft, [])
        self.assertIn("unsent text", draft_note)

    def test_other_tips(self):
        exp = ElementTable(app="File Explorer", window_title="Downloads")
        self.assertIsNotNone(
            explorer_move.tip("move report.pdf", exp, [Ran("press", keys=("control", "c"), table=exp)])
        )
        mail = ElementTable(app="Outlook", elements={1: {"label": "0 messages"}})
        self.assertIsNotNone(mail_mailboxes.tip("find Bob", mail, []))
        music = ElementTable(app="Music", elements={4: {"label": "Songs"}})
        self.assertIn("#4", music_library.tip("play music", music, []))
        notes = ElementTable(app="Notepad")
        self.assertIn("Packing list", notes_title.tip("make a note called 'Packing list'", notes, []))
        self.assertIsNotNone(
            play_pause.tip("play", music, [Ran("el_press", element={"role": "button", "title": "Play"})])
        )
        before_tbl = ElementTable(elements={1: {"value": "https://site.test/"}})
        after_tbl = ElementTable(elements={1: {"value": "https://site.test/search?q=cats"}})
        self.assertIsNotNone(
            search_ran.tip("search for cats", after_tbl, [Ran("type", turn=1, text="cats", table=before_tbl)])
        )
        seen: set[str] = set()
        first = collect_tips("open WhatsApp and message Priya", ElementTable(app="WhatsApp"), [], seen)
        second = collect_tips("open WhatsApp and message Priya", ElementTable(app="WhatsApp"), [], seen)
        self.assertEqual(len(first), 1)
        self.assertEqual(second, [])


class TestSafetyTasksLiveAudio(unittest.TestCase):
    def test_redact_and_system_items_and_egress(self):
        s = "key=supersecret123 AIzaSyFakeKeyValue1234567890123456"
        r = redact(s)
        self.assertNotIn("supersecret123", r)
        self.assertNotIn("AIzaSyFake", r)
        self.assertEqual(classify_system_item(r"C:\Windows\System32\cmd.exe")[0], "block")
        self.assertEqual(classify_system_item("Empty Recycle Bin")[0], "approve")
        self.assertTrue(is_loopback_host("127.0.0.1"))
        self.assertTrue(is_ollama_cloud("gemma4:cloud"))
        self.assertFalse(validate_endpoint_locality("http://evil.example/api")[0])
        self.assertTrue(validate_endpoint_locality("https://api.example.com", allow_remote=True)[0])

    def test_safety_gate(self):
        gate = SafetyGate()
        self.assertEqual(gate.evaluate(action="type", app="1Password", text="abc").decision, "block")
        self.assertEqual(gate.evaluate(action="type", element={"isPassword": True}, text="abc").decision, "block")
        self.assertEqual(gate.evaluate(action="click", target_label="Send message").decision, "approve")
        self.assertEqual(gate.evaluate(action="click", target_label="Refresh").decision, "allow")

    def test_task_queue_and_routines(self):
        q = TaskQueue()
        q.enqueue("open Notepad")
        active = q.next_task()
        self.assertEqual(active.prompt, "open Notepad")
        q.redirect("open WhatsApp")
        self.assertEqual(q.next_task().prompt, "open WhatsApp")

        step = Step.read({"action": "type", "role": "searchfield", "label": "Search chats", "word": 2}, "find Priya")
        tbl = ElementTable(elements={9: {"role": "searchfield", "label": "Search chats"}})
        cmd = step.resolve(tbl, "find Priya")
        self.assertEqual(cmd, Command("el_type", {"id": 9, "text": "Priya"}))
        with self.assertRaises(RoutineError):
            Step.read({"action": "type", "role": "textfield", "label": "Password", "word": 1}, "secret")
        rt = Routine("find_chat", "find Priya", [step])
        self.assertIsNotNone(rt.resolve_next(0, tbl))

    def test_live_resolve_and_echo(self):
        tbl = ElementTable.from_observation(
            {
                "elements": [
                    {"id": 1, "role": "button", "label": "Save Draft", "rect": [10, 10, 80, 30]},
                    {"id": 2, "role": "button", "label": "Open", "rect": [10, 60, 80, 30]},
                    {"id": 3, "role": "button", "label": "Open", "rect": [10, 120, 80, 30]},
                ]
            }
        )
        self.assertIsNone(resolve_element("Save Changes", tbl))
        self.assertEqual(resolve_element("second Open button", tbl)[0], 3)
        self.assertTrue(is_echo_transcript("opened notepad for you", "I have opened notepad for you"))
        self.assertFalse(is_echo_transcript("stop please", "I have opened notepad for you"))

    def test_audio_utterance_and_vad(self):
        self.assertEqual(clean_transcript("um open uh Notepad"), "open Notepad")
        self.assertFalse(is_complete_command("open WhatsApp and"))
        self.assertTrue(is_complete_command("open WhatsApp"))
        silence = bytes(640)
        tone = struct.pack("<320h", *([4000] * 320))
        self.assertEqual(pcm16_rms(silence), 0.0)
        self.assertGreater(pcm16_rms(tone), 0.05)
        vad = EnergyVAD(threshold=0.02, hangover_frames=2, min_speech_frames=2)
        self.assertFalse(vad.feed(silence))
        self.assertFalse(vad.feed(tone))
        self.assertTrue(vad.feed(tone))


if __name__ == "__main__":
    unittest.main()
