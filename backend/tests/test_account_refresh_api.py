import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from main import app
from routers.accounts import get_db


class AccountRefreshApiTests(unittest.TestCase):
    def setUp(self):
        self.session = MagicMock()

        def override_get_db():
            yield self.session

        app.dependency_overrides[get_db] = override_get_db
        self.client = TestClient(app, base_url="https://testserver", raise_server_exceptions=False)

    def tearDown(self):
        app.dependency_overrides.pop(get_db, None)

    def test_refresh_requires_allowed_browser_origin(self):
        response = self.client.post("/accounts/refresh")
        self.assertEqual(response.status_code, 403)

    def test_refresh_without_cookie_returns_401(self):
        response = self.client.post(
            "/accounts/refresh",
            headers={"Origin": "https://iepdf.com"},
        )
        self.assertEqual(response.status_code, 401)

    def test_refresh_rotates_cookie_and_returns_access_token(self):
        absolute_expiry = datetime.now(timezone.utc) + timedelta(days=20)
        user = MagicMock(id=7, status="active")
        self.session.execute.return_value.scalar_one_or_none.return_value = user
        self.client.cookies.set(
            "iepdf_account_refresh",
            "22222222-2222-4222-8222-222222222222." + "x" * 64,
            path="/accounts",
            secure=True,
        )

        with (
            patch(
                "routers.accounts.rotate_account_refresh_session",
                return_value=(7, "replacement-refresh-token", absolute_expiry),
            ),
            patch("routers.accounts.create_access_token", return_value="fresh-access-token"),
        ):
            response = self.client.post(
                "/accounts/refresh",
                headers={"Origin": "https://iepdf.com"},
            )

        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["access_token"], "fresh-access-token")
        self.assertEqual(response.json()["expires_in"], 3600)
        cookie = response.headers.get("set-cookie", "").lower()
        self.assertIn("httponly", cookie)
        self.assertIn("secure", cookie)
        self.assertIn("replacement-refresh-token", cookie)

    def test_logout_revokes_cookie_session_and_clears_cookie(self):
        self.client.cookies.set(
            "iepdf_account_refresh",
            "22222222-2222-4222-8222-222222222222." + "x" * 64,
            path="/accounts",
            secure=True,
        )
        with patch("routers.accounts.revoke_account_refresh_session") as revoke:
            response = self.client.post(
                "/accounts/logout",
                headers={"Origin": "https://iepdf.com"},
            )

        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json(), {"status": "signed_out"})
        revoke.assert_called_once()
        self.assertIn("max-age=0", response.headers.get("set-cookie", "").lower())


if __name__ == "__main__":
    unittest.main()
