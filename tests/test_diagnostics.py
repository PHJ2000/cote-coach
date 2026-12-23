import unittest
from concurrent.futures import ThreadPoolExecutor
from threading import Event

from coach.ide import JavaIDE


class DiagnosticsTest(unittest.TestCase):
    def setUp(self):
        self.ide = JavaIDE(None, None)
        self.uri = "file:///session/A/Solution.java"
        self.ide.documents[self.uri] = 2

    def publish(self, items, **metadata):
        self.ide.event("textDocument/publishDiagnostics", {
            "uri": self.uri, "diagnostics": items, **metadata,
        })

    def test_no_response_is_not_a_clean_result(self):
        with self.assertRaisesRegex(ValueError, "Java 진단"):
            self.ide._wait_diagnostics(self.uri, 2, timeout=0)
        self.publish([])
        self.assertEqual(self.ide._wait_diagnostics(self.uri, 2), {"version": 2, "diagnostics": []})

    def test_old_response_cannot_clear_current_markers(self):
        self.publish([{"severity": 1}], version=2)
        self.publish([], version=1)
        result = self.ide._wait_diagnostics(self.uri, 2)
        self.assertEqual(result["diagnostics"], [{"severity": 1}])

    def test_waiting_does_not_hold_up_completion_and_new_edits(self):
        started = Event()

        def wait():
            with self.ide.diagnostics_ready:
                started.set()
                return self.ide._wait_diagnostics(self.uri, 2)

        with ThreadPoolExecutor(max_workers=1) as pool:
            result = pool.submit(wait)
            self.assertTrue(started.wait(1))
            with self.ide.lock, self.ide.diagnostics_ready:
                self.ide.documents[self.uri] = 3
                self.ide.diagnostics_ready.notify_all()
            self.assertIsNone(result.result(timeout=1))
