import { fmt } from './ui.js';

function verdict(result) {
  if (!result) return '결과 미확인';
  if (result.grader_error || result.status === 'error') return '채점 오류';
  if (result.status !== 'passed' && result.status !== 'failed') return '결과 미확인';
  const { passed, total } = result;
  const count =
    Number.isInteger(passed) && Number.isInteger(total) && total > 0 ? ` · ${passed}/${total}` : '';
  return (result.status === 'passed' ? '통과' : '실패') + count;
}

// An execution can complete well after a newer submission. Order by the request
// and use the recorded source, never a reconstruction from the latest editor.
const indexes = new WeakMap();
function timeline(session, pid) {
  if (!indexes.has(session)) indexes.set(session, new Map());
  const byProblem = indexes.get(session);
  const prev = byProblem.get(pid);
  if (
    prev &&
    prev.events === session.events &&
    prev.runs === session.runs &&
    prev.numEvents === session.events.length &&
    prev.numRuns === session.runs.length
  )
    return prev;
  const problem = session.problems.find((p) => p.id === pid);
  const limit = session.duration * 60000;
  const runs = session.runs.filter((r) => r.pid === pid);
  const byId = new Map(runs.filter((r) => r.id).map((r) => [r.id, r]));
  const seen = new Set();
  const attempts = [],
    edits = [],
    results = [];
  function add(run, key, code, ms, submit, automatic) {
    if (!Number.isFinite(ms) || ms < 0 || seen.has(key)) return;
    seen.add(key);
    if (run?.result) results.push({ ms, run });
    if (typeof code !== 'string') return;
    const stage = automatic ? '마감 제출' : submit ? '전체 제출' : '예제 실행';
    const label = (ms > limit ? '추가 시간 · ' : '') + stage + ' · ' + verdict(run?.result);
    const status = submit && !run?.result?.grader_error ? run?.result?.status : null;
    attempts.push({ key, ms, code, label, status });
  }
  for (const [i, e] of session.events.entries()) {
    if (e.pid !== pid || e.payload?.recovered_after_finish) continue;
    if (e.kind === 'code' && typeof e.payload?.code === 'string')
      edits.push({ ms: e.ms, code: e.payload.code });
    if (!['run', 'submit'].includes(e.kind)) continue;
    const id = e.payload?.run_id;
    const run = byId.get(id);
    const recorded = run?.code ?? e.payload?.code;
    if (typeof recorded === 'string') edits.push({ ms: e.ms, code: recorded });
    add(
      run,
      id ? 'run:' + id : 'event:' + i,
      recorded,
      e.ms,
      e.kind === 'submit',
      e.payload?.automatic ?? run?.automatic,
    );
  }
  runs.forEach((r, i) => add(r, r.id ? 'run:' + r.id : 'legacy:' + i, r.code, r.ms, r.submit, r.automatic));
  // The server already orders events by time and client sequence. Keep its
  // tie order and resolve older run-only records by their request time.
  results.sort((a, b) => a.ms - b.ms);
  const entry = {
    problem,
    edits,
    results,
    attempts,
    events: session.events,
    runs: session.runs,
    numEvents: session.events.length,
    numRuns: session.runs.length,
  };
  byProblem.set(pid, entry);
  return entry;
}

function atTime(entries, ms) {
  let lo = 0,
    hi = entries.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (entries[mid].ms <= ms) lo = mid + 1;
    else hi = mid;
  }
  return entries[lo - 1];
}

export function reviewFrame(session, pid, ms) {
  const { edits, results, problem } = timeline(session, pid);
  const edit = atTime(edits, ms),
    result = atTime(results, ms);
  const code = !edit || result?.ms > edit.ms ? (result?.run.code ?? edit?.code) : edit.code;
  return { code: code ?? problem?.starter ?? '', run: result?.run };
}

export function reviewVersions(session, pid) {
  if (session.status !== 'completed') return [];
  const { problem, attempts: items } = timeline(session, pid);
  if (!problem) return [];
  const attempts = [...items];
  const limit = session.duration * 60000;
  if (typeof session.deadline_codes?.[pid] === 'string' && Number.isFinite(limit))
    attempts.push({ key: 'deadline', label: '마감 시점', ms: limit, code: session.deadline_codes[pid] });
  attempts.sort((a, b) => a.ms - b.ms);
  const last = session.codes?.[pid];
  if (typeof last === 'string')
    attempts.push({
      key: 'end',
      label: '종료 시점',
      code: last,
      ms: Math.max(0, (session.ended ?? session.started) - session.started),
    });
  return [{ key: 'start', label: '시작 코드', code: problem.starter, ms: 0 }, ...attempts];
}

// Bookmarks point at the same frame as the timeline, not at a later saved solution.
export function markedVersions(session, pid, base) {
  const marks = session.self_review?.bookmarks;
  if (session.status !== 'completed' || !base.length || !Array.isArray(marks)) return [];
  const end = base.find((v) => v.key === 'end');
  return marks
    .filter((mark) => mark.pid === pid && Number.isSafeInteger(mark.ms) && mark.ms >= 0)
    .map(({ ms, label }) => {
      const following = base.find((v) => v.ms > ms && v.status === 'passed');
      return {
        key: 'mark:' + ms,
        label: '표시 · ' + label,
        ms,
        code: reviewFrame(session, pid, ms).code,
        target: following ?? end,
      };
    })
    .sort((a, b) => a.ms - b.ms);
}

export function suggestedPair(versions) {
  let failure;
  for (const entry of versions) {
    if (entry.status === 'failed') failure = entry;
    if (entry.status === 'passed' && failure) return [failure.key, entry.key];
  }
  const last = versions.at(-1);
  return versions.length ? [versions[0].key, last.key] : [];
}

export function versionLabel(version) {
  const fraction = Math.trunc(version.ms) % 1000;
  return fmt(version.ms) + (fraction ? '.' + String(fraction).padStart(3, '0') : '') + ' · ' + version.label;
}
