"""이전 연습의 문제와 조건을 확인하고 제출 결과를 판정한다. DB에 쓰지 않는다."""

import json
import unicodedata
from functools import lru_cache

from .problems import validate_problem


class RetryError(ValueError):
    """P4 can return ``exc.as_dict()`` with the existing HTTP 400 convention."""

    def __init__(self, code, error, **details):
        super().__init__(error)
        self.code = code
        self.details = details

    def as_dict(self):
        return {"error": str(self), "code": self.code, **self.details}


def _identifier(value):
    return (
        isinstance(value, str)
        and bool(value.strip())
        and len(value) <= 100
        and not any(unicodedata.category(c).startswith("C") for c in value)
    )


def _unavailable(cause):
    return RetryError(
        "SOURCE_UNAVAILABLE", "저장된 연습 자료를 확인할 수 없습니다.", cause=cause
    )


@lru_cache(maxsize=32)
def _validate_snapshot(raw):
    # Generated performance fixtures can contain 100,000 inputs. Validate an
    # identical snapshot once; any changed field gets a different cache key.
    problem = json.loads(raw)
    validate_problem(problem)
    # Import validation normalizes a copy. A saved snapshot must already have
    # the fields read directly by public_problem and the Java runner; otherwise
    # starting it can commit a session that cannot be viewed or graded.
    for test in problem["tests"]:
        if type(test.get("public")) is not bool:
            raise ValueError("저장된 테스트의 공개 여부가 필요합니다.")
        if "generate" in test and test["public"]:
            raise ValueError("생성형 테스트는 비공개여야 합니다.")
        if "time_limit_ms" in test and type(test["time_limit_ms"]) is not int:
            raise ValueError("저장된 테스트의 시간 제한을 확인하세요.")


def _problem(session, pid):
    matches = [
        p for p in session["problems"] if isinstance(p, dict) and p.get("id") == pid
    ]
    if len(matches) != 1:
        raise _unavailable("PROBLEM_MISSING")
    try:
        # Reuse the current runner's validator; discard its normalized copy/new id.
        _validate_snapshot(json.dumps(matches[0], ensure_ascii=False, sort_keys=True))
    except (ValueError, TypeError, KeyError, OverflowError):
        raise _unavailable("PROBLEM_CORRUPT") from None
    return matches[0]


def _defaults(session):
    if (
        not isinstance(session.get("mode"), str)
        or session["mode"] not in {"training", "exam"}
        or not isinstance(session.get("resources"), str)
        or session["resources"] not in {"none", "java-docs", "search"}
        or type(session.get("duration")) is not int
        or not 5 <= session["duration"] <= 300
    ):
        raise _unavailable("SETTINGS_CORRUPT")
    return {key: session[key] for key in ("mode", "duration", "resources")}


def classify_attempt(session, events, jobs, pid):
    """Return outcomes/eligibility without codes, reports, or elapsed-time maths.

    ``events`` should be ordered by (ms,rowid), or include integer ``rowid``.
    st.events already preserves submit arrival order and may omit rowid.
    ``result_basis`` is submit_events or legacy_runs. P4 merges Lab.metrics
    minutes/hints and the session conditions into comparison DTOs.
    """
    if (
        not isinstance(session, dict)
        or not _identifier(pid)
        or type(session.get("duration")) is not int
        or session["duration"] <= 0
        or not isinstance(session.get("runs"), list)
        or not isinstance(session.get("problems"), list)
        or not isinstance(session.get("status"), str)
        or session["status"] not in {"active", "completed"}
        or not isinstance(events, (list, tuple))
        or not isinstance(jobs, (list, tuple))
    ):
        raise _unavailable("ATTEMPT_CORRUPT")
    if not any(
        isinstance(p, dict) and p.get("id") == pid for p in session.get("problems", [])
    ):
        raise _unavailable("PROBLEM_MISSING")
    pending = False
    for job in jobs:
        if not isinstance(job, dict):
            raise _unavailable("JOB_CORRUPT")
        if job.get("kind") == "java":
            if not isinstance(job.get("status"), str):
                raise _unavailable("JOB_CORRUPT")
            if job.get("status") in {"queued", "running"}:
                pending = True
            elif job.get("status") not in {
                "completed",
                "failed",
                "cancelled",
                "canceled",
            }:
                raise _unavailable("JOB_CORRUPT")
    runs = {}
    legacy = []
    for index, run in enumerate(session["runs"]):
        if not isinstance(run, dict):
            raise _unavailable("RUN_CORRUPT")
        if run.get("pid") != pid or run.get("submit") is not True:
            continue
        if type(run.get("ms")) is not int or run["ms"] < 0:
            raise _unavailable("RUN_CORRUPT")
        rid = run.get("id")
        if rid is not None and not isinstance(rid, str):
            raise _unavailable("RUN_CORRUPT")
        if rid in runs:
            raise _unavailable("RUN_DUPLICATE")
        if isinstance(rid, str):
            runs[rid] = run
        legacy.append((run["ms"], index, rid, run))
    submits = []
    for index, event in enumerate(events):
        if not isinstance(event, dict):
            raise _unavailable("EVENT_CORRUPT")
        if event.get("pid") != pid or event.get("kind") != "submit":
            continue
        if (
            type(event.get("ms")) is not int
            or event["ms"] < 0
            or not isinstance(event.get("payload"), dict)
        ):
            raise _unavailable("EVENT_CORRUPT")
        rowid = event.get("rowid", index)
        if type(rowid) is not int:
            raise _unavailable("EVENT_CORRUPT")
        rid = event["payload"].get("run_id")
        submits.append(
            (event["ms"], rowid, rid, runs.get(rid) if isinstance(rid, str) else None)
        )
    basis = "submit_events" if submits else "legacy_runs"
    submissions = sorted(submits or legacy, key=lambda item: item[:2])
    deadline = session["duration"] * 60000
    on_time = [item for item in submissions if item[0] <= deadline]
    overtime = [item for item in submissions if item[0] > deadline]

    def outcome(items):
        if not items:
            return "not_submitted", None, None, None
        _, _, rid, run = items[-1]
        result = run.get("result") if run else None
        status = result.get("status") if isinstance(result, dict) else None
        if not isinstance(status, str):
            status = None
        classification = {
            "passed": "passed",
            "failed": "failed",
            "error": "grader_error",
        }.get(status, "ungraded")
        counts = [
            result.get(key) if isinstance(result, dict) else None
            for key in ("passed", "total")
        ]
        counts = [
            value if type(value) is int and value >= 0 else None for value in counts
        ]
        return classification, rid if isinstance(rid, str) else None, *counts

    result, rid, passed, total = outcome(on_time)
    overtime_result, _, _, _ = outcome(overtime)
    if session.get("status") != "completed":
        code = "SOURCE_ACTIVE"
    elif pending:
        code = "GRADING_PENDING"
    elif result == "passed":
        code = "NOT_ELIGIBLE"
    elif result in {"grader_error", "ungraded"}:
        code = "GRADE_UNAVAILABLE"
    else:
        code = None
    return {
        "outcome": result,
        "overtime_outcome": overtime_result,
        "run_id": rid,
        "passed": passed,
        "total": total,
        "result_basis": basis,
        "grading_pending": pending,
        "eligible": code is None,
        "code": code,
    }
