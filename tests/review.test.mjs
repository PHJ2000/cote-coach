import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  recordingGaps,
  reviewEnd,
  screenRecordings,
  timelineMarkers,
  metricsHtml,
} from '../client/review.js';

test('대규모 이벤트에서 코치 후속 답변을 제외한 마지막 실습 시각을 찾는다', () => {
  const events = Array.from({ length: 150000 }, (_, ms) => ({ kind: 'code', ms }));
  events.push({ kind: 'coach', ms: 300000 });
  assert.equal(reviewEnd({ started: 10, ended: 20, events }), 149999);
});

test('구 버전의 녹화에는 시간순 화면 조각을 쓰고 새 서버의 누락 판정을 우선한다', () => {
  const session = {
    started: 0,
    ended: 12000,
    events: [],
    media: [
      { kind: 'screen', start_ms: 9000, status: 'complete' },
      { kind: 'voice', start_ms: 3000, status: 'complete' },
      { kind: 'screen', start_ms: 1000, status: 'missing' },
    ],
  };
  assert.deepEqual(
    screenRecordings(session).map((m) => m.start_ms),
    [1000, 9000],
  );
  assert.deepEqual(recordingGaps(session), [{ start_ms: 1000, end_ms: 9000, kind: 'unconfirmed' }]);
  assert.equal(session.media[0].start_ms, 9000);
  assert.deepEqual(recordingGaps({ ...session, recording_gaps: [] }), []);
});

test('힌트는 요청 시각을 사용하고 전사 내용은 텍스트로 표시한다', () => {
  const markers = timelineMarkers(
    {
      started: 5000,
      media: [],
      events: [],
      messages: [{ kind: 'hint', requested_at: 6000, at: 9000, pid: 'pair' }],
      transcripts: [{ start_ms: 100, end_ms: 200, text: '<인용>' }],
    },
    5000,
  );
  assert.ok(markers.includes('data-seek="1000"'));
  assert.ok(markers.includes('&lt;인용&gt;'));
  assert.equal(metricsHtml({ metrics: [] }), '');
});
