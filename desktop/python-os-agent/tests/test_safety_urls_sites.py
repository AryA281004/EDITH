import unittest

from open_links import prepare_safe_url
from open_sites import resolve_site_url
from safety.url_safety import classify_url, classify_urls_in_text, has_punycode_host
from tlds import looks_like_domain


class TestSafetyUrlsAndSites(unittest.TestCase):
    def test_site_aliases_and_domains(self):
        self.assertEqual(resolve_site_url("YouTube"), "https://www.youtube.com")
        self.assertEqual(resolve_site_url("github.com"), "https://github.com")
        self.assertTrue(looks_like_domain("docs.python.org"))
        self.assertFalse(looks_like_domain("not a domain"))
        self.assertFalse(looks_like_domain("file.unknownext"))

    def test_dangerous_schemes_and_punycode_and_downloads(self):
        self.assertEqual(classify_url("javascript:alert(1)")[0], "block")
        self.assertEqual(classify_url("vbscript:msgbox(1)")[0], "block")
        self.assertEqual(classify_url("data:text/html,<script>")[0], "block")
        self.assertTrue(has_punycode_host("xn--pple-43d.com"))
        self.assertEqual(classify_url("https://xn--pple-43d.com/login")[0], "approve")
        self.assertEqual(classify_url("https://example.com/installer.msi")[0], "approve")
        self.assertEqual(classify_url("https://example.com/run.ps1")[0], "approve")
        self.assertEqual(classify_url("https://console.aws.amazon.com/ec2")[0], "approve")
        self.assertIsNone(classify_url("https://en.wikipedia.org/wiki/Windows"))

    def test_prepare_safe_url_and_text_scan(self):
        self.assertEqual(prepare_safe_url("javascript:void(0)")[0], False)
        self.assertEqual(prepare_safe_url("github"), (True, "https://github.com", "ok"))
        self.assertEqual(classify_urls_in_text("Click https://bad.test/a.exe or javascript:x")[0], "block")


if __name__ == "__main__":
    unittest.main()
