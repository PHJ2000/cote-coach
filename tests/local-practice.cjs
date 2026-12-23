/** Run from repository root after build. Uses an isolated DB and a real Java judge. */
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {createInterface} = require('node:readline');

const temp = fs.mkdtempSync(path.join(os.tmpdir(),'practice-local-'));
const backend = spawn('.venv/bin/python', ['-c', `
import server, pathlib, os
from coach.service import Lab
server.DB_PATH=pathlib.Path(os.environ["COACH_DATA_DIR"]) / "old.sqlite"
server.init_db()
server.LAB=Lab(local_only=True)
with server.ThreadingHTTPServer(("127.0.0.1", 0),server.Handler) as http:
    print(http.server_port,flush=True)
    try: http.serve_forever()
    except KeyboardInterrupt: pass
    finally: server.LAB.close()
`], {env:{...process.env,COACH_DATA_DIR:temp},stdio:['ignore','pipe','inherit']});

async function main(){
  const lines = createInterface({input:backend.stdout});
  const [port] = await Promise.race([once(lines,'line'),once(backend,'exit').then(()=>{throw Error('서버 시작 실패')})]);
  assert.match(port,/^[0-9]+$/);
  const base='http://127.0.0.1:'+port;
  const browser=await chromium.launch();
  try {
    const context=await browser.newContext({viewport:{width:1376,height:930}});
    const page=await context.newPage();
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{
      const url = new URL(r.url());
      if (url.protocol==='blob:' || url.protocol==='data:') return;
      if (url.origin!==base||/^\/api\/v2\/(models|upload|chat|transcribe|frame)/.test(url.pathname))errors.push(url.pathname);
    });
    page.setDefaultTimeout(10000);
    await page.addInitScript(()=>{
      for (const key of ['getDisplayMedia','getUserMedia']) {
        navigator.mediaDevices[key]=()=>{sessionStorage.unexpectedCapture=key;throw Error(key);};
      }
    });
    const response=await page.goto(base);
    assert.match(response.headers()['permissions-policy'],/display-capture=\(\)/);
    const legacy=await page.request.post(base+'/api/analyze',{data:{}});
    assert.equal(legacy.status(),403);
    const snapshot=async name=>{
      if(process.env.PRACTICE_SCREENSHOTS) await page.screenshot({path:path.join(process.env.PRACTICE_SCREENSHOTS,name+'.png')});
    };
    const setup=page.locator('[data-action="setup"]').first();
    await setup.waitFor();
    await snapshot('cote-main-1376');
    await setup.click();
    assert.ok(await page.locator('#local-practice').isChecked());
    assert.ok(await page.locator('#local-practice').isDisabled());
    assert.ok(await page.locator('.rec-note').isHidden());
    await page.locator('[name="mode"][value="training"]').check({force:true});
    for(const c of await page.locator('[name="problem"]').all()) await c.uncheck({force:true});
    await page.locator('[name="problem"][value="pair"]').check({force:true});
    await snapshot('cote-setup-1376');
    await page.locator('[data-action="start"]').click();
    await page.locator('#editor .monaco-editor').waitFor({timeout:40000});
    assert.ok(await page.locator('[data-coach="voice"]').isHidden());
    assert.ok(await page.locator('[data-coach="hint"]').isHidden());
    await page.locator('#workspace-question').fill('같은 값을 두 번 사용할 때 확인');
    await page.locator('[data-coach="note"]').click();
    await page.locator('#editor').click({position:{x:180,y:40}});
    await page.keyboard.press('Control+A');
    await page.context().grantPermissions(['clipboard-read','clipboard-write'],{origin:base});
    await page.evaluate(value=>navigator.clipboard.writeText(value),'class Solution {\n  public boolean solution(int[] a, int t) {\n    java.util.Set<Integer> seen = new java.util.HashSet<>();\n    for (int x : a) {\n      if (seen.contains(t - x)) return true;\n      seen.add(x);\n    }\n    return false;\n  }\n}');
    await page.keyboard.press('Control+v');
    await page.waitForFunction(()=>document.querySelector('#editor .view-lines').textContent.includes('seen.add'));
    await page.locator('[data-action="run"]').click();
    await page.getByText('2 / 2 통과',{exact:true}).waitFor({timeout:40000});
    await snapshot('cote-workspace-1376');
    await page.locator('[data-action="finish"]').click();
    await page.locator('[data-confirm="ok"]').click();
    const next=page.locator('#self-review-form [name="next_action"]');
    await next.waitFor();
    assert.ok(await page.locator('[data-action="analyze"]').isHidden());
    const marker='중복과 음수를 테스트한다. <code> & "검증"';
    await page.locator('[name="approach"]').fill('기존 값을 Set에 모아 한 번만 순회한다.');
    await page.locator('[name="blocker"]').fill('현재 값을 더할 순서가 헷갈렸다.');
    await next.fill(marker);
    const drafts=()=>page.evaluate(()=>Object.keys(sessionStorage).filter(k=>k.startsWith('practice-review-v1:')).map(k=>sessionStorage[k]));
    assert.deepEqual(await drafts(),[]);
    await page.locator('#timeline').evaluate(el=>{
      el.value=el.max;
      el.dispatchEvent(new Event('input',{bubbles:true}));
    });
    const marks=page.locator('#mark-list input');
    await page.locator('#mark-time').click();
    await marks.fill(marker);
    await page.locator('#mark-time').click();
    assert.equal(await marks.count(),1);
    assert.match(await page.locator('#replay-code').textContent(),/seen.add/);
    await page.locator('[data-action="review-home"]').click();
    await page.locator('[data-confirm="cancel"]').click();
    assert.equal(await next.inputValue(),marker);
    await page.locator('#hold-draft').click();
    await page.locator('#resume-draft').waitFor();
    const held=await drafts();
    assert.equal(held.length,1);
    assert.equal(JSON.parse(held[0]).bookmarks[0].label,marker);
    assert(!held[0].includes('seen.add'));
    await next.fill('새 입력');
    await page.locator('#resume-draft').click();
    await page.locator('[data-confirm="cancel"]').click();
    assert.equal(await next.inputValue(),'새 입력');
    await page.locator('[data-action="review-home"]').click();
    await page.locator('[data-confirm="ok"]').click();
    await page.locator('[data-session]').first().waitFor();
    await page.reload();
    await page.locator('[data-session]').first().click();
    await page.locator('#resume-draft').waitFor();
    assert.equal(await next.inputValue(),'');
    await page.locator('#draft-copy summary').click();
    assert((await page.locator('#draft-copy pre').textContent()).includes(marker));
    assert.equal(await page.locator('#draft-copy pre code').count(),0);
    await page.locator('.draft-box').evaluate(el=>el.scrollIntoView({block:'center'}));
    await snapshot('cote-draft-1376');
    await page.locator('#resume-draft').click();
    assert.equal(await marks.inputValue(),marker);
    assert.equal(await next.inputValue(),marker);
    await page.locator('#self-review-form button[type=submit]').click();
    await page.getByText('복기를 저장했어요.',{exact:true}).waitFor();
    assert.deepEqual(await drafts(),[]);
    await snapshot('cote-review-1376');
    await page.reload();
    const row=page.locator('[data-session]').first();
    await row.waitFor();
    assert.match(await row.textContent(),/복기 완료/);
    const sid=await row.getAttribute('data-session');
    const replay=await (await page.request.get(base+'/api/v2/session/'+sid)).json();
    const late=await page.request.post(base+'/api/v2/events',{
      headers:{Origin:base},data:{sid,events:[{
        id:'late-upload',kind:'code',pid:'pair',ms:replay.ended-replay.started,
        payload:{code:'// late code'}
      }]}
    });
    assert.equal(late.status(),200);
    await page.setViewportSize({width:390,height:844});
    await row.click();
    assert.equal(await next.inputValue(),marker);
    assert.equal(await page.evaluate(()=>sessionStorage.unexpectedCapture),undefined);
    assert.equal(await marks.inputValue(),marker);
    await page.locator('#mark-list [data-seek]').click();
    assert.match(await page.locator('#replay-code').textContent(),/seen.add/);
    await page.locator('#timeline').press('End');
    assert.match(await page.locator('#replay-code').textContent(),/seen.add/);
    await next.scrollIntoViewIfNeeded();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await snapshot('cote-review-390');
    await page.locator('#mark-list button[aria-label]').click();
    assert.equal(await marks.count(),0);
    await page.locator('#self-review-form button[type=submit]').click();
    await page.getByText('복기를 저장했어요.',{exact:true}).waitFor();
    await page.reload();
    await row.click();
    await next.waitFor();
    assert.equal(await marks.count(),0);
    assert.equal(await next.inputValue(),marker);
    await next.fill('초안에서만 남긴 생각');
    await page.locator('#hold-draft').click();
    await page.locator('#resume-draft').waitFor();
    const peer=await context.newPage();
    peer.on('pageerror',e=>errors.push(e.message));
    await peer.goto(base);
    await peer.locator('[data-session]').first().click();
    const another=peer.locator('[name="next_action"]');
    await another.waitFor();
    assert.equal(await another.inputValue(),marker);
    assert(await peer.locator('#resume-draft').isHidden());
    await another.fill('다른 탭에서 저장한 생각');
    await peer.evaluate(()=>{
      const store=Storage.prototype.setItem;
      Storage.prototype.setItem=function(k,v){
        if(k.startsWith('practice-review-v1:'))throw new DOMException('full','QuotaExceededError');
        return store.call(this,k,v);
      };
    });
    await peer.locator('#hold-draft').click();
    await peer.getByText(/임시 저장에 실패/).waitFor();
    await peer.locator('#self-review-form button[type=submit]').click();
    await peer.getByText('복기를 저장했어요.',{exact:true}).waitFor();
    await peer.close();
    await page.locator('#self-review-form button[type=submit]').click();
    await page.getByText(/다른 화면에서 복기가 바뀌었습니다/).waitFor();
    assert.equal((await drafts()).length,1);
    await page.locator('[data-action="review-home"]').click();
    await page.locator('[data-confirm="ok"]').click();
    await row.click();
    await page.getByText(/저장된 복기가 바뀌었어요/).waitFor();
    assert.equal(await next.inputValue(),'다른 탭에서 저장한 생각');
    assert(await page.locator('#resume-draft').isHidden());
    await page.locator('#draft-copy summary').click();
    assert((await page.locator('#draft-copy pre').textContent()).includes('초안에서만 남긴 생각'));
    await page.locator('.draft-box').evaluate(el=>el.scrollIntoView({block:'center'}));
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await snapshot('cote-draft-390');
    await page.locator('#drop-draft').click();
    await page.locator('[data-confirm="ok"]').click();
    assert.deepEqual(await drafts(),[]);
    assert.equal(await next.inputValue(),'다른 탭에서 저장한 생각');
    console.log('Draft opt-in, reload, markers, explicit deletion, quota failure, stale tab conflict OK');
    assert.deepEqual(errors,[]);
    console.log('Local practice, Java run, review, mobile reload, recording and network isolation OK');
  } finally {await browser.close();}
}
main().catch(err=>{console.error(err);process.exitCode=1}).finally(async()=>{
  if(backend.exitCode===null && backend.signalCode===null){
    const exited=once(backend,'exit');backend.kill('SIGINT');await exited;
  }
  fs.rmSync(temp,{recursive:true,force:true});
});
