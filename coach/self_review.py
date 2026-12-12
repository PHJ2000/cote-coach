"""Manual reflection stored separately from AI reports and prompts."""
from . import store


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
        session["self_review"] = {**values, "revision": revision + 1, "updated": store.now()}

    return store.mutate(session_id, save)["self_review"]
