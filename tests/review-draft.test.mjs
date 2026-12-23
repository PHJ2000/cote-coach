import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readDraft, reflection } from '../client/review-draft.js';

const session = { id: 'practice', started: 500, ended: 1500, events: [], problems: [{ id: 'a' }] };
const bookmark = { pid: 'a', ms: 1000, label: '문제 다시 보기' };
const saved = {
  sid: session.id,
  at: 1,
  revision: 2,
  approach: 'A',
  blocker: 'B',
  next_action: 'C',
  bookmarks: [bookmark],
};

test('복기 초안은 세 필드와 위치만 복사하고 이후 편집과 코드는 제외한다', () => {
  const live = { ...bookmark, code: 'omit code' };
  const copy = reflection({ ...saved, messages: ['omit conversation'] }, [live]);
  live.label = '바뀜';
  assert.deepEqual(copy, { approach: 'A', blocker: 'B', next_action: 'C', bookmarks: [bookmark] });
  assert.deepEqual(readDraft(session, JSON.stringify(saved)), { at: 1, revision: 2, value: copy });
});

test('입력 중의 빈 표시와 미완성 메모를 복구할 수 있다', () => {
  const raw = JSON.stringify({ ...saved, next_action: '', bookmarks: [{ ...bookmark, ms: 0, label: '' }] });
  assert.equal(readDraft(session, raw).value.bookmarks[0].label, '');
});

test('다른 연습, 잘못된 범위, 중복 위치, 손상된 형식은 불러오지 않는다', () => {
  for (const patch of [
    { sid: 'new' },
    { at: -1 },
    { revision: 1.3 },
    { blocker: null },
    { next_action: 'x'.repeat(2001) },
    { bookmarks: undefined },
    { bookmarks: [bookmark, bookmark] },
    { bookmarks: [{ ...bookmark, pid: 'other' }] },
    { bookmarks: [{ ...bookmark, ms: 1001 }] },
    { bookmarks: [{ ...bookmark, label: 'x'.repeat(81) }] },
  ])
    assert.throws(() => readDraft(session, JSON.stringify({ ...saved, ...patch })));
  assert.throws(() => readDraft(session, '{'));
  assert.throws(() => readDraft(session, ' '.repeat(70000) + JSON.stringify(saved)));
});
