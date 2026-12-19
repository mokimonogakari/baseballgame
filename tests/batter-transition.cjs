// From the repo root with Playwright installed: node tests/batter-transition.cjs
// Set BROWSER_CHANNEL=msedge to use Edge. No server or real user profile required.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

// Supply a reproducible fair hit. Both the field view and the scorekeeper use the same play.
const fixture = `
  export * from './engine.js?real';
  import * as real from './engine.js?real';
  let fielding;
  export function pitchContact(state) {
    let seed = 17;
    const rng = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    for (let i=0; i<200; i++) {
      const r = real.pitchContact(state, {type:'fastball',zone:{x:1,y:1},loc:{x:0,y:0}},
        {mode:'meet',pos:{x:0,y:0},timing:0},rng);
      if (!r.state.pending) continue;
      fielding = real.autoField(r.state,r.ball,rng);
      const {event} = real.resolveBattedBall(r.state,r.ball,fielding,rng);
      if (event.kind === 'hit' && event.bases === 1) return r;
    }
    throw Error('No single in test fixture');
  }
  export function autoField() { return fielding; }
`;

async function check(browser, watchPlays, skip, mobile) {
  const page = await browser.newPage({
    viewport: mobile ? {width:390,height:844} : {width:1280,height:720},
    isMobile:mobile, hasTouch:mobile, serviceWorkers:'block'
  });
  try {
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    await page.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.origin!=='http://localhost') return route.abort();
      if(url.pathname==='/js/engine.js' && !url.search)
        return route.fulfill({contentType:'text/javascript',body:fixture});
      const file=path.resolve('.'+(url.pathname==='/'?'/index.html':url.pathname));
      if (!file.startsWith(process.cwd()+path.sep)) return route.abort();
      return route.fulfill({path:file,...(/\.m?js$/.test(file)?{contentType:'text/javascript'}:{})});
    });
    await page.addInitScript(mode=>{
      localStorage.setItem('dokidoki.guideSeen','1');
      localStorage.setItem('dokidoki.settings',JSON.stringify({watchPlays:mode,music:false,sound:false}));
      window.runs=[];
      document.addEventListener('animationstart',e=>{
        if (e.animationName==='bt-run') window.runs.push(document.querySelector('.bt-num').textContent);
      });
    },watchPlays);
    page.setDefaultTimeout(12000);
    await page.goto('http://localhost/');
    await page.click('[data-act="game"]');
    await page.click('.pg-start');
    const snapshot=()=>page.evaluate(()=>{
      const wrap=document.querySelector('[data-ref="batter-wrap"]');
      return {name:document.querySelector('[data-ref="b-name"]').textContent,
        number:wrap.querySelector('.bt-num').textContent,hidden:wrap.hidden,
        running:wrap.matches('.run-out,.jog-out') || !!wrap.querySelector('.drop-bat'),
        runs:window.runs};
    });
    const before=await snapshot();
    if(watchPlays==='all'){
      await page.waitForSelector('.fv');
      if(skip) await page.keyboard.press('z');
    }
    await page.waitForSelector('.overlay.show:has-text("ヒット")');
    await page.waitForTimeout(330);
    const result=await snapshot();
    if(skip) await page.keyboard.press('z');
    await page.waitForSelector('.overlay.show',{state:'hidden'});
    await page.waitForTimeout(120);
    const next=await snapshot();
    console.log({watchPlays,skip,mobile,before,result,next});
    assert.deepEqual(errors,[]);
    assert.equal(result.number,before.number);
    assert.equal(result.name,before.name);
    if (watchPlays==='all') assert.equal(result.hidden,true);
    assert.deepEqual(next.runs,watchPlays==='all'?[]:[before.number]);
    assert.notEqual(next.name,before.name);
    assert.equal(next.hidden,false);
    assert.equal(next.running,false);
    assert.equal(await page.locator('[data-base="0"].on').count(),1);
  } finally { await page.close(); }
}
(async()=>{
  const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL});
  try {
    await Promise.all([check(browser,'all',false,false),check(browser,'all',true,true),
      check(browser,'off',false,false),check(browser,'off',true,true)]);
  } finally { await browser.close(); }
})().catch(err=>{ console.error(err); process.exitCode=1; });
