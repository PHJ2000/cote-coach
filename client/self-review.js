import { bindDraft, draftControls, reflection } from './review-draft.js';
import { $, esc, fmt, getSaved, save } from './ui.js';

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
    ${draftControls}
    ${prompts.map(([key,title,hint])=>`<label class="field"><span>${title}</span>
      <textarea rows="3" maxlength="2000" name="${key}" placeholder="${hint}" ${key==='next_action'?'required':''}>${esc(current[key])}</textarea></label>`).join('')}
    <div class="review-marks">
     <b>다시 볼 순간</b>
     <p class="fine">시간축에서 문제와 시간을 고른 뒤 표시하세요. 복기를 저장하면 함께 남습니다.</p>
     <button type="button" class="btn sm" id="mark-time">현재 위치 표시</button>
     <div id="mark-list"></div>
    </div>
    <button type="submit" class="btn primary">복기 저장</button>
    <span class="fine" role="status" id="self-review-status">${current.updated?'저장된 복기 · '+esc(new Date(current.updated).toLocaleString('ko-KR')):''}</span>
   </form>
  </section>`;
}

function bindMarks(session, form, position, status) {
  const marks = (session.self_review?.bookmarks || []).map(m=>({...m}));
  const add = $('#mark-time');
  const list = $('#mark-list');
  const changed = ()=>form.dispatchEvent(new Event('input'));
  const draw = ()=>{
    add.disabled = marks.length>=10;
    add.textContent = `현재 위치 표시 · ${marks.length}/10`;
    list.replaceChildren();
    for(const mark of marks) {
      const title=session.problems.find(p=>p.id===mark.pid)?.title || mark.pid;
      const time=fmt(mark.ms);
      const row=document.createElement('div');
      row.className='review-mark';
      row.innerHTML=`<button type="button" class="time-link" data-event-pid="${esc(mark.pid)}" data-seek="${mark.ms}">${time}</button>
        <span>${esc(title)}</span>
        <button type="button" class="btn sm" aria-label="${esc(title)} ${time} 표시 삭제">삭제</button>
        <input type="text" maxlength="80" required placeholder="다시 볼 이유" aria-label="${esc(title)} ${time} 표시 이름">`;
      const input=row.querySelector('input');
      input.value=mark.label;
      input.oninput=()=>{mark.label=input.value;};
      row.querySelector('button:last-of-type').onclick=()=>{
        marks.splice(marks.indexOf(mark),1);
        draw();changed();add.focus();
      };
      list.append(row);
    }
  };
  add.onclick=()=>{
    const {pid,ms}=position();
    const found=marks.findIndex(m=>m.pid===pid && m.ms===ms);
    if(found>=0){
      list.children[found].querySelector('input').focus();
      status.textContent='이미 표시한 위치입니다. 이름을 수정할 수 있어요.';
      return;
    }
    if(marks.length>=10)return;
    marks.push({pid,ms,label:''});
    draw();changed();list.lastElementChild.querySelector('input').focus();
  };
  draw();
  return {marks,replace(items){
    marks.splice(0,marks.length,...items);
    draw();
  }};
}

export function bindSelfReview(session,api,position,onSaved) {
  const form = $('#self-review-form');
  if(!form)return;
  const status = $('#self-review-status');
  const button = form.querySelector('[type=submit]');
  const markers=bindMarks(session,form,position,status);
  let revision = session.self_review?.revision || 0;
  const values=()=>reflection(Object.fromEntries(new FormData(form)),markers.marks);
  const saved=bindDraft(session,form,markers,()=>revision,values);
  let edit=0;
  form.oninput=()=>{edit++;form.dataset.dirty='true';status.textContent='저장 전';};
  form.onsubmit=async event=>{
    event.preventDefault();
    if(button.disabled)return;
    const fields=values(), base=revision;
    const before = edit;
    button.disabled=true;
    status.textContent='저장 중…';
    try {
      const value=await api('/api/v2/self-review',{sid:session.id,...fields,revision:base});
      revision=value.revision;
      session.self_review=value;
      if(form.isConnected)onSaved?.(value);
      saved(fields,base);
      if(edit===before)delete form.dataset.dirty;
      status.textContent=edit===before?'복기를 저장했어요.':'저장 이후 변경 사항이 있어요.';
    }catch(error){
      status.textContent=error.message;
    }finally{
      button.disabled=false;
    }
  };
}
