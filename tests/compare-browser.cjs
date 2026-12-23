// Requires the isolated tests/lab_fixture.py server and Java judge.
const { chromium } = require('playwright');
const { expect } = require('playwright/test');
const assert = require('node:assert/strict');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const wrong = `class Solution {
  public boolean solution(int[] a, int t) {
    return false;
  }
}`;
const right = `class Solution {
  public boolean solution(int[] a, int t) {
    java.util.Set<Integer> seen = new java.util.HashSet<>();
    for (int x : a) {
      if (seen.contains(t - x)) return true;
      seen.add(x);
    }
    return false;
  }
}`;
(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const p = await browser.newPage({
      baseURL: 'http://localhost:8876',
      viewport: { width: 1430, height: 940 },
    });
    const errors = [];
    p.on('pageerror', (err) => errors.push(err.message));
    const post = async (path, data) => {
      const response = await p.request.post('/api/v2/' + path, { data });
      assert.equal(response.ok(), true, path + ' ' + response.status());
      return response.json();
    };
    const s = await post('start', {
      problem_ids: ['pair', 'brackets'],
      kind: 'mock',
      mode: 'exam',
      resources: 'none',
      duration: 20,
      local_only: true,
    });
    const sid = s.id;
    async function submit(seq, code, want) {
      const snap = await (await p.request.get('/api/v2/session/' + sid)).json();
      await post('events', {
        sid,
        events: [
          {
            id: 'event-' + seq,
            kind: 'code',
            pid: 'pair',
            seq,
            ms: snap.now - snap.started,
            payload: { code },
          },
        ],
      });
      const { job_id } = await post('run', { sid, pid: 'pair', submit: true });
      for (let i = 0; i < 240; i++) {
        const job = await (await p.request.get('/api/v2/job/' + job_id)).json();
        if (job.status === 'failed') throw new Error('Java job failed');
        if (job.status === 'completed') {
          assert.equal(job.result.result.status, want);
          return;
        }
        await delay(180);
      }
      throw new Error('Java timeout');
    }
    await submit(1, wrong, 'failed');
    await submit(2, right, 'passed');
    await post('finish', { sid });
    await p.goto('/');
    await p.locator(`[data-session="${sid}"]`).first().click();
    await p.locator('#replay-problem').selectOption('pair');
    const diff = p.locator('[data-tab=compare]');
    await diff.click();
    const label = (n) => p.locator(`[data-version="${n}"] option:checked`);
    await expect(label(0)).toContainText('전체 제출 · 실패');
    await expect(label(1)).toContainText('전체 제출 · 통과');
    const status = p.locator('#compare-status');
    await expect(status).toContainText('변경 구간');
    await p.locator('#compare-next').click();
    await p.locator('#compare-previous').click();
    const content = p.locator('.compare-diff .modified .view-lines');
    await expect(content).toContainText('seen.add');
    const shot = async (width) => {
      await p.setViewportSize({ width, height: 940 });
      await p.locator('[data-panel=compare]').scrollIntoViewIfNeeded();
      await p.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth + 1);
      if (process.env.PRACTICE_SCREENSHOTS)
        await p
          .locator('.tabs-card')
          .screenshot({ path: join(process.env.PRACTICE_SCREENSHOTS, 'comparison-' + width + '.png') });
    };
    await shot(1430);
    await p.locator('.compare-diff .modified').click();
    await p.keyboard.press('Control+a');
    await p.keyboard.insertText('noChange');
    await expect(content).toContainText('seen.add');

    await p.keyboard.press('Escape');
    await p.keyboard.press('ArrowLeft');
    await shot(390);
    await p.locator('[data-jump-version="1"]').click();
    await p.locator('[data-pin-version="0"]').click();
    await expect(status).toContainText('같아요');
    await expect(label(0)).toContainText('시간축');
    await p.locator('[data-tab=events]').click();
    assert.equal(await p.locator('.compare-diff').count(), 0);
    await diff.click();
    await expect(label(0)).toContainText('시간축');
    await p.locator('#replay-problem').selectOption('brackets');
    assert.equal(await p.locator('[data-version="0"] option').count(), 2);
    await expect(status).toContainText('같아요');
    await p.locator('#replay-problem').selectOption('pair');
    await expect(label(0)).toContainText('시간축');
    await p.locator('[data-version="0"]').selectOption('start');
    await expect(status).toContainText('변경 구간');
    for (let i = 0; i < 4; i++) {
      await p.locator('[data-tab=code]').click();
      await diff.click();
      await expect(status).toContainText('변경 구간');
    }
    // Save a named failing frame without leaving the comparison panel.
    await p.locator('[data-version="0"]').selectOption({ label: await p.locator(
      '[data-version="0"] option', { hasText: '전체 제출 · 실패' },
    ).first().innerText() });
    await p.locator('[data-jump-version="0"]').click();
    await p.locator('#mark-time').click();
    const name = p.locator('#mark-list input');
    await name.fill('<b>중복</b> "조건"');
    await p.fill('[name=next_action]', '중복 원소를 포함해 보기');
    await expect(p.locator('#compare-mark')).toBeHidden();
    const save = async () => {
      await p.locator('#self-review-form [type=submit]').click();
      await expect(p.locator('#self-review-status')).toContainText('저장했어요');
    };
    await save();
    const quick = p.locator('#compare-mark');
    await expect(quick).toBeVisible();
    await quick.selectOption({ index: 1 });
    await expect(label(0)).toContainText('표시 · <b>중복</b>');
    await expect(label(1)).toContainText('전체 제출 · 통과');
    await expect(status).toContainText('변경 구간');
    await name.fill('두 수의 합을 놓친 순간');
    await save();
    await expect(label(0)).toContainText('두 수의 합을 놓친 순간');
    for (const width of [390, 1430]) {
      await p.setViewportSize({ width, height: 1000 });
      await p.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth + 1);
      await p.locator('.tabs-card').evaluate((node) => {
        node.scrollIntoView({ block: 'start', behavior: 'instant' });
        window.scrollBy({ top: -125, behavior: 'instant' });
      });
      if (process.env.PRACTICE_SCREENSHOTS)
        await p.screenshot({ path: join(process.env.PRACTICE_SCREENSHOTS, 'marks-' + width + '.png') });
    }
    await p.selectOption('#replay-problem', 'brackets');
    await expect(quick).toBeHidden();
    await p.selectOption('#replay-problem', 'pair');
    await expect(label(0)).toContainText('두 수의 합을 놓친 순간');
    await p.locator('#mark-list button').last().click();
    await save();
    await expect(quick).toBeHidden();
    await expect(label(0)).toContainText('전체 제출 · 실패');
    await expect(p.locator('[data-version="0"] option[value^="mark:"]')).toHaveCount(0);
    await p.locator('[data-action=review-home]').click();
    await expect(p.locator('.compare-diff')).toHaveCount(0);
    const after = await (await p.request.get('/api/v2/session/' + sid)).json();
    assert.equal(after.codes.pair, right);
    assert.equal(after.runs.length, 2);
    assert.deepEqual(errors, []);
    console.log('PASS 실제 Java 실패와 전체 통과, 읽기 전용 비교, 이동과 고정, 두 문제·탭 분리, 원본 유지');
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
