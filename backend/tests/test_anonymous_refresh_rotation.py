import unittest
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from security.anonymous_refresh import (
    _token_hash,
    rotate_refresh_session,
)


class AnonymousRefreshRotationTests(unittest.TestCase):
    def test_valid_rotation_consumes_old_token_and_preserves_session(self):
        identity = "11111111-1111-4111-8111-111111111111"
        session_id = "22222222-2222-4222-8222-222222222222"
        absolute_expiry = datetime.now(timezone.utc) + timedelta(days=200)

        record = SimpleNamespace(
            token_hash=_token_hash("old-token-id"),
            anonymous_id=identity,
            consumed_at=None,
            revoked_at=None,
            expires_at=datetime.now(timezone.utc) + timedelta(days=30),
            absolute_expires_at=absolute_expiry,
        )

        query_result = MagicMock()
        query_result.scalars.return_value = [record]

        session = MagicMock()
        session.execute.side_effect = [MagicMock(), query_result]

        claims = {
            "anonymous_id": identity,
            "session_id": session_id,
            "token_id": "old-token-id",
        }

        replacement_claims = {
            "token_id": "new-token-id",
            "expires_at": absolute_expiry,
        }

        with (
            patch(
                "security.anonymous_refresh.create_anonymous_refresh_token",
                return_value="replacement-token",
            ) as create_token,
            patch(
                "security.anonymous_refresh.decode_anonymous_refresh_claims",
                return_value=replacement_claims,
            ),
        ):
            result = rotate_refresh_session(session, claims)

        self.assertEqual(result, "replacement-token")
        self.assertIsNotNone(record.consumed_at)
        self.assertIsNone(record.revoked_at)
        create_token.assert_called_once_with(
            identity,
            session_id=session_id,
            absolute_expires_at=absolute_expiry,
        )
        session.add.assert_called_once()
        session.commit.assert_called_once()
        session.rollback.assert_not_called()


if __name__ == "__main__":
    unittest.main()
