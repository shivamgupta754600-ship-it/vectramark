"""Security hardening middleware for VectraMark API.

Adds HTTP security headers on every response and enforces a maximum
request body size to guard against denial-of-service via large payloads.
"""

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse, Response

# Hard limit: 1 MB for all request bodies.
# Backtest/risk payloads are tiny JSON objects — there is no legitimate reason
# for a client to send more than this.
MAX_BODY_BYTES = 1_048_576  # 1 MB


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    """Attach defensive HTTP headers to every outgoing response."""

    async def dispatch(self, request: Request, call_next) -> Response:
        response = await call_next(request)

        # Prevent browsers from MIME-sniffing a response away from the declared
        # Content-Type (e.g. a JSON payload being executed as a script).
        response.headers["X-Content-Type-Options"] = "nosniff"

        # Refuse to render the app inside an <iframe> — eliminates clickjacking.
        response.headers["X-Frame-Options"] = "DENY"

        # Legacy XSS filter kept for older browsers.
        response.headers["X-XSS-Protection"] = "1; mode=block"

        # Only send the origin when navigating to the same site; never send the
        # full URL in the Referer header to external sites.
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"

        # Disable browser features the app does not use.
        response.headers["Permissions-Policy"] = (
            "camera=(), microphone=(), geolocation=(), payment=()"
        )

        # Basic Content-Security-Policy: the API serves JSON, not HTML pages.
        # The dashboard HTML is served by the same origin so self is correct.
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; "
            "script-src 'self' 'unsafe-inline'; "   # Vite inlines small scripts
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
            "font-src 'self' https://fonts.gstatic.com; "
            "img-src 'self' data:; "
            "connect-src 'self'; "
            "frame-ancestors 'none'"
        )

        return response


class BodySizeLimitMiddleware(BaseHTTPMiddleware):
    """Reject request bodies that exceed MAX_BODY_BYTES.

    Without this guard, a client can send an arbitrarily large JSON body and
    keep the server busy parsing it (slow-loris / memory exhaustion).
    """

    async def dispatch(self, request: Request, call_next) -> Response:
        content_length = request.headers.get("content-length")
        if content_length is not None:
            try:
                length = int(content_length)
            except ValueError:
                return JSONResponse(
                    status_code=400,
                    content={"detail": "Invalid Content-Length header."},
                )
            if length > MAX_BODY_BYTES:
                return JSONResponse(
                    status_code=413,
                    content={"detail": "Request body too large."},
                )

        # Also guard chunked / streaming bodies that omit Content-Length.
        body = b""
        async for chunk in request.stream():
            body += chunk
            if len(body) > MAX_BODY_BYTES:
                return JSONResponse(
                    status_code=413,
                    content={"detail": "Request body too large."},
                )

        # Re-attach the body so downstream handlers can read it normally.
        async def receive():
            return {"type": "http.request", "body": body, "more_body": False}

        request._receive = receive  # type: ignore[attr-defined]
        return await call_next(request)
