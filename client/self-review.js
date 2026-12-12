import { $, esc, getSaved, save } from './ui.js';

export function localChoice(forced) {
  const checked = forced || getSaved('practice-local-only', false) === true;
  return `<label class="local-choice">
    <input type="checkbox" id="local-practice" ${checked ? 'checked' : ''} ${forced ? 'disabled' : ''}>
    <span><b>로컬 연습</b><small>화면·마이크 권한이나 외부 코칭 없이 코드, 실행, 메모만 기록합니다.</small></span>
  </label>`;
}

export function bindLocalChoice() {
  const checkbox = $('#local-practice');
  const parent = checkbox.closest('.sheet') || checkbox.closest('section');
  const start = parent.querySelector('[data-action="start"],[data-action="retry-start"]');
  const label = start.innerHTML;
  const apply = () => {
    const local = checkbox.checked;
    for(const item of parent.querySelectorAll('.model-box,.rec-note,.capture-instructions'))item.hidden=local;
    start.innerHTML=local ? (start.dataset.action === 'retry-start' ? '로컬 재도전 시작' : '로컬 연습 시작') : label;
  };
  checkbox.addEventListener('change',()=>{
    save('practice-local-only',checkbox.checked);
    apply();
  });
  apply();
}

export function sessionPrivacy() {
  return document.getElementById('local-practice')?.checked ? {local_only:true} : {};
}

export function selfReviewPanel(session) {
  const current = session.self_review || {};
  const prompts = [
    ['approach','어떤 접근을 시도했나요?','처음 고른 자료구조와 그 이유'],
    ['blocker','어디에서 막혔나요?','틀린 입력, 놓친 조건, 오래 걸린 단계'],
    ['next_action','다음에 해 볼 행동 · 필수','예) 코드를 쓰기 전에 빈 배열과 중복 값으로 검증하기'],
  ];
  return `<section class="card self-review">
   <h2>직접 복기</h2>
   <p class="fine">이 메모는 이 컴퓨터에 저장하며 코치에게 전송하지 않아요.</p>
   <form id="self-review-form">
    ${prompts.map(([key,title,hint])=>`<label class="field"><span>${title}</span>
      <textarea rows="3" maxlength="2000" name="${key}" placeholder="${hint}" ${key==='next_action'?'required':''}>${esc(current[key])}</textarea></label>`).join('')}
    <button type="submit" class="btn primary">복기 저장</button>
    <span class="fine" role="status" id="self-review-status">${current.updated?'저장된 복기 · '+esc(new Date(current.updated).toLocaleString('ko-KR')):''}</span>
   </form>
  </section>`;
}

export function bindSelfReview(session,api) {
  const form = $('#self-review-form');
  if(!form)return;
  const status = $('#self-review-status');
  const button = form.querySelector('button');
  let revision = session.self_review?.revision || 0;
  let edit=0;
  form.oninput=()=>{edit++;form.dataset.dirty='true';status.textContent='저장 전';};
  form.onsubmit=async event=>{
    event.preventDefault();
    if(button.disabled)return;
    const fields=Object.fromEntries(new FormData(form));
    const before = edit;
    button.disabled=true;
    status.textContent='저장 중…';
    try {
      const value=await api('/api/v2/self-review',{sid:session.id,...fields,revision});
      revision=value.revision;
      session.self_review=value;
      if(edit===before)delete form.dataset.dirty;
      status.textContent=edit===before?'복기를 저장했어요.':'저장 이후 변경 사항이 있어요.';
    }catch(error){
      status.textContent=error.message;
    }finally{
      button.disabled=false;
    }
  };
}
