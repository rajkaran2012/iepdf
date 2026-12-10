import os
import unittest
from datetime import datetime, timezone
from unittest.mock import patch

from fastapi import HTTPException

from security.anonymous_access import (
    create_anonymous_token,
    create_anonymous_refresh_token,
    decode_anonymous_token,
    decode_anonymous_refresh_claims,
)


class AnonymousTokenSecurityTests(unittest.TestCase):
    def setUp(self):
        self.secret_patch = patch.dict(
            os.environ,
            {"ANONYMOUS_TOKEN_SECRET": "test-secret-for-anonymous-access-32"},
        )
        self.secret_patch.start()

    def tearDown(self):
        self.secret_patch.stop()

    def test_access_token_preserves_identity(self):
        token, identity = create_anonymous_token()
        self.assertEqual(decode_anonymous_token(token), identity)

    def test_refresh_token_preserves_identity_and_session(self):
        identity = "11111111-1111-4111-8111-111111111111"
        session_id = "22222222-2222-4222-8222-222222222222"

        token = create_anonymous_refresh_token(
            identity,
            session_id=session_id,
        )
        claims = decode_anonymous_refresh_claims(token)

        self.assertEqual(claims["anonymous_id"], identity)
        self.assertEqual(claims["session_id"], session_id)

    def test_access_and_refresh_tokens_are_not_interchangeable(self):
        access_token, _ = create_anonymous_token()
        refresh_token = create_anonymous_refresh_token(
            "11111111-1111-4111-8111-111111111111"
        )

        with self.assertRaises(HTTPException) as access_error:
            decode_anonymous_token(refresh_token)
        self.assertEqual(access_error.exception.status_code, 401)

        with self.assertRaises(HTTPException) as refresh_error:
            decode_anonymous_refresh_claims(access_token)
        self.assertEqual(refresh_error.exception.status_code, 401)

    def test_tampered_access_token_is_rejected(self):
        token, _ = create_anonymous_token()
        parts = token.split(".")
        parts[2] = ("A" if parts[2][0] != "A" else "B") + parts[2][1:]

        with self.assertRaises(HTTPException) as raised:
            decode_anonymous_token(".".join(parts))
        self.assertEqual(raised.exception.status_code, 401)

    def test_expired_access_token_is_rejected(self):
        token, _ = create_anonymous_token(now=1000)

        with self.assertRaises(HTTPException) as raised:
            decode_anonymous_token(token, now=1000 + 86400)
        self.assertEqual(raised.exception.status_code, 401)

    def test_expired_refresh_token_is_rejected(self):
        token = create_anonymous_refresh_token(
            "11111111-1111-4111-8111-111111111111",
            now=1000,
        )

        with self.assertRaises(HTTPException) as raised:
            decode_anonymous_refresh_claims(token, now=1000 + 365 * 86400)
        self.assertEqual(raised.exception.status_code, 401)

    def test_missing_signing_secret_fails_closed(self):
        with patch.dict(os.environ, {"ANONYMOUS_TOKEN_SECRET": ""}):
            with self.assertRaises(HTTPException) as raised:
                create_anonymous_token()
        self.assertEqual(raised.exception.status_code, 503)


if __name__ == "__main__":
    unittest.main()
