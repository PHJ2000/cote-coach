"""Deterministic shutdown interleavings, without running external tools."""

import io
import json
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from coach import http, store
from coach.service import Lab


class JobLifecycleTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        data = patch.object(store, "DATA", Path(temp.name))
        data.start()
        self.addCleanup(data.stop)
        self.lab = Lab(local_only=True)
        self.threads = []
        self.addCleanup(self.shutdown)

    def shutdown(self):
        self.lab.close()
        for thread in self.threads:
            thread.join(3)
            self.assertFalse(thread.is_alive())

    def start(self):
        ready = threading.Event()

        def work(progress, cancel):
            self.threads.append(threading.current_thread())
            ready.set()
            return cancel.wait(5)

        jid = self.lab.job("sample", "test", work)["job_id"]
        self.assertTrue(ready.wait(3))
        return jid

    def test_completion_during_close_still_signals_remaining_jobs_and_closes_both_tools(self):
        first, second = self.start(), self.start()
        self.lab.codex.rpc = Mock()
        self.lab.ide.rpc = Mock()
        cancel = self.lab.jobs[first]
        signal = cancel.set

        def finish_before_next_signal():
            signal()
            self.threads[0].join(3)
            self.assertFalse(self.threads[0].is_alive(), "shutdown must release the lifecycle lock")
            self.assertNotIn(first, self.lab.jobs)

        with patch.object(cancel, "set", finish_before_next_signal):
            self.lab.close()
        self.lab.close()
        self.threads[1].join(3)
        self.assertTrue(self.lab.get_job(second)["result"])
        self.assertFalse(self.lab.jobs)
        for tool in (self.lab.codex, self.lab.ide):
            tool.rpc.close.assert_called_once_with()

    def test_close_rejects_registration_without_leaving_a_queued_job_or_a_timer(self):
        self.lab.schedule({"id": "old", "deadline": store.now() + 60_000})
        timer = self.lab.timers["old"]
        self.lab.close()
        self.assertTrue(timer.finished.is_set())
        self.lab.schedule({"id": "late", "deadline": store.now() + 60_000})
        self.assertFalse(self.lab.timers)
        with self.assertRaises(ValueError):
            self.lab.job("sample", "test", Mock())
        with store.db() as con:
            self.assertEqual(con.execute("SELECT COUNT(*) FROM jobs").fetchone()[0], 0)

    def test_thread_creation_failure_releases_job_and_records_failure(self):
        with patch.object(threading.Thread, "start", side_effect=RuntimeError("no threads")):
            with self.assertRaisesRegex(RuntimeError, "no threads"):
                self.lab.job("sample", "test", Mock())
        self.assertFalse(self.lab.jobs)
        with store.db() as con:
            jid = con.execute("SELECT id FROM jobs").fetchone()[0]
        self.assertEqual(self.lab.get_job(jid)["status"], "failed")

    def test_http_cancel_distinguishes_live_completed_and_unknown_jobs(self):
        def request(jid):
            raw = json.dumps({"job_id": jid}).encode()
            handler = Mock(headers={"Content-Type": "application/json", "Content-Length": str(len(raw))},
                           rfile=io.BytesIO(raw))
            self.assertTrue(http.post(handler, self.lab, "/api/v2/cancel"))
            return handler.send.call_args.args

        jid = self.start()
        self.assertEqual(request(jid), (200, {"cancel_requested": True}))
        self.threads[0].join(3)
        self.assertEqual(request(jid), (200, {"cancel_requested": False}))
        self.assertEqual(request("missing")[0], 400)
