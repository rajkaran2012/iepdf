import unittest
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock

from fastapi import HTTPException

from security.anonymous_refresh import (
    _token_hash,
    rotate_refresh_session,
)


class AnonymousRefreshReplayTests(unittest.TestCase):
    def test_replayed_token_revokes_entire_session(self):
        identity = "11111111-1111-4111-8111-111111111111"
        session_id = "22222222-2222-4222-8222-222222222222"
        now = datetime.now(timezone.utc)

        record = SimpleNamespace(
            token_hash=_token_hash("previous-token-id"),
            anonymous_id=identity,
            consumed_at=now - timedelta(minutes=1),
            revoked_at=None,
            expires_at=now + timedelta(days=30),
            absolute_expires_at=now + timedelta(days=365),
        )

        query_result = MagicMock()
        query_result.scalars.return_value = [record]

        session = MagicMock()
        session.execute.side_effect = [MagicMock(), query_result]

        claims = {
            "anonymous_id": identity,
            "session_id": session_id,
            "token_id": "previous-token-id",
        }

        with self.assertRaises(HTTPException) as raised:
            rotate_refresh_session(session, claims)

        self.assertEqual(raised.exception.status_code, 401)
        self.assertIsNotNone(record.revoked_at)
        session.commit.assert_called_once()
        session.rollback.assert_not_called()


if __name__ == "__main__":
    unittest.main()
