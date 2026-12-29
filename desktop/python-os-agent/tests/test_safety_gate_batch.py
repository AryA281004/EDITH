import unittest

from safety.gate import SafetyGate


class TestSafetyGateBatch(unittest.TestCase):
    def test_split_batch_stops_before_send_click(self):
        gate = SafetyGate()
        steps = [
            {"action": "click_element", "targetLabel": "Type a message"},
            {"action": "type_element", "targetLabel": "Type a message", "text": "hey Priya"},
            {"action": "click_element", "targetLabel": "Send"},
            {"action": "click_element", "targetLabel": "Close"},
        ]
        safe, halted, dec = gate.split_batch(steps, app="WhatsApp")
        self.assertEqual(len(safe), 2)
        self.assertEqual(halted["targetLabel"], "Send")
        self.assertEqual(dec.decision, "approve")

    def test_split_batch_blocks_secret_exfiltration(self):
        gate = SafetyGate()
        steps = [
            {"action": "click_element", "targetLabel": "Search"},
            {"action": "paste", "text": "sk-proj-1234567890abcdefghijklmnop"},
        ]
        safe, halted, dec = gate.split_batch(steps, app="Chrome")
        self.assertEqual(len(safe), 1)
        self.assertEqual(dec.decision, "block")
        self.assertEqual(dec.code, "secret_exfiltration")

    def test_enter_in_compose_always_requires_approval(self):
        gate = SafetyGate()
        for app in ("WhatsApp", "Telegram", "Discord", "Slack", "Teams", "Outlook"):
            dec = gate.evaluate(action="press", app=app, target_label="Type a message", keys=("enter",))
            self.assertEqual(dec.decision, "approve", app)
            self.assertEqual(dec.code, "outbound_send_enter", app)

    def test_password_field_and_excluded_app_hard_blocked(self):
        gate = SafetyGate()
        self.assertEqual(
            gate.evaluate(action="type_element", element={"role": "edit", "isPassword": True}, text="abc").decision,
            "block",
        )
        self.assertEqual(gate.evaluate(action="click_element", app="Bitwarden", target_label="Copy").decision, "block")


if __name__ == "__main__":
    unittest.main()
