import { esc, fmt, icon, tag } from './ui.js';

export const eventLabels = {
  start: '연습 시작',
  code: '코드 수정',
  run: '예제 실행',
  submit: '제출',
  result: '실행 결과',
  switch: '문제 전환',
  hint: '힌트 사용',
  deadline: '제한 시간 종료',
  finish: '연습 종료',
  recording_gap: '기록 중단',
  note: '생각 메모',
  recording_start: '녹화 시작',
  recording_stop: '녹화 종료',
  paste: '붙여넣기',
  blur: '앱 포커스 이탈',
  focus: '앱 복귀',
  coach: '복기 대화',
};
export const markerKinds = {
  run: 'run',
  submit: 'submit',
  result: 'result',
  hint: 'hint',
  note: 'note',
  recording_gap: 'gap',
  deadline: 'deadline',
  switch: 'switch',
  paste: 'paste',
};
export function reportHtml(report) {
  if (!report) return '';
  return `<section class="report card"><p class="eyebrow accent">${icon('flag', 13)} Your next step</p><h2>이번 연습에서 다음 연습으로</h2><p class="report-summary">${esc(report.summary)}</p>
 ${(report.process_review || []).length ? `<h3>풀이 흐름에서 찾은 점</h3>${report.process_review.map((p) => `<article class="finding"><div class="finding-top"><button type="button" class="time-link" data-seek="${p.start_ms}">${fmt(p.start_ms)}–${fmt(p.end_ms)}</button><strong>${esc(p.stage)}</strong></div><p>${esc(p.observation)}</p><p class="muted">${esc(p.interpretation)}</p></article>`).join('')}` : ''}
 ${(report.strengths || []).length ? `<h3>계속 유지할 점</h3><ul class="good-list">${report.strengths.map((x) => `<li>${icon('check', 14)}<span>${esc(x)}</span></li>`).join('')}</ul>` : ''}
 ${(report.weaknesses || []).length ? `<h3>우선 고칠 점</h3>` : ''}${(report.weaknesses || []).map((w) => `<article class="finding"><div class="finding-top">${w.priority ? tag('우선순위 ' + w.priority) : ''}${tag(w.skill || w.tag, 'violet')}${tag('확신 ' + w.confidence)}<button type="button" class="time-link" data-seek="${w.evidence_ms}">${icon('play', 11)} ${fmt(w.evidence_ms)}</button></div><h4>${esc(w.observation)}</h4><dl><dt>가능한 원인</dt><dd>${esc(w.hypothesis)}</dd><dt>다음 행동</dt><dd>${esc(w.next_action)}</dd></dl></article>`).join('')}
 ${report.progress_comparison ? `<h3>지난 연습과 비교</h3><p>${esc(report.progress_comparison)}</p>` : ''}
 <h3>다음 훈련</h3>${(report.practice_plan || []).length ? report.practice_plan.map((p) => `<article class="finding"><div class="finding-top">${tag(p.minutes + '분')}<strong>${esc(p.target)}</strong></div><p>${esc(p.exercise)}</p><dl><dt>성공 기준</dt><dd>${esc(p.success_criteria)}</dd><dt>다른 문제에서 확인</dt><dd>${esc(p.transfer_check)}</dd></dl></article>`).join('') : `<ol class="next-list">${(report.next_practice || []).map((x) => `<li>${esc(x)}</li>`).join('')}</ol>`}
 ${(report.limitations || []).length ? `<details class="usage"><summary>분석에 사용한 자료와 한계</summary><ul>${report.limitations.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></details>` : ''}<p class="fine">이번 세션의 관찰이에요. 재풀이와 비슷한 새 문제에서 다시 확인하세요.</p></section>`;
}
export function messagesHtml(session) {
  const list = session.messages.filter((m) => m.kind !== 'hint');
  if (!list.length)
    return `<div class="chat-empty">${icon('chat', 20)}<p><strong>분석 시작</strong>을 누르면 Codex가 기록을 보고 당시 판단을 묻는 질문부터 해요. 답변을 주고받은 뒤 <strong>최종 보고서</strong>를 만들어요.</p></div>`;
  return list
    .map(
      (m) =>
        `<article class="chat-entry">${m.question ? `<div class="user-message">${esc(m.question)}</div>` : ''}<div class="coach-message"><div class="chat-meta"><span class="coach-avatar sm">${icon('spark', 12)}</span>Codex <span>${esc(m.model)} · ${esc(m.effort)}</span></div><div class="chat-text">${esc(m.answer.message)}</div>${(m.answer.questions || []).map((q) => `<div class="coach-question"><button type="button" class="time-link" data-seek="${q.ms}">${icon('play', 11)} ${fmt(q.ms)}</button><span>${esc(q.question)}</span></div>`).join('')}${m.usage ? `<details class="usage"><summary>사용량</summary><pre>${esc(JSON.stringify(m.usage, null, 2))}</pre></details>` : ''}</div></article>`,
    )
    .join('');
}
export function reviewEnd(session) {
  let end = Math.max(1000, (session.ended || session.started) - session.started);
  for (const event of session.events) if (event.kind !== 'coach') end = Math.max(end, event.ms);
  return end;
}
export function timelineMarkers(session, end) {
  const pct = (ms) => Math.min(100, Math.max(0, (ms / end) * 100));
  const events = session.events
    .filter((e) => markerKinds[e.kind])
    .map((e) => {
      let tone = markerKinds[e.kind];
      if (e.kind === 'result') tone = e.payload.passed === e.payload.total ? 'pass' : 'fail';
      const title = `${fmt(e.ms)} ${eventLabels[e.kind] || e.kind}${e.kind === 'result' ? ` ${e.payload.passed}/${e.payload.total}` : ''}${e.kind === 'note' ? ' · ' + (e.payload.text || '') : ''}`;
      return `<button type="button" class="mk ${tone}" style="left:${pct(e.ms)}%" data-seek="${e.ms}" data-event-pid="${esc(e.pid)}" title="${esc(title)}" aria-label="${esc(title)}"></button>`;
    });
  const hints = session.messages
    .filter((m) => m.kind === 'hint')
    .map((m) => {
      const ms = (m.requested_at ?? m.at) - session.started;
      return `<button type="button" data-event-pid="${esc(m.pid)}" class="mk hint" style="left:${pct(ms)}%" data-seek="${ms}" title="${fmt(ms)} 힌트" aria-label="${fmt(ms)} 힌트"></button>`;
    });
  const speech = session.transcripts.map(
    (t) =>
      `<i class="speech" style="left:${pct(t.start_ms)}%;width:${Math.max(0.4, pct(t.end_ms) - pct(t.start_ms))}%" title="${esc(t.text)}"></i>`,
  );
  const gaps = recordingGaps(session).map(
    (g) =>
      `<button type="button" class="recording-gap-bar" style="left:${pct(g.start_ms)}%;width:${Math.max(0.4, pct(g.end_ms) - pct(g.start_ms))}%" data-seek="${g.start_ms}" title="${gapTime(g.start_ms)}–${gapTime(g.end_ms)} ${gapLabels[g.kind] || '녹화 범위 확인 필요'}" aria-label="${gapTime(g.start_ms)}–${gapTime(g.end_ms)} ${gapLabels[g.kind] || '녹화 범위 확인 필요'}"></button>`,
  );
  return `<div class="tl-lane events">${events.join('')}${hints.join('')}</div><div class="tl-lane speech-lane">${speech.join('')}</div><div class="tl-lane gap-lane">${gaps.join('')}</div>`;
}
export const gapLabels = {
  not_recorded: '녹화되지 않은 시간',
  missing: '녹화 조각 누락',
  unconfirmed: '녹화 범위 확인 필요',
};
export const gapTime = (ms) => `${fmt(ms)}.${Math.floor((ms % 1000) / 100)}`;
export function screenRecordings(session) {
  return session.media.filter((m) => m.kind === 'screen').sort((a, b) => a.start_ms - b.start_ms);
}
export function recordingGaps(session) {
  if (session.recording_gaps) return session.recording_gaps;
  // Compatibility with an already running older server: no invented end time.
  const screens = screenRecordings(session);
  const end = reviewEnd(session);
  return screens
    .filter((m) => m.status !== 'complete')
    .map((m) => ({
      start_ms: m.start_ms,
      end_ms: screens.find((x) => x.start_ms > m.start_ms)?.start_ms || end,
      kind: 'unconfirmed',
    }));
}
export const recordingStates = {
  pending: '업로드 대기 중인 조각이 있어요',
  missing: '조각이 누락됐어요',
  unconfirmed: '종료 확인이 없어 끝부분 누락 여부를 알 수 없어요',
  recording: '녹화 종료가 아직 기록되지 않았어요',
};
export function recordingNotice(session) {
  const list = session.media.filter(
    (m) => m.kind === 'screen' && (m.status !== 'complete' || m.ended === 'interrupted'),
  );
  if (!list.length) return '';
  return `<div class="recording-notice">${list.map((m) => `<p class="fine error-text">${icon('alert', 12)} ${fmt(m.start_ms)} 녹화: ${m.status === 'complete' ? '중간에 중단됐어요 (저장된 조각은 모두 있어요)' : esc(recordingStates[m.status] || m.status)}${m.missing_count ? ` · 누락 ${m.missing_count}개${m.expected_chunks != null ? ` / 전체 ${m.expected_chunks}개` : ''}` : ''}${m.playable ? '' : ' · 재생할 수 없어요'}</p>`).join('')}<p class="fine">미전송 기록이 남은 브라우저에서 이 기록을 다시 열면 자동으로 보내고 상태를 다시 계산해요.</p></div>`;
}
export function metricsHtml(session) {
  const grading = session.jobs?.some((j) => j.kind === 'java' && ['queued', 'running'].includes(j.status));
  return (session.metrics || [])
    .map((m) => {
      const candidate = session.retry_candidates?.find((c) => c.pid === m.pid),
        unknown = candidate?.code === 'GRADE_UNAVAILABLE';
      return `<div class="metric"><div class="metric-title"><strong>${esc(m.title)}</strong><span class="status ${m.passed_in_time ? 'pass' : 'fail'}">${grading ? '채점 중' : unknown ? '채점 결과 확인 불가' : m.passed_in_time ? '시간 내 통과' : '미통과 / 제출 없음'}</span></div><div class="metric-nums"><div><span>사용 시간</span><b>${m.minutes}<small>분</small></b></div><div><span>첫 실행</span><b>${m.first_run_ms === null ? '—' : fmt(m.first_run_ms)}</b></div><div><span>실행</span><b>${m.runs}<small>회</small></b></div><div><span>힌트</span><b>${m.hints}<small>회</small></b></div></div></div>`;
    })
    .join('');
}
