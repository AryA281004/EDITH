import unittest

from safety.redact import redact


class TestSafetyRedact(unittest.TestCase):
    def test_redacts_provider_keys_and_tokens(self):
        samples = [
            "AIzaSyDummyKeyValue1234567890123456789",
            "sk-proj-abcdefghijklmnopqrstuvwxyz1234",
            "ghp_abcdefghijklmnopqrstuvwxyz123456",
            "xoxb-1234567890-abcdefghijkl",
            "AKIAIOSFODNN7EXAMPLE",
            "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
            "Authorization: Bearer abcdef1234567890xyz",
            "password=mySecretPassword",
            "key=topsecret99",
            "4111-1111-1111-1111",
        ]
        for s in samples:
            r = redact(s)
            self.assertNotEqual(r, s, s)
            self.assertIn("REDACTED", r, s)

    def test_leaves_normal_text_untouched(self):
        normal = "Open WhatsApp and message Priya saying meet at 5pm"
        self.assertEqual(redact(normal), normal)


if __name__ == "__main__":
    unittest.main()
