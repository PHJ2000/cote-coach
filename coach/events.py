"""세션 이벤트의 검증, 순서 판정과 저장. 화면 재생과 마감 코드는 같은 순서를 따른다."""

from __future__ import annotations

import json

from . import store as st
from .timing import MAX_SAFE_INTEGER, valid_offset

MEDIA = {"recording_start", "recording_stop", "recording_gap", "reconnect"}
KINDS = MEDIA | {
    "code",
    "focus",
    "blur",
    "switch",
    "paste",
    "cursor",
    "scroll",
    "note",
    "resource",
}


def code_version(con, sid, session, pid):
    if pid in session.get("code_versions", {}):
        return session["code_versions"][pid]
    # 버전 정보가 없는 이전 기록도 같은 시각이면 전송 순서가 가장 높은 코드를 쓴다.
    rows = con.execute(
        """SELECT ms, payload FROM events
           WHERE sid=? AND kind='code' AND pid=? AND ms=(
             SELECT MAX(ms) FROM events WHERE sid=? AND kind='code' AND pid=?
           ) ORDER BY rowid""",
        (sid, pid, sid, pid),
    ).fetchall()
    if not rows:
        return None
    order = max(st.code_order({"payload": json.loads(row["payload"])}) for row in rows)
    return [rows[0]["ms"], order]


def _check(event, session, local_only, now):
    if (
        not isinstance(event, dict)
        or not isinstance(event.get("id"), str)
        or len(event["id"]) > 100
        or not isinstance(event.get("kind"), str)
        or event["kind"] not in KINDS
    ):
        raise ValueError("이벤트 형식 오류")
    # 녹화처럼 문제와 무관한 이벤트는 pid가 빠지거나 null일 수 있다.
    if event.get("pid") is not None and not isinstance(event["pid"], str):
        raise ValueError("이벤트 문제 식별자 오류")
    if local_only and event["kind"] in MEDIA:
        raise ValueError("로컬 연습에는 녹화 이벤트를 등록할 수 없습니다.")
    if not valid_offset(session, event.get("ms"), now):
        raise ValueError("이벤트 시각 오류: 세션 경과 시간을 확인하세요.")
    seq = event.get("seq")
    if seq is not None and (type(seq) is not int or not 0 <= seq <= MAX_SAFE_INTEGER):
        raise ValueError("이벤트 순서 오류")
    payload = event.get("payload", {})
    if not isinstance(payload, dict) or len(st.dump(payload)) > 200000:
        raise ValueError("이벤트 크기 오류")
    return dict(payload)


def _record_code(con, sid, session, event, payload):
    pid = event.get("pid", "")
    if (
        not isinstance(pid, str)
        or pid not in session["codes"]
        or not isinstance(payload.get("code"), str)
        or len(payload["code"]) > 60000
    ):
        raise ValueError("코드 기록 오류")
    seq = event.get("seq")
    if seq is not None:
        payload["client_seq"] = seq
    if session["status"] != "active":
        payload["recovered_after_finish"] = True
        return False
    version = [event["ms"], -1 if seq is None else seq]
    current = code_version(con, sid, session, pid)
    if current is not None and version < current:
        payload["superseded_on_arrival"] = True
        return False
    session["codes"][pid] = payload["code"]
    session.setdefault("code_versions", {})[pid] = version
    return True


def save_batch(sid, events, *, local_only):
    """세션을 한 번 읽고 새 코드만 반영한다. 잘못된 항목 이전의 정상 기록은 유지한다."""
    invalid = None
    changed = False
    with st.db(True) as con:
        row = con.execute("SELECT state FROM sessions WHERE id=?", (sid,)).fetchone()
        if not row:
            raise ValueError("연습 세션을 찾지 못했습니다.")
        session = json.loads(row["state"])
        local_only = local_only or session.get("local_only")
        now = st.now()
        for event in events:
            try:
                payload = _check(event, session, local_only, now)
                if con.execute(
                    "SELECT 1 FROM events WHERE sid=? AND id=?", (sid, event["id"])
                ).fetchone():
                    continue
                if event["kind"] == "code" and _record_code(
                    con, sid, session, event, payload
                ):
                    changed = True
            except ValueError as exc:
                # 기존 API는 첫 오류에서 멈추고 그 앞의 이벤트는 재전송해도 중복되지 않는다.
                invalid = exc
                break
            con.execute(
                "INSERT INTO events VALUES (?,?,?,?,?,?)",
                (
                    sid,
                    event["id"],
                    event["ms"],
                    event["kind"],
                    event.get("pid", ""),
                    st.dump(payload),
                ),
            )
        if changed:
            con.execute(
                "UPDATE sessions SET state=? WHERE id=?", (st.dump(session), sid)
            )
    if invalid is not None:
        raise invalid
    return {"saved": len(events), "now": st.now()}
