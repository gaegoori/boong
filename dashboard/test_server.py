"""Exercise the browser relay against an in-memory stand-in, never SSH."""

import http.client
import json
import os
import threading
import time
import unittest
import uuid
from types import SimpleNamespace
from unittest.mock import patch

import server


class DashboardTest(unittest.TestCase):
    def setUp(self):
        srv = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        port = srv.server_port
        self.origin = f"http://127.0.0.1:{port}"
        self.client = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
        self.frame = dict(
            nonce="test", tick=3, issues=[], active=False, ready=True, stopped=False
        )
        rd, wr = os.pipe()
        self.read = rd
        os.set_blocking(rd, False)
        pipe = os.fdopen(wr, "wb")
        fake = SimpleNamespace(poll=lambda: None, stdin=pipe)
        context = patch.multiple(
            server,
            args=SimpleNamespace(port=port),
            proc=fake,
            latest=(time.monotonic(), self.frame),
            create=True,
        )
        context.start()
        self.addCleanup(context.stop)
        self.addCleanup(os.close, rd)
        self.addCleanup(pipe.close)
        threading.Thread(target=srv.serve_forever, args=(0.02,), daemon=True).start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        self.addCleanup(self.client.close)

    def command(self, action, origin=None):
        body = json.dumps(dict(action=action, id=str(uuid.uuid4()), nonce="test"))
        self.client.request(
            "POST",
            "/command",
            body,
            {"Origin": origin or self.origin, "X-Boong-Token": server.token},
        )
        res = self.client.getresponse()
        res.read()
        return res.status

    def test_ready_start(self):
        self.assertEqual(self.command("start"), 202)
        self.assertEqual(json.loads(os.read(self.read, 1024))["action"], "start")

    def test_blocked_start_still_accepts_stop(self):
        self.frame["issues"] = ["LiDAR"]
        self.assertEqual(self.command("start"), 409)
        self.assertEqual(self.command("stop"), 202)
        self.assertEqual(json.loads(os.read(self.read, 1024))["action"], "stop")

    def test_stale_telemetry(self):
        server.latest = (time.monotonic() - 2, self.frame)
        self.assertEqual(self.command("start"), 409)
        self.client.request("GET", "/state")
        response = json.loads(self.client.getresponse().read())
        self.assertEqual(response["status"], "stale")
        self.assertIsNone(response["frame"])

    def test_wrong_origin_or_invalid_action(self):
        self.assertEqual(self.command("start", "https://example.org"), 403)
        self.assertEqual(self.command("other"), 400)
        with self.assertRaises(BlockingIOError):
            os.read(self.read, 1024)
