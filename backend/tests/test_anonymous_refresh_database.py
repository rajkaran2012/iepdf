import unittest
from unittest.mock import MagicMock

from fastapi import HTTPException
from sqlalchemy.exc import SQLAlchemyError

from security.anonymous_refresh import rotate_refresh_session


class AnonymousRefreshDatabaseFailureTests(unittest.TestCase):
    def test_database_failure_rolls_back_and_returns_503(self):
        session = MagicMock()
        session.execute.side_effect = SQLAlchemyError("database unavailable")

        claims = {
            "anonymous_id": "11111111-1111-4111-8111-111111111111",
            "session_id": "22222222-2222-4222-8222-222222222222",
            "token_id": "existing-token-id",
        }

        with self.assertRaises(HTTPException) as raised:
            rotate_refresh_session(session, claims)

        self.assertEqual(raised.exception.status_code, 503)
        session.rollback.assert_called_once()
        session.commit.assert_not_called()


if __name__ == "__main__":
    unittest.main()
