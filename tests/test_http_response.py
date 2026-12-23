"""연결이 닫힌 시점과 관계없이 요청마다 응답은 한 번만 시도한다."""

import io
import socket
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import Mock, patch

import server
from coach import http


class HttpResponseTest(unittest.TestCase):
    def test_client_can_leave_before_a_validation_error_is_sent(self):
        # 포트를 열지 않고 실제 Handler의 헤더 쓰기까지 실행한다.
        lab = Mock(local_only=True)
        lab.retry_list.side_effect = http.RetryError("INVALID_INPUT", "조회 실패")
        for request in ("GET /api/v2/retries", "POST /api/v2/events", "GET /dist/missing.js"):
            with self.subTest(request=request):
                peer, client = socket.socketpair()
                with peer, client, patch.object(server, "LAB", lab):
                    peer.settimeout(2)
                    client.sendall(f"{request} HTTP/1.0\r\nHost: localhost:8000\r\n\r\n".encode())
                    client.close()
                    server.Handler(peer, ("127.0.0.1", 0), SimpleNamespace(server_port=8000))
        lab.retry_list.assert_called_once_with()

    def test_static_response_can_be_cancelled_during_headers_or_body(self):
        with TemporaryDirectory() as directory, patch.object(http.st, "ROOT", Path(directory)):
            script = Path(directory, "static/dist/app.js")
            script.parent.mkdir(parents=True)
            script.write_bytes(b"fixture")
            for headers in (True, False):
                with self.subTest(headers=headers):
                    handler = Mock(headers={})
                    sender = handler.end_headers if headers else handler.wfile.write
                    sender.side_effect = ConnectionResetError()
                    self.assertTrue(http.get(handler, None, "/dist/app.js"))
                    sender.assert_called_once()
                    handler.send.assert_not_called()

    def test_cancelled_response_never_triggers_a_second_write(self):
        for error in (BrokenPipeError, ConnectionResetError):
            for ok in (False, True):
                with self.subTest(error=error, ok=ok):
                    handler = Mock(headers={})
                    handler.send.side_effect = error()
                    lab = Mock()
                    if not ok:
                        lab.retry_list.side_effect = ValueError("실패")
                    self.assertTrue(http.get(handler, lab, "/api/v2/retries"))
                    handler.send.assert_called_once()
                    self.assertEqual(handler.send.call_args.args[0], 200 if ok else 400)

    def test_retry_details_and_plain_error_limit_are_preserved(self):
        lab = Mock()
        lab.retry_list.side_effect = http.RetryError("PLAN_EXISTS", "열린 예약", plan_id="abc")
        handler = Mock(headers={})
        self.assertTrue(http.get(handler, lab, "/api/v2/retries"))
        handler.send.assert_called_once_with(400, {"error": "열린 예약", "code": "PLAN_EXISTS", "plan_id": "abc"})

        headers = {"Content-Type": "application/json", "Content-Length": "2"}
        handler = Mock(headers=headers, rfile=io.BytesIO(b"{}"))
        lab.retry_plan.side_effect = ValueError("가" * 1350)
        self.assertTrue(http.post(handler, lab, "/api/v2/retry-plan"))
        handler.send.assert_called_once_with(400, {"error": "가" * 1200})
