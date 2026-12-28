import json
import os
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from urllib.error import URLError, HTTPError

from fastapi import HTTPException


def verify_turnstile_token(token: str) -> None:
    secret = os.environ.get("TURNSTILE_SECRET_KEY", "").strip()
    if not secret:
        raise HTTPException(
            status_code=503,
            detail="Anonymous access protection is temporarily unavailable.",
        )

    request = Request(
        "https://challenges.cloudflare.com/turnstile/v0/siteverify",
        data=urlencode({"secret": secret, "response": token}).encode(),
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )

    try:
        with urlopen(request, timeout=5) as response:
            result = json.loads(response.read().decode("utf-8"))
    except (URLError, HTTPError, TimeoutError, OSError, ValueError):
        raise HTTPException(
            status_code=503,
            detail="Anonymous access protection is temporarily unavailable.",
        ) from None

    allowed_hostnames = {
        "iepdf.com",
        "www.iepdf.com",
        "localhost",
        "127.0.0.1",
        "iepdf-web-git-fix-pdf-to-word-la-d68544-rajkaran-7531s-projects.vercel.app",
    }
    allowed_hostnames.update(
        hostname.strip().lower()
        for hostname in os.environ.get("TURNSTILE_ALLOWED_HOSTNAMES", "").split(",")
        if hostname.strip()
    )

    if (
        not isinstance(result, dict)
        or result.get("success") is not True
        or result.get("action") != "anonymous_issue"
        or (result.get("hostname") or "").strip().lower() not in allowed_hostnames
    ):
        raise HTTPException(
            status_code=403,
            detail="Please complete the security check and try again.",
        )
