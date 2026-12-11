import json
import os
import unittest
from unittest.mock import patch, MagicMock

from fastapi import HTTPException

from security.turnstile import verify_turnstile_token


class TurnstileTests(unittest.TestCase):
    def setUp(self):
        self.env = patch.dict(os.environ, {"TURNSTILE_SECRET_KEY": "test-secret"})
        self.env.start()

    def tearDown(self):
        self.env.stop()

    def response(self, payload):
        mock = MagicMock()
        mock.__enter__.return_value.read.return_value = json.dumps(payload).encode()
        return mock

    @patch("security.turnstile.urlopen")
    def test_valid_production_challenge(self, urlopen):
        urlopen.return_value = self.response({
            "success": True,
            "action": "anonymous_issue",
            "hostname": "iepdf.com",
        })
        verify_turnstile_token("test-token")

    @patch("security.turnstile.urlopen")
    def test_valid_www_production_challenge(self, urlopen):
        urlopen.return_value = self.response({
            "success": True,
            "action": "anonymous_issue",
            "hostname": "www.iepdf.com",
        })
        verify_turnstile_token("test-token")

    @patch("security.turnstile.urlopen")
    def test_rejects_wrong_action(self, urlopen):
        urlopen.return_value = self.response({
            "success": True,
            "action": "other",
            "hostname": "iepdf.com",
        })
        with self.assertRaises(HTTPException) as error:
            verify_turnstile_token("test-token")
        self.assertEqual(error.exception.status_code, 403)

    @patch("security.turnstile.urlopen")
    def test_rejects_unconfigured_hostname(self, urlopen):
        urlopen.return_value = self.response({
            "success": True,
            "action": "anonymous_issue",
            "hostname": "attacker.example",
        })
        with self.assertRaises(HTTPException) as error:
            verify_turnstile_token("test-token")
        self.assertEqual(error.exception.status_code, 403)

    @patch("security.turnstile.urlopen")
    def test_rejects_failed_challenge(self, urlopen):
        urlopen.return_value = self.response({"success": False})
        with self.assertRaises(HTTPException) as error:
            verify_turnstile_token("test-token")
        self.assertEqual(error.exception.status_code, 403)

    def test_missing_secret_fails_closed(self):
        with patch.dict(os.environ, {"TURNSTILE_SECRET_KEY": ""}):
            with self.assertRaises(HTTPException) as error:
                verify_turnstile_token("test-token")
        self.assertEqual(error.exception.status_code, 503)


if __name__ == "__main__":
    unittest.main()
