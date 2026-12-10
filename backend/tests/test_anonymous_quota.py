import unittest
from unittest.mock import MagicMock, patch

from fastapi import HTTPException

from security.anonymous_quota import reserve_anonymous_daily_task


class AnonymousQuotaTests(unittest.TestCase):
    def setUp(self):
        self.session = MagicMock()
        self.identity = "11111111-1111-4111-8111-111111111111"

    def test_successful_reservation_commits(self):
        self.session.execute.return_value.scalar_one_or_none.return_value = 1

        reserve_anonymous_daily_task(self.session, self.identity)

        self.session.commit.assert_called_once()
        self.session.rollback.assert_not_called()

    def test_exhausted_quota_returns_429_and_rolls_back(self):
        self.session.execute.return_value.scalar_one_or_none.return_value = None

        with self.assertRaises(HTTPException) as raised:
            reserve_anonymous_daily_task(self.session, self.identity)

        self.assertEqual(raised.exception.status_code, 429)
        self.session.rollback.assert_called_once()
        self.session.commit.assert_not_called()

    def test_database_failure_returns_503_and_rolls_back(self):
        self.session.execute.side_effect = RuntimeError("database unavailable")

        with self.assertRaises(HTTPException) as raised:
            reserve_anonymous_daily_task(self.session, self.identity)

        self.assertEqual(raised.exception.status_code, 503)
        self.session.rollback.assert_called_once()

    def test_missing_identity_returns_401(self):
        with self.assertRaises(HTTPException) as raised:
            reserve_anonymous_daily_task(self.session, "")

        self.assertEqual(raised.exception.status_code, 401)
        self.session.execute.assert_not_called()

    def test_invalid_daily_limit_fails_closed(self):
        with patch("security.anonymous_quota.FREE_POLICY") as policy:
            policy.daily_task_limit = 0

            with self.assertRaises(HTTPException) as raised:
                reserve_anonymous_daily_task(self.session, self.identity)

        self.assertEqual(raised.exception.status_code, 503)
        self.session.execute.assert_not_called()


if __name__ == "__main__":
    unittest.main()
