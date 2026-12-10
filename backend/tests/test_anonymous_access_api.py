import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock, patch

from fastapi import HTTPException
from fastapi.testclient import TestClient

from main import app
from routers.accounts import get_db


class AnonymousAccessApiTests(unittest.TestCase):
    def setUp(self):
        self.session = MagicMock()
        self.rate_limit_patch = patch("routers.accounts.enforce_rate_limit")
        self.mock_rate_limit = self.rate_limit_patch.start()

        def override_get_db():
            yield self.session

        app.dependency_overrides[get_db] = override_get_db
        self.client = TestClient(app, raise_server_exceptions=False)
        self.headers = {"CF-Connecting-IP": "203.0.113.25"}

    def tearDown(self):
        app.dependency_overrides.pop(get_db, None)
        self.rate_limit_patch.stop()

    def test_issue_creates_anonymous_identity_and_refresh_session(self):
        identity = "11111111-1111-4111-8111-111111111111"
        expiry = datetime.now(timezone.utc) + timedelta(days=365)

        with (
            patch("routers.accounts.verify_turnstile_token") as verify_turnstile,
            patch(
                "routers.accounts.create_anonymous_token",
                side_effect=[
                    ("initial-access", identity),
                    ("issued-access", identity),
                ],
            ) as create_access,
            patch(
                "routers.accounts.create_refresh_session",
                return_value="refresh-credential",
            ) as create_refresh,
            patch(
                "routers.accounts.decode_anonymous_refresh_claims",
                return_value={"expires_at": expiry},
            ),
        ):
            response = self.client.post(
                "/accounts/anonymous/issue",
                headers=self.headers,
                json={"turnstile_token": "test-turnstile-token"},
            )

        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        self.assertEqual(body["access_token"], "issued-access")
        self.assertEqual(body["refresh_token"], "refresh-credential")
        self.assertEqual(body["plan_id"], "free")
        self.assertEqual(body["token_type"], "bearer")
        create_refresh.assert_called_once_with(self.session, identity)
        verify_turnstile.assert_called_once_with("test-turnstile-token")
        self.assertEqual(create_access.call_count, 2)
        self.mock_rate_limit.assert_called_once()

    def test_refresh_preserves_identity_and_rotates_credential(self):
        identity = "22222222-2222-4222-8222-222222222222"
        session_id = "33333333-3333-4333-8333-333333333333"
        expiry = datetime.now(timezone.utc) + timedelta(days=300)
        claims = {
            "anonymous_id": identity,
            "session_id": session_id,
            "token_id": "old-token-id",
            "expires_at": expiry,
        }

        with (
            patch(
                "routers.accounts.decode_anonymous_refresh_claims",
                side_effect=[claims, {"expires_at": expiry}],
            ) as decode_claims,
            patch(
                "routers.accounts.rotate_refresh_session",
                return_value="replacement-refresh-credential",
            ) as rotate,
            patch(
                "routers.accounts.create_anonymous_token",
                return_value=("new-access-token", identity),
            ) as create_access,
        ):
            response = self.client.post(
                "/accounts/anonymous/refresh",
                headers=self.headers,
                json={"refresh_token": "old-refresh-credential"},
            )

        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        self.assertEqual(body["access_token"], "new-access-token")
        self.assertEqual(
            body["refresh_token"],
            "replacement-refresh-credential",
        )
        self.assertEqual(body["plan_id"], "free")
        rotate.assert_called_once_with(self.session, claims)
        self.assertEqual(decode_claims.call_count, 2)
        create_access.assert_called_once_with(identity)

    def test_invalid_refresh_token_is_rejected(self):
        with patch(
            "routers.accounts.decode_anonymous_refresh_claims",
            side_effect=HTTPException(
                status_code=401,
                detail="Invalid anonymous refresh token.",
            ),
        ):
            response = self.client.post(
                "/accounts/anonymous/refresh",
                headers=self.headers,
                json={"refresh_token": "invalid-refresh-token"},
            )

        self.assertEqual(response.status_code, 401)
        self.session.commit.assert_not_called()

    def test_issue_rate_limit_rejection_is_preserved(self):
        self.mock_rate_limit.side_effect = HTTPException(
            status_code=429,
            detail="Rate limit exceeded.",
        )

        response = self.client.post(
            "/accounts/anonymous/issue",
            headers=self.headers,
            json={"turnstile_token": "test-turnstile-token"},
        )

        self.assertEqual(response.status_code, 429)
        self.session.commit.assert_not_called()


if __name__ == "__main__":
    unittest.main()
