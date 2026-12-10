import unittest
from unittest.mock import MagicMock, patch

from fastapi import HTTPException

from security.anonymous_refresh import rotate_refresh_session


class AnonymousRefreshSessionTests(unittest.TestCase):
    def test_missing_session_rolls_back_transaction(self):
        session = MagicMock()
        empty_result = MagicMock()
        empty_result.scalars.return_value = []
        session.execute.side_effect = [MagicMock(), empty_result]

        claims = {
            "anonymous_id": "11111111-1111-4111-8111-111111111111",
            "session_id": "22222222-2222-4222-8222-222222222222",
            "token_id": "missing-token",
        }

        with self.assertRaises(HTTPException) as raised:
            rotate_refresh_session(session, claims)

        self.assertEqual(raised.exception.status_code, 401)
        session.rollback.assert_called_once()
        session.commit.assert_not_called()


if __name__ == "__main__":
    unittest.main()
