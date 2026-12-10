import unittest

from fastapi import HTTPException
from starlette.requests import Request

from routers.accounts import _anonymous_client_ip


class AnonymousClientIpTests(unittest.TestCase):
    def make_request(self, headers=None):
        headers = headers or []
        return Request({
            "type": "http",
            "method": "POST",
            "path": "/accounts/anonymous/issue",
            "headers": [
                (key.lower().encode(), value.encode())
                for key, value in headers
            ],
        })

    def test_valid_ipv4_is_accepted(self):
        request = self.make_request([
            ("CF-Connecting-IP", "203.0.113.25")
        ])
        self.assertEqual(_anonymous_client_ip(request), "203.0.113.25")

    def test_valid_ipv6_is_normalized(self):
        request = self.make_request([
            ("CF-Connecting-IP", "2001:0db8:0000:0000:0000:0000:0000:0001")
        ])
        self.assertEqual(_anonymous_client_ip(request), "2001:db8::1")

    def test_missing_header_fails_closed(self):
        request = self.make_request()
        with self.assertRaises(HTTPException) as raised:
            _anonymous_client_ip(request)
        self.assertEqual(raised.exception.status_code, 503)

    def test_malformed_header_fails_closed(self):
        request = self.make_request([
            ("CF-Connecting-IP", "not-an-ip-address")
        ])
        with self.assertRaises(HTTPException) as raised:
            _anonymous_client_ip(request)
        self.assertEqual(raised.exception.status_code, 503)

    def test_multiple_addresses_fail_closed(self):
        request = self.make_request([
            ("CF-Connecting-IP", "203.0.113.25, 198.51.100.10")
        ])
        with self.assertRaises(HTTPException) as raised:
            _anonymous_client_ip(request)
        self.assertEqual(raised.exception.status_code, 503)


if __name__ == "__main__":
    unittest.main()
