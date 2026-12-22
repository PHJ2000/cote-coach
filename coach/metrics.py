"""풀이 시간과 첫 시도 집계, 최근 풀이를 기준으로 한 복습 추천."""

import json
import statistics
from collections import Counter, defaultdict

from . import store as st
from .problems import public_problem


def session_metrics(session):
    # 재생할 소스 코드는 불러오지 않고 문제 전환과 첫 수정 시각만 읽는다.
    with st.db() as con:
        events = con.execute(
            """SELECT ms,kind,pid,CASE WHEN kind='switch' THEN payload END AS target
               FROM events WHERE sid=? AND kind IN ('switch','code') ORDER BY ms,rowid""",
            (session["id"],),
        )
        end = max(0, (session["ended"] or st.now()) - session["started"])
        spent = {p["id"]: 0 for p in session["problems"]}
        current = session["problems"][0]["id"]
        last = 0
        edits = {}
        for event in events:
            if event["kind"] == "code":
                edits.setdefault(event["pid"], event["ms"])
                continue
            target = json.loads(event["target"]).get("to")
            if isinstance(target, str) and target in spent:
                at = min(end, event["ms"])
                spent[current] += max(0, at - last)
                last, current = at, target
        spent[current] += max(0, end - last)

    runs = defaultdict(list)
    for entry in session["runs"]:
        runs[entry["pid"]].append(entry)
    hints = Counter(m.get("pid") for m in session["messages"] if m["kind"] == "hint")
    result = []
    for problem in session["problems"]:
        pid = problem["id"]
        attempts = runs[pid]
        submissions = [r for r in attempts if r["submit"] and not r["overtime"]]
        submissions.sort(key=lambda r: r["ms"])
        passed = bool(submissions and submissions[-1]["result"]["status"] == "passed")
        result.append(
            {
                "pid": pid,
                "title": problem["title"],
                "level": problem["level"],
                "minutes": round(spent[pid] / 60000, 1),
                "first_edit_ms": edits.get(pid),
                "first_run_ms": attempts[0]["ms"] if attempts else None,
                "runs": len(attempts),
                "hints": hints[pid],
                "passed_in_time": passed,
                "independent": passed and not hints[pid],
            }
        )
    return result


def _recommendations(problems, tags, latest, now):
    recommendations = []
    for p in problems:
        weak = sum(tags.get(t, 0) for t in p["tags"])
        reason = "Lv.1 기본기 확인" if p["level"] == 1 else "Lv.2 접근법 연습"
        score = weak * 5 + (2 if p["level"] == 2 else 1)
        if weak:
            reason = (
                "복기에서 확인한 "
                + ", ".join(t for t in p["tags"] if tags.get(t))
                + " 연습"
            )
        if p["id"] in latest:
            s = latest[p["id"]]
            passed = any(
                r["pid"] == p["id"]
                and r["submit"]
                and r["result"]["status"] == "passed"
                for r in s["runs"]
            )
            days = (now - s["ended"]) / 86400000
            if days >= (3 if passed else 1):
                score += 4
                reason = (
                    "간격을 두고 다시 풀 문제 · "
                    + ("3일" if passed else "1일")
                    + " 이상 경과"
                )
            else:
                score -= 8
                reason = "최근에 푼 문제 · 새 문제와 함께 비교하세요"
        recommendations.append(
            {"problem": public_problem(p), "score": score, "reason": reason}
        )
    recommendations.sort(key=lambda x: -x["score"])
    return recommendations


def _cohorts(seen):
    cohorts = []
    for level in range(6):
        g = [v for v in seen.values() if v["level"] == level]
        if g:
            cohorts.append(
                {
                    "level": level,
                    "count": len(g),
                    "independent_rate": round(
                        100 * sum(v["independent"] for v in g) / len(g)
                    ),
                    "median_minutes": round(
                        statistics.median(v["minutes"] for v in g), 1
                    ),
                    "average_hints": round(statistics.mean(v["hints"] for v in g), 1),
                }
            )
    return cohorts


def dashboard(sessions, problems, metrics):
    tags = {}
    reports = []
    completed = []
    for session in sessions:
        report = session.get("report")
        if report:
            reports.append(
                {"id": session["id"], "title": session["title"], "report": report}
            )
            for item in report.get("weaknesses", []):
                tags[item["tag"]] = tags.get(item["tag"], 0) + 1
        if session["status"] == "completed":
            completed.append(session)

    # 목록은 최신순이다. 첫 시도만 지표에 포함하고 추천에는 가장 최근 기록을 쓴다.
    seen = {}
    latest = {}
    for session in reversed(completed):
        ids = [p["id"] for p in session["problems"]]
        for pid in ids:
            latest[pid] = session
        if all(pid in seen for pid in ids):
            continue
        for metric in metrics(session):
            seen.setdefault(metric["pid"], metric)
    recommendations = _recommendations(problems, tags, latest, st.now())
    cohorts = _cohorts(seen)
    history = [
        {
            k: s.get(k)
            for k in [
                "id",
                "title",
                "started",
                "ended",
                "status",
                "mode",
                "kind",
                "duration",
                "resources",
                "report",
                "model",
                "effort",
            ]
        }
        | {
            "problem_count": len(s["problems"]),
            "runs": len(s["runs"]),
            "local_only": s.get("local_only", False),
            "self_reviewed": bool(s.get("self_review")),
        }
        for s in sessions
    ]
    return {
        "cohorts": cohorts,
        "sessions": history,
        "problems": [public_problem(p) for p in problems],
        "recommendations": recommendations,
        "weaknesses": tags,
        "reports": reports[:5],
        "stats": {
            "sessions": len(completed),
            "problems": len(seen),
            "independent": sum(v["independent"] for v in seen.values()),
            "days": len({s["started"] // 86400000 for s in completed}),
        },
    }
