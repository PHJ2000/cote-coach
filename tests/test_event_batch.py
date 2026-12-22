"""세션 저장 묶음과 첫 시도 통계에 대한 회귀 검사."""

import concurrent.futures
import copy
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from coach import store as st
from coach.service import Lab


class EventBatchTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        old = st.DATA
        self.addCleanup(setattr, st, "DATA", old)
        st.DATA = Path(folder.name)
        self.lab = Lab(local_only=True)
        self.addCleanup(self.lab.close)
        self.settings = {
            "problem_ids": ["pair"],
            "mode": "training",
            "kind": "single",
            "duration": 30,
            "resources": "none",
        }
        self.sid = self.lab.new_session(self.settings)["id"]

    @staticmethod
    def code(i, ms=500):
        return {
            "kind": "code",
            "id": f"code-{i}",
            "ms": ms,
            "pid": "pair",
            "seq": i,
            "payload": {"code": f"// {i}"},
        }

    def test_single_write_for_200_out_of_order_events_and_retries(self):
        batch = [self.code(i) for i in reversed(range(200))]
        original = copy.deepcopy(batch)
        with patch.object(st, "db", wraps=st.db) as tracked:
            self.lab.record(self.sid, batch)
        writes = [c for c in tracked.call_args_list if c.args == (True,)]
        self.assertEqual(len(writes), 1)
        self.lab.record(self.sid, batch)
        self.assertEqual(batch, original)
        saved = st.session(self.sid)
        self.assertEqual(saved["codes"]["pair"], "// 199")
        self.assertEqual(saved["code_versions"]["pair"], [500, 199])
        edits = [row for row in st.events(self.sid) if row["kind"] == "code"]
        self.assertEqual(len(edits), 200)
        self.assertEqual(edits[-1]["payload"]["code"], "// 199")
        self.assertTrue(edits[0]["payload"]["superseded_on_arrival"])

    def test_bad_event_preserves_valid_prefix_and_retry_is_idempotent(self):
        events = [self.code(1), self.code(2), self.code(3)]
        events[1]["seq"] = 2**53
        with self.assertRaisesRegex(ValueError, "순서"):
            self.lab.record(self.sid, events)
        self.assertEqual(st.session(self.sid)["codes"]["pair"], "// 1")
        self.assertEqual(
            [e["id"] for e in st.events(self.sid) if e["kind"] == "code"], ["code-1"]
        )
        events[1]["seq"] = 2
        self.lab.record(self.sid, events)
        self.assertEqual(st.session(self.sid)["codes"]["pair"], "// 3")
        self.assertEqual(
            len([e for e in st.events(self.sid) if e["kind"] == "code"]), 3
        )

    def test_invalid_problem_cannot_roll_back_previous_events_or_break_dashboard(self):
        events = [
            self.code(1),
            {"kind": "focus", "id": "page", "pid": None, "ms": 501},
            {"kind": "switch", "id": "skip", "ms": 502, "payload": {"to": ["pair"]}},
            {"kind": "note", "id": "bad", "pid": ["pair"], "ms": 503},
        ]
        with self.assertRaisesRegex(ValueError, "식별자"):
            self.lab.record(self.sid, events)
        self.assertEqual(st.session(self.sid)["codes"]["pair"], "// 1")
        self.assertEqual(
            self.lab.metrics(st.session(self.sid))[0]["first_edit_ms"], 500
        )
        ids = {row["id"] for row in st.events(self.sid)}
        self.assertTrue({"page", "skip"}.issubset(ids))
        self.assertNotIn("bad", ids)

    def test_overlapping_tabs_keep_latest_and_late_recovery_keeps_finished_code(self):
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            results = list(
                pool.map(
                    lambda start: self.lab.record(
                        self.sid, [self.code(i) for i in range(start, start + 50)]
                    ),
                    [25, 0, 75, 50],
                )
            )
        self.assertEqual([r["saved"] for r in results], [50] * 4)
        self.lab.finish(self.sid)
        self.lab.record(self.sid, [self.code(125), self.code(126)])
        self.assertEqual(st.session(self.sid)["codes"]["pair"], "// 124")
        edits = [e for e in st.events(self.sid) if e["kind"] == "code"]
        self.assertEqual(len(edits), 127)
        self.assertTrue(all(e["payload"]["recovered_after_finish"] for e in edits[-2:]))

    def test_cohort_uses_first_attempt_and_recommendations_use_latest(self):
        clock = 1700000000000
        st.mutate(
            self.sid,
            lambda s: s.update(
                started=clock - 5 * 86400000,
                ended=clock - 5 * 86400000 + 60000,
                status="completed",
            ),
        )
        later = self.lab.new_session(self.settings)["id"]
        st.mutate(
            later,
            lambda s: s.update(
                started=clock - 300000,
                ended=clock,
                status="completed",
                runs=[
                    {
                        "pid": "pair",
                        "submit": True,
                        "ms": 1,
                        "overtime": False,
                        "result": {"status": "passed"},
                    }
                ],
            ),
        )
        # 타임스탬프 정렬은 세션 JSON이 아닌 별도의 생성 시각을 사용한다.
        with st.db(True) as con:
            con.execute("UPDATE sessions SET created=1 WHERE id=?", (self.sid,))
            con.execute("UPDATE sessions SET created=2 WHERE id=?", (later,))
        with (
            patch.object(st, "now", return_value=clock),
            patch.object(self.lab, "metrics", wraps=self.lab.metrics) as read,
        ):
            data = self.lab.dashboard()
        self.assertEqual(read.call_count, 1)
        self.assertEqual(data["stats"]["problems"], 1)
        self.assertEqual(data["cohorts"][0]["independent_rate"], 0)
        self.assertEqual(data["cohorts"][0]["median_minutes"], 1)
        reason = next(
            e["reason"] for e in data["recommendations"] if e["problem"]["id"] == "pair"
        )
        self.assertIn("최근에", reason)
