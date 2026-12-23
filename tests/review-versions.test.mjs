import assert from 'node:assert/strict';
import { test } from 'node:test';
import { markedVersions, reviewFrame, reviewVersions, suggestedPair, versionLabel } from '../client/review-versions.js';

function example() {
  const run = (id, status, ms, submit = true, pid = 'A') => ({
    id,
    pid,
    ms,
    submit,
    code: id,
    result: { status, total: 3, passed: status === 'passed' ? 3 : 1 },
  });
  const runs = [
    run('ok', 'passed', 34000),
    run('wrong', 'failed', 5000),
    run('public', 'passed', 8000, false),
    run('err', 'error', 15000),
    run('secret', 'failed', 200, true, 'B'),
  ];
  return {
    status: 'completed',
    started: 2000,
    ended: 78000,
    duration: 1,
    problems: [
      { id: 'A', starter: 'start' },
      { id: 'B', starter: 'startB' },
    ],
    events: [
      { pid: 'A', ms: 100, kind: 'code', payload: { code: 'hidden', recovered_after_finish: true } },
      { pid: 'A', ms: 5000, kind: 'submit', payload: { run_id: 'wrong', code: 'outdated' } },
      { pid: 'A', ms: 71000, kind: 'submit', payload: { run_id: 'late', code: 'pending' } },
    ],
    deadline_codes: { A: 'at60' },
    codes: { A: 'end', B: 'endB' },
    runs,
  };
}

test('제출 시각과 문제별로 분리하고 채점 오류나 예제 성공은 통과 전환으로 분류하지 않는다', () => {
  const s = example(),
    versions = reviewVersions(s, 'A');
  assert.deepEqual(
    versions.map((v) => v.code),
    ['start', 'wrong', 'public', 'err', 'ok', 'at60', 'pending', 'end'],
  );
  assert.deepEqual(suggestedPair(versions), ['run:wrong', 'run:ok']);
  assert.match(versionLabel(versions[3]), /채점 오류/);
  assert.match(versionLabel(versions[6]), /01:11 · 추가 시간 · 전체 제출 · 결과 미확인/);
  assert.equal(s.runs[0].id, 'ok');
  assert.deepEqual(
    reviewVersions(s, 'B').map((v) => v.code),
    ['startB', 'secret', 'endB'],
  );
});

test('진행 중 연습과 없는 문제에는 복기용 코드가 노출되지 않는다', () => {
  const s = example();
  assert.deepEqual(reviewVersions(s, 'missing'), []);
  s.status = 'active';
  assert.deepEqual(reviewVersions(s, 'A'), []);
});

test('기록이 없으면 시작과 종료를 제안하고 같은 밀리초의 마감 제출도 보존한다', () => {
  const s = { ...example(), events: [], runs: [], deadline_codes: null };
  assert.deepEqual(suggestedPair(reviewVersions(s, 'A')), ['start', 'end']);
  s.events.push({
    pid: 'A',
    ms: 60000,
    kind: 'submit',
    payload: { run_id: 'deadline', automatic: true, code: 'x' },
  });
  assert.match(versionLabel(reviewVersions(s, 'A')[1]), /^01:00 · 마감 제출 · 결과 미확인$/);
});

test('채점 완료 순서에 흔들리지 않고 같은 시각의 마지막 편집과 실행 결과를 각각 찾는다', () => {
  const s = example();
  s.events.push(
    { pid: 'A', ms: 72000, kind: 'code', payload: { code: 'first' } },
    { pid: 'A', ms: 72000, kind: 'code', payload: { code: 'latest' } },
    { pid: 'A', ms: 73000, kind: 'code', payload: { code: 'recovered', recovered_after_finish: true } },
  );
  assert.deepEqual(reviewFrame(s, 'A', 250), { code: 'start', run: undefined });
  assert.equal(reviewFrame(s, 'A', 5000).code, 'wrong');
  assert.equal(reviewFrame(s, 'A', 34000).run.id, 'ok');
  assert.equal(reviewFrame(s, 'A', 71000).code, 'pending');
  assert.equal(reviewFrame(s, 'A', 73000).code, 'latest');
  assert.equal(reviewFrame(s, 'A', 73000).run.id, 'ok');
  assert.equal(reviewFrame(s, 'B', 73000).code, 'secret');
});

