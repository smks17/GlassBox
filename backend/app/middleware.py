import json

from app.config import get_settings

MAX_SNAPSHOT_REQUEST_BYTES = get_settings().max_snapshot_bytes * 4 // 3 + 65536


class RequestSizeLimitMiddleware:
    def __init__(
        self, app, max_snapshot_request_bytes: int = MAX_SNAPSHOT_REQUEST_BYTES
    ):
        self.application = app
        self.max_snapshot_request_bytes = max_snapshot_request_bytes

    async def __call__(self, scope, receive, send):
        path = scope.get("path", "")
        method = scope.get("method", "")
        snapshot_write = (
            method == "POST"
            and path == "/api/v1/sessions"
            or method == "PUT"
            and path.endswith("/snapshot")
        )
        if scope.get("type") != "http" or method not in {"POST", "PUT", "PATCH"}:
            await self.application(scope, receive, send)
            return
        limit = self.max_snapshot_request_bytes if snapshot_write else 16 * 1024

        headers = {key.lower(): value for key, value in scope.get("headers", [])}
        content_length = headers.get(b"content-length")
        if content_length:
            try:
                parsed_length = int(content_length)
                too_large = parsed_length < 0 or parsed_length > limit
            except ValueError:
                too_large = True
            if too_large:
                await self._send_too_large(send)
                return

        buffer = bytearray()
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            chunk = message.get("body", b"")
            if len(buffer) + len(chunk) > limit:
                await self._send_too_large(send)
                return
            if chunk:
                buffer.extend(chunk)
            if not message.get("more_body"):
                break

        body = bytes(buffer)
        del buffer

        async def receive_body():
            nonlocal body
            if body is None:
                return await receive()
            content, body = body, None
            return {"type": "http.request", "body": content, "more_body": False}

        await self.application(scope, receive_body, send)

    @staticmethod
    async def _send_too_large(send):
        body = json.dumps(
            {"detail": "Request exceeds the configured size limit"}
        ).encode()
        await send(
            {
                "type": "http.response.start",
                "status": 413,
                "headers": [
                    (b"content-type", b"application/json"),
                    (b"content-length", str(len(body)).encode()),
                ],
            }
        )
        await send({"type": "http.response.body", "body": body, "more_body": False})


async def prevent_account_response_caching(request, call_next):
    response = await call_next(request)
    if request.url.path.startswith("/api/v1/"):
        response.headers["Cache-Control"] = "no-store"
    return response
