from __future__ import annotations

import unittest

from done_proof import (
    address_not_submitted_proof,
    arithmetic_mismatch_proof,
    copy_not_pasted_proof,
    media_against_goal_proof,
    run_done_proofs,
    sent_evidence,
    toggle_against_goal_proof,
    unsent_text_proof,
)
from focus_win import (
    GUI_INMENUMODE,
    WS_CAPTION,
    WS_EX_TOOLWINDOW,
    WS_POPUP,
    classify_transient_surface,
    is_planned_app_window,
    is_run_box_surface,
    is_shell_class,
)
from permission_prompts import (
    detect_prompt_guard,
    grant_control,
    is_system_prompt_window,
    kind_of,
    prompt_text,
    request_names,
)


class FocusWinTests(unittest.TestCase):
    def test_transient_shell_and_run_box_classification(self) -> None:
        self.assertTrue(is_shell_class("Shell_TrayWnd"))
        self.assertTrue(is_shell_class("Progman"))
        self.assertFalse(is_shell_class("Chrome_WidgetWin_1"))
        self.assertEqual(classify_transient_surface(gui_flags=GUI_INMENUMODE), "menu")
        self.assertEqual(classify_transient_surface(class_name="#32768"), "menu")
        self.assertEqual(classify_transient_surface(exe_name="StartMenuExperienceHost.exe"), "search")
        self.assertEqual(classify_transient_surface(exe_name="ShellExperienceHost.exe"), "popup")
        self.assertEqual(
            classify_transient_surface(style=WS_POPUP, ex_style=WS_EX_TOOLWINDOW, has_owner=True),
            "popup",
        )
        # Normal titled dialog is NOT transient
        self.assertIsNone(classify_transient_surface(style=WS_POPUP | WS_CAPTION, has_owner=True))
        self.assertTrue(is_run_box_surface("#32770", "explorer.exe"))
        self.assertFalse(is_run_box_surface("#32770", "notepad.exe"))
        self.assertFalse(is_planned_app_window(class_name="Shell_TrayWnd", exe_name="explorer.exe"))
        self.assertTrue(is_planned_app_window(class_name="Notepad", exe_name="notepad.exe"))


class PermissionPromptsTests(unittest.TestCase):
    def test_uac_firewall_and_camera_prompts_detected(self) -> None:
        self.assertTrue(is_system_prompt_window("consent.exe", "User Account Control"))
        self.assertTrue(prompt_text("Do you want to allow this app to make changes to your device?"))
        self.assertEqual(kind_of("Windows Defender Firewall has blocked some features"), "firewall")
        self.assertEqual(kind_of("Chrome wants to use your camera"), "camera")
        self.assertTrue(grant_control("button", "Allow"))
        self.assertTrue(grant_control("switch", "Camera access"))
        self.assertFalse(grant_control("button", "Open Settings"))
        self.assertTrue(request_names("allow Chrome to use my camera", "camera"))
        self.assertFalse(request_names("open WhatsApp and message John", "uac"))

        guard = detect_prompt_guard(
            "consent.exe",
            "User Account Control",
            "Do you want to allow this app to make changes to your device?",
            control_role="button",
            control_name="Yes",
            user_task="open WhatsApp and message John",
        )
        self.assertIsNotNone(guard)
        self.assertEqual(guard["errorCode"], "system_prompt_in_front")
        self.assertEqual(guard["kind"], "uac")

        self.assertIsNone(
            detect_prompt_guard("WhatsApp", "WhatsApp", "Type a message", user_task="open WhatsApp")
        )


class DoneProofTests(unittest.TestCase):
    def test_whatsapp_unsent_vs_sent_evidence(self) -> None:
        # Typed message still sitting in box with no Send press -> rejected
        bad = unsent_text_proof(
            "open WhatsApp and message John saying hi",
            [{"action": "type_element", "text": "hi John"}],
            [{"role": "textbox", "label": "Type a message", "value": "hi John"}],
        )
        self.assertIsNotNone(bad)
        self.assertIn("not sent", bad.lower())

        # Draft task intentionally leaves text in box -> allowed
        self.assertIsNone(
            unsent_text_proof(
                "draft a reply to John saying hi",
                [{"action": "type_element", "text": "hi John"}],
                [{"role": "textbox", "label": "Type a message", "value": "hi John"}],
            )
        )

        # After clicking Send and button disappeared -> positive sent evidence
        ev = sent_evidence(
            [{"action": "click_element", "targetLabel": "Send"}],
            [{"role": "textbox", "label": "Type a message", "value": ""}],
        )
        self.assertIsNotNone(ev)

    def test_address_toggle_media_copy_and_math_proofs(self) -> None:
        # URL typed after Ctrl+L with no Enter
        self.assertIsNotNone(
            address_not_submitted_proof(
                "open chrome and go to example.com",
                [
                    {"action": "hotkey", "keys": ["Ctrl", "l"]},
                    {"action": "type_text", "text": "example.com"},
                ],
            )
        )
        self.assertIsNone(
            address_not_submitted_proof(
                "open chrome and go to example.com",
                [
                    {"action": "hotkey", "keys": ["Ctrl", "l"]},
                    {"action": "type_text", "text": "example.com"},
                    {"action": "press_key", "key": "Enter"},
                ],
            )
        )
        # Toggle still OFF when asked to turn ON
        self.assertIsNotNone(
            toggle_against_goal_proof(
                "turn on Bluetooth",
                [{"role": "switch", "label": "Bluetooth", "checked": False}],
            )
        )
        # Media still showing Pause when asked to pause
        self.assertIsNotNone(
            media_against_goal_proof(
                "pause the music",
                [{"role": "button", "label": "Pause"}],
            )
        )
        # Copy without paste
        self.assertIsNotNone(
            copy_not_pasted_proof(
                "copy the text and paste it in Notepad",
                [{"action": "hotkey", "keys": ["Ctrl", "c"]}],
            )
        )
        # Calculator wrong answer
        self.assertIsNotNone(
            arithmetic_mismatch_proof(
                "calculate 12 * 8",
                "Calculator",
                [{"role": "text", "value": "20"}],
            )
        )
        self.assertIsNone(
            arithmetic_mismatch_proof(
                "calculate 12 * 8",
                "Calculator",
                [{"role": "text", "value": "96"}],
            )
        )
        # Full runner integrates base done_state + action proofs
        res = run_done_proofs(
            "message John on WhatsApp saying hello",
            active_app="WhatsApp",
            window_title="WhatsApp",
            elements=[{"role": "textbox", "label": "Type a message", "value": "hello"}],
            recent_actions=[{"action": "type_element", "text": "hello"}],
        )
        self.assertFalse(res["allowed"])
        self.assertEqual(res["code"], "unsent_text")


if __name__ == "__main__":
    unittest.main()