test('같은 시각의 제출은 사건 기록의 요청 순서를 따른다', () => {
  const s = example();
  s.events = ['wrong', 'ok'].map((run_id) => ({ kind: 'submit', pid: 'A', ms: 1000, payload: { run_id } }));
  assert.equal(reviewFrame(s, 'A', 1000).run.id, 'ok');
  assert.equal(reviewFrame(s, 'A', 1000).code, 'ok');
});

test('긴 풀이에서 탐색을 반복할 때 사건 전체를 다시 읽지 않고 새 기록이 들어오면 갱신한다', () => {
  const s = example();
  s.events = Array.from({ length: 150000 }, (_, ms) => ({
    kind: 'code',
    ms,
    pid: 'A',
    payload: { code: String(ms) },
  }));
  s.runs = [];
  let reads = 0;
  const entries = s.events.entries.bind(s.events);
  s.events.entries = () => {
    reads++;
    return entries();
  };
  for (let i = 0; i < 600; i++) {
    const ms = (i * 77137) % 150000;
    assert.equal(reviewFrame(s, 'A', ms).code, String(ms));
  }
  assert.equal(reads, 1);
  s.events.push({ kind: 'code', ms: 150000, pid: 'A', payload: { code: 'last' } });
  assert.equal(reviewFrame(s, 'A', 150000).code, 'last');
  assert.equal(reads, 2);
});

test('현재 문제의 저장된 표시만 시간순으로 복기하며 이후 첫 전체 통과를 선택한다', () => {
  const s = example();
  s.self_review = { bookmarks: [
    { pid: 'A', ms: 5000, label: '실패' },
    { pid: 'B', ms: 5000, label: '다른 문제' },
    { pid: 'A', ms: 100, label: '첫 생각' },
  ] };
  const base = reviewVersions(s, 'A');
  const marks = markedVersions(s, 'A', base);
  assert.deepEqual(marks.map((v) => v.code), ['start', 'wrong']);
  assert.deepEqual(marks.map((v) => v.target.key), ['run:ok', 'run:ok']);
  assert.equal(marks[1].key, 'mark:5000');
  assert.equal(marks[1].label, '표시 · 실패');
  assert.equal(s.self_review.bookmarks[0].ms, 5000);
  assert.deepEqual(suggestedPair(base), ['run:wrong', 'run:ok']);
});

test('표시와 같은 시각에 통과했거나 이후에 채점 오류, 예제 통과만 있으면 종료를 비교한다', () => {
  const s = example();
  s.self_review = { bookmarks: [{ pid: 'A', ms: 34000, label: '다시 보기' }] };
  s.runs.push({ ...s.runs[0], id: 'later', submit: false, ms: 36000 });
  s.runs.push({ ...s.runs[3], id: 'broken', ms: 38000 });
  const [mark] = markedVersions(s, 'A', reviewVersions(s, 'A'));
  assert.equal(mark.code, 'ok');
  assert.equal(mark.target.key, 'end');
  assert.equal(mark.target.code, 'end');
});

test('저장된 표시가 없거나 종료 전이면 표시 비교를 제공하지 않는다', () => {
  const s = example();
  const base = reviewVersions(s, 'A');
  assert.deepEqual(markedVersions(s, 'A', base), []);
  s.self_review = { bookmarks: [{ pid: 'A', ms: 0, label: '처음' }] };
  assert.deepEqual(markedVersions(s, 'A', []), []);
  s.status = 'active';
  assert.deepEqual(markedVersions(s, 'A', base), []);
});
