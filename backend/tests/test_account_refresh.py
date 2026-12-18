import hashlib
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock

from fastapi import HTTPException

from security.account_refresh import (
    create_account_refresh_session,
    rotate_account_refresh_session,
)


class AccountRefreshSessionTests(unittest.TestCase):
    def test_create_session_persists_only_token_hash(self):
        db = MagicMock()
        token, absolute_expiry = create_account_refresh_session(db, 42)

        row = db.add.call_args.args[0]
        self.assertEqual(row.user_id, 42)
        self.assertEqual(row.token_hash, hashlib.sha256(token.encode()).hexdigest())
        self.assertNotEqual(row.token_hash, token)
        self.assertLess(row.expires_at, row.absolute_expires_at)
        self.assertEqual(absolute_expiry, row.absolute_expires_at)
        db.commit.assert_called_once()

    def test_rotation_consumes_old_token_and_returns_replacement(self):
        db = MagicMock()
        token, absolute_expiry = create_account_refresh_session(db, 42)
        db.reset_mock()
        old_row = MagicMock(
            session_id=token.split(".", 1)[0],
            user_id=42,
            token_hash=hashlib.sha256(token.encode()).hexdigest(),
            expires_at=datetime.now(timezone.utc) + timedelta(days=2),
            absolute_expires_at=absolute_expiry,
            consumed_at=None,
            revoked_at=None,
        )
        result = MagicMock()
        result.scalars.return_value = [old_row]
        db.execute.side_effect = [MagicMock(), result]

        user_id, replacement, returned_expiry = rotate_account_refresh_session(db, token)

        self.assertEqual(user_id, 42)
        self.assertNotEqual(replacement, token)
        self.assertEqual(returned_expiry, absolute_expiry)
        self.assertIsNotNone(old_row.consumed_at)
        new_row = db.add.call_args.args[0]
        self.assertEqual(new_row.token_hash, hashlib.sha256(replacement.encode()).hexdigest())
        db.commit.assert_called_once()

    def test_parallel_refresh_overlap_is_retryable_without_revocation(self):
        db = MagicMock()
        token, absolute_expiry = create_account_refresh_session(db, 42)
        db.reset_mock()
        old_row = MagicMock(
            session_id=token.split(".", 1)[0],
            user_id=42,
            token_hash=hashlib.sha256(token.encode()).hexdigest(),
            expires_at=datetime.now(timezone.utc) + timedelta(days=2),
            absolute_expires_at=absolute_expiry,
            consumed_at=datetime.now(timezone.utc),
            revoked_at=None,
        )
        result = MagicMock()
        result.scalars.return_value = [old_row]
        db.execute.side_effect = [MagicMock(), result]

        with self.assertRaises(HTTPException) as raised:
            rotate_account_refresh_session(db, token)

        self.assertEqual(raised.exception.status_code, 409)
        self.assertIsNone(old_row.revoked_at)
        db.rollback.assert_called_once()
        db.commit.assert_not_called()

    def test_reuse_of_consumed_token_revokes_session(self):
        db = MagicMock()
        token, absolute_expiry = create_account_refresh_session(db, 42)
        db.reset_mock()
        old_row = MagicMock(
            session_id=token.split(".", 1)[0],
            user_id=42,
            token_hash=hashlib.sha256(token.encode()).hexdigest(),
            expires_at=datetime.now(timezone.utc) + timedelta(days=2),
            absolute_expires_at=absolute_expiry,
            consumed_at=datetime.now(timezone.utc) - timedelta(minutes=1),
            revoked_at=None,
        )
        result = MagicMock()
        result.scalars.return_value = [old_row]
        db.execute.side_effect = [MagicMock(), result]

        with self.assertRaises(HTTPException) as raised:
            rotate_account_refresh_session(db, token)

        self.assertEqual(raised.exception.status_code, 401)
        self.assertIsNotNone(old_row.revoked_at)
        db.commit.assert_called_once()


if __name__ == "__main__":
    unittest.main()
