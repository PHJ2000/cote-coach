import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js';
import { themeName } from './editor.js';
import { $, esc, fmt } from './ui.js';
import { reviewVersions, markedVersions, suggestedPair, versionLabel } from './review-versions.js';
import './review-compare.css';

function readonlyDiff(host, summary, previous, next) {
  const diff = monaco.editor.createDiffEditor(host, {
    theme: themeName(),
    readOnly: true,
    readOnlyMessage: { value: '복기용 코드는 읽기 전용입니다.' },
    domReadOnly: true,
    originalEditable: false,
    renderMarginRevertIcon: false,
    contextmenu: false,
    automaticLayout: true,
    scrollBeyondLastLine: false,
    wordWrap: 'on',
    minimap: { enabled: false },
    fontSize: 13,
    lineHeight: 21,
    folding: false,
    stickyScroll: { enabled: false },
    lineNumbersMinChars: 2,
    overviewRulerLanes: 0,
    renderOverviewRuler: false,
    ignoreTrimWhitespace: false,
    useInlineViewWhenSpaceIsLimited: true,
    renderSideBySideInlineBreakpoint: 740,
    originalAriaLabel: '기준 코드 · 읽기 전용',
    modifiedAriaLabel: '비교 코드 · 읽기 전용',
    renderSideBySide: true,
    links: false,
  });
  let pair;
  function clear() {
    if (!pair) return;
    diff.setModel(null);
    pair.original.dispose();
    pair.modified.dispose();
    pair = null;
  }
  function display() {
    const changes = diff.getLineChanges();
    if (!pair || !changes) return;
    previous.disabled = next.disabled = changes.length === 0;
    summary.textContent = changes.length
      ? `변경 구간 ${changes.length}곳 · 삭제 − / 추가 +`
      : '두 시점의 코드가 같아요.';
  }
  const listener = diff.onDidUpdateDiff(display);
  previous.onclick = () => diff.goToDiff('previous');
  next.onclick = () => diff.goToDiff('next');
  return {
    set(before, after) {
      clear();
      summary.textContent = '코드 비교 중…';
      previous.disabled = next.disabled = true;
      pair = {
        original: monaco.editor.createModel(before, 'java'),
        modified: monaco.editor.createModel(after, 'java'),
      };
      diff.setModel(pair);
      if (before === after) summary.textContent = '두 시점의 코드가 같아요.';
    },
    dispose() {
      listener.dispose();
      clear();
      diff.dispose();
    },
  };
}

function chooser(label, side) {
  return `<div class="version-choice">
    <label>${label} 코드<select data-version="${side}"></select></label>
    <div><button type="button" class="time-link" data-jump-version="${side}"></button>
    <button type="button" class="btn ghost sm" aria-label="현재 시각을 ${label} 코드로 설정" data-pin-version="${side}">현재 시각으로 설정</button></div>
  </div>`;
}

// The comparison lives for a single completed review. Its models only exist
// while the tab is visible, and never enter the Java editing session.
export function createReviewComparison(panel) {
  const selections = new Map();
  let current, pid, clock, liveCode, viewer, revision;
  function hide() {
    viewer?.dispose();
    viewer = null;
    panel.replaceChildren();
    current = null;
  }
  function show(session, problem, ms, code) {
    if (panel.hidden || session.status !== 'completed') {
      if (current) hide();
      return;
    }
    clock = Math.round(ms);
    liveCode = code;
    if (current === session && pid === problem && revision === session.self_review?.revision) {
      $('#comparison-time', panel).textContent = fmt(clock);
      return;
    }
    hide();
    const base = reviewVersions(session, problem);
    if (!base.length) return;
    pid = problem;
    current = session;
    revision = session.self_review?.revision;
    const marks = markedVersions(session, pid, base);
    const state = selections.get(pid) ?? { pins: new Map(), selected: null, counter: 0 };
    selections.set(pid, state);
    panel.innerHTML = `<p class="compare-intro"><strong>${esc(session.problems.find((p) => p.id === pid).title)}</strong> · 현재 <time id="comparison-time">${fmt(clock)}</time><br>두 시점을 고르거나 시간축을 움직여 현재 코드를 고정하세요.</p>
    <div class="compare-marks" hidden>
      <label>다시 볼 순간부터 비교
        <select id="compare-mark"><option value="">저장한 표시 선택</option></select>
      </label>
      <p class="fine">표시한 코드와 그 뒤 처음 통과한 전체 제출을 나란히 봅니다. 이후 통과 기록이 없으면 종료 코드가 열립니다.</p>
    </div>
    <div class="compare-selectors">${chooser('기준', 0)}${chooser('비교', 1)}</div>
    <div class="compare-tools">
      <span aria-live="polite" id="compare-status"></span>
      <div><button class="btn sm" type="button" id="compare-previous">이전 변경</button>
      <button class="btn sm" type="button" id="compare-next">다음 변경</button></div>
    </div>
    <div class="compare-diff"></div>`;
    const get = (selector) => $(selector, panel);
    const controls = [get('[data-version="0"]'), get('[data-version="1"]')];
    viewer = readonlyDiff(
      get('.compare-diff'),
      get('#compare-status'),
      get('#compare-previous'),
      get('#compare-next'),
    );
    const defaults = suggestedPair(base);
    function redraw() {
      const versions = [...base, ...marks, ...state.pins.values()];
      const slots = state.selected ?? defaults;
      const options = versions
        .map((v) => `<option value="${esc(v.key)}">${esc(versionLabel(v))}</option>`)
        .join('');
      const pair = controls.map((el, i) => {
        const entry = versions.find((v) => v.key === slots[i]) ?? versions.find((v) => v.key === defaults[i]);
        el.innerHTML = options;
        el.value = entry.key;
        const jump = get(`[data-jump-version="${i}"]`);
        jump.dataset.seek = String(entry.ms);
        jump.dataset.eventPid = pid;
        jump.textContent = fmt(entry.ms) + '로 이동';
        jump.setAttribute('aria-label', versionLabel(entry) + ' 시점으로 이동');
        return entry.code;
      });
      if (state.selected) state.selected = controls.map((c) => c.value);
      viewer.set(...pair);
    }
    const quick = get('#compare-mark');
    for (const mark of marks) {
      if (mark.target) quick.add(new Option(versionLabel(mark), mark.key));
    }
    get('.compare-marks').hidden = quick.options.length < 2;
    quick.onchange = () => {
      const mark = marks.find((m) => m.key === quick.value);
      if (!mark?.target) return;
      state.selected = [mark.key, mark.target.key];
      quick.value = '';
      redraw();
    };
    controls.forEach((el, i) => {
      el.onchange = () => {
        state.selected = controls.map((c) => c.value);
        redraw();
      };
      const pin = get(`[data-pin-version="${i}"]`);
      pin.onclick = () => {
        const key = 'pin:' + ++state.counter;
        state.pins.set(key, { key, code: liveCode, ms: clock, label: i ? '시간축 · 비교' : '시간축 · 기준' });
        state.selected = controls.map((c) => c.value);
        state.selected[i] = key;
        for (const old of state.pins.keys()) if (!state.selected.includes(old)) state.pins.delete(old);
        redraw();
      };
    });
    redraw();
  }
  return {
    show,
    hide,
    dispose() {
      hide();
      selections.clear();
    },
  };
}
