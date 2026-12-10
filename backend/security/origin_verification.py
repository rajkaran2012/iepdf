import hmac
import os

from starlette.responses import JSONResponse


class OriginVerificationMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        # Keep the existing non-sensitive root health endpoint accessible.
        if scope.get("path") == "/":
            await self.app(scope, receive, send)
            return

        client = scope.get("client")
        client_host = client[0] if client else None

        if client_host in {"127.0.0.1", "::1", "testclient"}:
            await self.app(scope, receive, send)
            return

        secret = os.environ.get("CLOUDFLARE_ORIGIN_SECRET", "").strip()

        if not secret:
            response = JSONResponse(
                status_code=503,
                content={"detail": "Origin verification is temporarily unavailable."},
            )
            await response(scope, receive, send)
            return

        headers = {
            key.lower(): value
            for key, value in scope.get("headers", [])
        }
        supplied = headers.get(
            b"x-iepdf-origin-verify", b""
        ).decode("latin-1")

        if not hmac.compare_digest(supplied, secret):
            response = JSONResponse(
                status_code=403,
                content={"detail": "Request origin could not be verified."},
            )
            await response(scope, receive, send)
            return

        await self.app(scope, receive, send)
