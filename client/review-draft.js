import { $, confirmBox, fmt } from './ui.js';
import { reviewEnd } from './review.js';

const fields = ['approach', 'blocker', 'next_action'];
const cloneMarks = (marks) => marks.map(({ pid, ms, label }) => ({ pid, ms, label }));

// Only keep the three reflection fields and the time markers. Never serialize a
// whole session, form, or API response into the browser.
export function reflection(values, bookmarks) {
  return {
    ...Object.fromEntries(fields.map((key) => [key, values[key]])),
    bookmarks: cloneMarks(bookmarks),
  };
}

export function readDraft(session, raw) {
  if (raw.length > 65536) throw Error();
  const data = JSON.parse(raw);
  const problems = new Set(session.problems.map((p) => p.id));
  const end = reviewEnd(session);
  if (
    data?.sid !== session.id ||
    !Number.isSafeInteger(data.revision) ||
    data.revision < 0 ||
    !Number.isSafeInteger(data.at) ||
    data.at < 0 ||
    data.at > 8.64e15 ||
    !fields.every((key) => typeof data[key] === 'string' && data[key].length <= 2000) ||
    !Array.isArray(data.bookmarks) ||
    data.bookmarks.length > 10
  )
    throw Error();
  const times = new Set();
  for (const { pid, ms, label } of data.bookmarks) {
    const id = JSON.stringify([pid, ms]);
    if (
      !problems.has(pid) ||
      !Number.isSafeInteger(ms) ||
      ms < 0 ||
      ms > end ||
      times.has(id) ||
      typeof label !== 'string' ||
      label.length > 80
    )
      throw Error();
    times.add(id);
  }
  return { at: data.at, revision: data.revision, value: reflection(data, data.bookmarks) };
}

export const draftControls = `<section class="draft-box" aria-label="이 탭의 복기 초안">
  <div class="row-gap">
    <button type="button" class="btn sm" id="hold-draft">이 탭에 임시 저장</button>
    <button type="button" class="btn sm" id="resume-draft" hidden>불러오기</button>
    <button type="button" class="btn sm ghost" id="drop-draft" hidden>초안 삭제</button>
  </div>
  <p id="draft-state" role="status" class="fine">직접 누르면 이 탭의 임시 저장소에 메모와 시간 표시가 평문으로 남아요. 탭을 닫으면 사라질 수 있어요.</p>
  <details id="draft-copy" hidden><summary>임시 저장 내용 보기</summary><pre></pre></details>
</section>`;

export function bindDraft(session, form, marks, revision, values) {
  const key = 'practice-review-v1:' + session.id;
  const status = $('#draft-state', form);
  const save = $('#hold-draft', form),
    resume = $('#resume-draft', form),
    drop = $('#drop-draft', form);
  const details = $('#draft-copy', form),
    preview = $('pre', details);
  let raw = null,
    draft = null;

  function update() {
    const stale = draft && draft.revision !== revision();
    resume.hidden = !draft || stale;
    drop.hidden = raw === null;
    details.hidden = !draft;
    preview.textContent = '';
    save.textContent = raw === null ? '이 탭에 임시 저장' : '초안 갱신';
    if (!draft) {
      if (raw !== null) status.textContent = '기존 초안을 읽지 못했어요. 직접 복기는 계속 사용할 수 있어요.';
      return;
    }
    const when = new Date(draft.at).toLocaleString('ko-KR');
    status.textContent = stale
      ? `${when} 초안 · 저장된 복기가 바뀌었어요. 초안 내용을 펼쳐 필요한 부분만 옮겨 주세요.`
      : `${when} 임시 저장 · 같은 내용으로 복기를 저장하면 초안을 지워요.`;
    const { approach, blocker, next_action, bookmarks } = draft.value;
    const bullets = bookmarks.map(
      ({ pid, ms, label }) =>
        `${fmt(ms)} · ${session.problems.find((p) => p.id === pid)?.title || pid} · ${label}`,
    );
    preview.textContent = [
      '접근',
      approach || '—',
      '',
      '막힌 점',
      blocker || '—',
      '',
      '다음 행동',
      next_action || '—',
      '',
      ...bullets,
    ].join('\n');
  }

  function clear(message) {
    try {
      sessionStorage.removeItem(key);
      raw = null;
      draft = null;
      details.open = false;
      update();
      status.textContent = message;
    } catch {
      status.textContent = '이 탭의 임시 저장 내용을 지울 수 없어요. 브라우저 저장소를 확인하세요.';
    }
  }
  try {
    raw = sessionStorage.getItem(key);
    if (raw !== null) {
      try {
        draft = readDraft(session, raw);
      } catch {
        draft = null;
      }
      update();
    }
  } catch {
    status.textContent = '이 탭에서 임시 저장소를 사용할 수 없어요. 아래 복기 저장은 사용할 수 있어요.';
    save.disabled = true;
  }

  save.onclick = async () => {
    if (
      raw !== null &&
      !(await confirmBox({
        title: '기존 초안을 갱신할까요?',
        body: '이 탭에 임시 저장한 메모와 시간 표시가 지금 입력한 내용으로 바뀝니다.',
        ok: '초안 갱신',
      }))
    )
      return;
    if (!form.isConnected) return;
    try {
      const text = JSON.stringify({ sid: session.id, revision: revision(), at: Date.now(), ...values() });
      const next = readDraft(session, text);
      sessionStorage.setItem(key, text);
      raw = text;
      draft = next;
      update();
    } catch {
      status.textContent = '임시 저장에 실패했어요. 기존 초안과 입력한 내용을 유지합니다.';
    }
  };
  resume.onclick = async () => {
    const chosen = draft;
    if (!chosen) return;
    if (
      form.dataset.dirty === 'true' &&
      !(await confirmBox({
        title: '임시 저장한 내용으로 바꿀까요?',
        body: '지금 입력한 메모와 시간 표시가 초안으로 바뀝니다. 실제 복기는 저장 버튼을 눌러야 바뀌어요.',
        ok: '불러오기',
      }))
    )
      return;
    if (!form.isConnected || chosen !== draft || chosen.revision !== revision()) return;
    for (const key of fields) form.elements.namedItem(key).value = chosen.value[key];
    marks.replace(cloneMarks(chosen.value.bookmarks));
    form.dispatchEvent(new Event('input'));
    status.textContent = '초안을 불러왔어요. 내용을 확인하고 복기 저장을 눌러 주세요.';
  };
  drop.onclick = async () => {
    if (
      await confirmBox({
        title: '이 탭의 초안을 삭제할까요?',
        body: '입력칸과 이미 저장한 복기는 그대로 둡니다.',
        ok: '초안 삭제',
      })
    ) {
      clear('이 탭의 초안을 삭제했어요.');
      save.focus();
    }
  };

  return (submitted, base) => {
    if (!draft) return;
    if (draft.revision === base && JSON.stringify(draft.value) === JSON.stringify(submitted))
      clear('복기에 반영한 초안을 이 탭에서 지웠어요.');
    else update();
  };
}
