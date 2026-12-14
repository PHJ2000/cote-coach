"""Local-only boundaries and manual review persistence on a temporary database."""
import json
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from coach import store
from coach.self_review import save_review
from coach.service import Lab


class LocalPracticeTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        data = patch.object(store, "DATA", Path(temp.name))
        data.start()
        self.addCleanup(data.stop)
        self.lab = Lab()
        self.addCleanup(self.lab.close)
        self.config = dict(problem_ids=["pair"], kind="single", mode="exam",
                           resources="none", duration=10, model="test", effort="high")
        self.form = dict(approach="보완값 집합", blocker="순서", next_action="중복 검증", revision=0)

    def start(self, local=True):
        return self.lab.new_session(dict(self.config, local_only=local))["id"]

    def test_only_boolean_accepted(self):
        for invalid in (1, "false", None):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                self.start(invalid)

    def test_persist_local_across_reopen_and_skip_gaps(self):
        sid = self.start()
        self.lab.record(sid, [dict(id="note1", kind="note", pid="pair", ms=0,
                                   payload={"text": "집합으로 충분하다"})])
        self.lab.finish(sid)
        restored = self.lab.view(sid)
        self.assertTrue(restored["local_only"])
        self.assertFalse(restored["media_expected"])
        self.assertEqual(restored["recording_gaps"], [])
        self.assertEqual((restored["model"], restored["effort"]), ("", ""))
        self.assertTrue(any(e["kind"] == "note" for e in restored["events"]))

    def test_reject_capture_and_model_calls(self):
        sid = self.start()
        calls = [
            lambda: self.lab.chat(sid, {"kind": "hint"}),
            lambda: self.lab.upload(sid, "voice", "d"*32, 0, 0, "audio/webm", b"test"),
            lambda: self.lab.frame(sid, 0),
            lambda: self.lab.transcribe(sid),
            lambda: self.lab.save_transcripts(sid, []),
            lambda: self.lab.record(sid, [dict(id="rec", kind="recording_start", ms=0)]),
        ]
        for i, call in enumerate(calls):
            with self.subTest(call=i), self.assertRaisesRegex(ValueError, "로컬"):
                call()
        self.lab.finish(sid)
        with self.assertRaisesRegex(ValueError, "로컬"):
            self.lab.chat(sid, {"kind":"analyze"})
        self.assertEqual(self.lab.media_groups(sid), [])

    def test_server_policy_overrides_client_for_new_and_existing_sessions(self):
        old = self.start(False)
        self.assertFalse(self.lab.view(old)["local_only"])
        self.lab.finish(old)
        self.lab.local_only = True
        self.assertTrue(self.lab.view(old)["local_only"])
        self.assertFalse(store.session(old)["local_only"])
        with self.assertRaisesRegex(ValueError, "로컬"):
            self.lab.chat(old, {"kind":"analyze"})
        with self.assertRaisesRegex(ValueError, "로컬"):
            self.lab.record(old, [dict(id="rec", kind="recording_start", ms=0)])
        self.assertTrue(store.session(self.start(False))["local_only"])

    def test_manual_review_is_private_and_exportable(self):
        sid = self.start(False)
        with self.assertRaises(ValueError):
            save_review(sid, self.form)
        self.lab.finish(sid)
        saved = save_review(sid, self.form)
        self.assertEqual(saved["revision"], 1)
        self.assertEqual(self.lab.view(sid)["self_review"], saved)
        self.assertEqual(self.lab.export_evidence(sid)["self_review"], saved)
        self.assertNotIn(self.form["approach"], json.dumps(self.lab.evidence(sid), ensure_ascii=False))
        dashboard = self.lab.dashboard()["sessions"][0]
        self.assertTrue(dashboard["self_reviewed"])
        self.assertNotIn("self_review", dashboard)

    def test_concurrent_edit_preserves_one_version(self):
        sid = self.start()
        self.lab.finish(sid)
        def attempt(action):
            try:
                save_review(sid, dict(self.form, next_action=action))
                return action
            except ValueError as exc:
                self.assertIn("다른 화면", str(exc))
        with ThreadPoolExecutor(2) as pool:
            results = list(pool.map(attempt, ["가", "나"]))
        saved = self.lab.view(sid)["self_review"]
        self.assertCountEqual(results, [None, saved["next_action"]])
        self.assertEqual(save_review(sid, dict(self.form, revision=1))["revision"], 2)

    def test_invalid_review_never_changes_session(self):
        sid = self.start()
        self.lab.finish(sid)
        for changes in ({"revision":False}, {"next_action":"\t "}, {"blocker":None}, {"approach":"x"*2001}):
            with self.subTest(field=next(iter(changes))), self.assertRaises(ValueError):
                save_review(sid, self.form | changes)
        self.assertNotIn("self_review", store.session(sid))

    def test_bookmarks_are_private_versioned_and_bounded(self):
        sid = self.start(False)
        self.lab.finish(sid)
        mark = dict(pid="pair", ms=0, label="표시 <검증> & 순서")
        form = self.form | dict(bookmarks=[mark])
        self.assertEqual(save_review(sid, form)["bookmarks"], [mark])
        kept = save_review(sid, self.form | dict(revision=1))
        self.assertEqual(kept["bookmarks"], [mark])
        self.assertNotIn(mark["label"], json.dumps(self.lab.evidence(sid), ensure_ascii=False))
        self.assertEqual(self.lab.export_evidence(sid)["self_review"], kept)
        for changes in (None, [None], [mark, mark], [mark]*11, [mark | dict(pid="unknown")],
                        [mark | dict(ms=True)], [mark | dict(ms=-1)], [mark | dict(ms=10**10)],
                        [mark | dict(label="  ")], [mark | dict(label="가"*81)]):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                save_review(sid, form | dict(revision=2, bookmarks=changes))
            self.assertEqual(self.lab.view(sid)["self_review"], kept)
        self.assertEqual(save_review(sid, form | dict(revision=2, bookmarks=[]))["bookmarks"], [])
