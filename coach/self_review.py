"""Manual reflection stored separately from AI reports and prompts."""
from . import store


def _bookmarks(session, items):
    if not isinstance(items, list) or len(items) > 10:
        raise ValueError("복기 표시를 최대 10개까지 남길 수 있습니다.")
    if not items:
        return []
    with store.db() as con:
        last_event = con.execute(
            "SELECT MAX(ms) FROM events WHERE sid=? AND kind!='coach'", (session["id"],)
        ).fetchone()[0]
    end = max(1000, (session.get("ended") or session["started"]) - session["started"], last_event or 0)
    saved = []
    for item in items:
        if not isinstance(item, dict):
            raise ValueError("복기 표시 형식을 확인하세요.")
        pid, ms, label = (item.get(k) for k in ("pid", "ms", "label"))
        if not isinstance(pid, str) or pid not in session["codes"] or type(ms) is not int or not 0 <= ms <= end:
            raise ValueError("풀이에 포함된 문제와 시간을 선택하세요.")
        if not isinstance(label, str) or len(label) > 80 or not label.strip():
            raise ValueError("복기 표시 이름을 1~80자로 적어 주세요.")
        if any(m["pid"] == pid and m["ms"] == ms for m in saved):
            raise ValueError("이미 표시한 문제와 시간입니다.")
        saved.append(dict(pid=pid, ms=ms, label=label.strip()))
    return saved


def save_review(session_id, data):
    revision = data.get("revision")
    if type(revision) is not int or revision < 0:
        raise ValueError("복기 버전을 확인하세요.")
    values = {}
    for field in ("approach", "blocker", "next_action"):
        value = data.get(field)
        if not isinstance(value, str) or len(value) > 2000:
            raise ValueError("복기 항목별로 2,000자까지 작성하세요.")
        values[field] = value.strip()
    if not values["next_action"]:
        raise ValueError("다시 풀 때 해 볼 행동을 한 가지 적어 주세요.")

    def save(session):
        if session.get("status") != "completed":
            raise ValueError("연습 종료 후 복기를 저장하세요.")
        current = session.get("self_review", {})
        if current.get("revision", 0) != revision:
            raise ValueError("다른 화면에서 복기가 바뀌었습니다. 작성 내용을 복사한 뒤 기록을 다시 열어 주세요.")
        values["bookmarks"] = _bookmarks(session, data.get("bookmarks", current.get("bookmarks", [])))
        session["self_review"] = {**values, "revision": revision + 1, "updated": store.now()}

    return store.mutate(session_id, save)["self_review"]
