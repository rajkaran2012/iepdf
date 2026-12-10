import asyncio

from starlette.responses import Response

from security.origin_verification import OriginVerificationMiddleware


def run_request(monkeypatch, secret, supplied, path='/api/probe'):
    if secret is None:
        monkeypatch.delenv("CLOUDFLARE_ORIGIN_SECRET", raising=False)
    else:
        monkeypatch.setenv("CLOUDFLARE_ORIGIN_SECRET", secret)

    async def app(scope, receive, send):
        await Response("OK", status_code=200)(scope, receive, send)

    middleware = OriginVerificationMiddleware(app)
    messages = []

    scope = {
        "type": "http",
        "method": "GET",
        "path": path,
        "headers": [
            (b"host", b"api.iepdf.com"),
            (b"x-iepdf-origin-verify", supplied.encode()),
        ],
        "client": ("203.0.113.10", 12345),
        "server": ("api.iepdf.com", 443),
        "scheme": "https",
        "query_string": b"",
    }

    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message):
        messages.append(message)

    asyncio.run(middleware(scope, receive, send))
    return next(
        message["status"]
        for message in messages
        if message["type"] == "http.response.start"
    )


def test_missing_origin_secret_fails_closed(monkeypatch):
    assert run_request(monkeypatch, None, "") == 503


def test_invalid_origin_secret_is_rejected(monkeypatch):
    assert run_request(monkeypatch, "expected-secret", "wrong-secret") == 403


def test_valid_origin_secret_is_accepted(monkeypatch):
    assert run_request(monkeypatch, "expected-secret", "expected-secret") == 200



def test_root_health_endpoint_is_accessible_without_secret(monkeypatch):
    assert run_request(monkeypatch, None, "", path="/") == 200
