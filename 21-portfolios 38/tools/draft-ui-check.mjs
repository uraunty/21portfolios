/* Drafts, in a real browser, across three separate profiles.

   The node level checks in track-check.mjs cover what the server does with a
   draft. This covers the part only a browser can answer: that typing lands,
   that an idle page stops writing, that a second device with empty storage
   picks the draft up, and that closing the tab mid sentence saves it before
   the idle timer would have.

   Needs Playwright, which this project does not depend on for anything it
   ships. Install it to run this:  npm i -D playwright

   node tools/draft-ui-check.mjs */

import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
let chromium;
try {
  ({ chromium } = await import('playwright'));
} catch {
  console.log('Playwright is not installed, so the browser checks are skipped.');
  console.log('  npm i -D playwright');
  process.exit(0);
}
const ROOT=new URL('..', import.meta.url).pathname.replace(/\/$/,'');
const T={html:'text/html',css:'text/css',js:'text/javascript',woff2:'font/woff2',svg:'image/svg+xml',jpg:'image/jpeg',png:'image/png',webp:'image/webp',json:'application/json'};

let DRAFT = {};
let writes = 0;
const PROJECT = () => ({
  client:'Abinci', project:'Site rebuild', fee:2999, deposit:1500, balance:1499,
  start:'6 October 2026', launch:'17 November 2026', stage:'design', note:'', updated:'',
  steps:{ agreement:'2026-09-20T10:00:00Z' }, draft: DRAFT,
});

const srv=http.createServer((req,res)=>{
  if(req.url.startsWith('/api/portal')){
    let b=''; req.on('data',c=>b+=c); req.on('end',()=>{
      let j={}; try{ j=JSON.parse(b); }catch{}
      res.setHeader('Content-Type','application/json');
      if (j.action === 'draft') { DRAFT = j.draft || {}; writes++; return res.end('{"ok":true,"saved":true}'); }
      res.end(JSON.stringify({ ok:true, project:PROJECT(), payment:'' }));
    }); return;
  }
  let p=ROOT+req.url.split('?')[0];
  if(!existsSync(p)&&existsSync(p+'.html')) p+='.html';
  if(!existsSync(p)||!statSync(p).isFile()){res.statusCode=404;return res.end('no');}
  res.setHeader('Content-Type',T[p.split('.').pop()]||'application/octet-stream');
  res.end(readFileSync(p));
});
await new Promise(r=>srv.listen(8942,r));

const PINNED = '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';
const b = await chromium.launch(existsSync(PINNED) ? { executablePath: PINNED } : {});
const openPortal = async () => {
  const ctx = await b.newContext({ viewport:{width:1100,height:900} });   // fresh storage every time
  const p = await ctx.newPage();
  p.on('pageerror', e=>console.log('PAGE ERROR:', e.message));
  await p.goto('http://127.0.0.1:8942/portal');
  await p.fill('#code','QXKK-98DR-KNFX');
  await p.click('#openBtn');
  await p.waitForTimeout(700);
  return { ctx, p };
};

let bad = 0;
const ok = (l,c,x='') => { if(!c) bad++; console.log(`${c?'  ok  ':' FAIL '} ${l}${x?'  '+x:''}`); };

// ---- device one: type into the assets form, do not send
console.log('— device one types —');
let { ctx, p } = await openPortal();
await p.click('.step-btn[data-step="assets"]');
await p.fill('#aDomain', 'abinci.uk');
await p.fill('#aGoal', 'Take pre orders before the shop opens');
await p.waitForTimeout(2600);                        // past the 1800ms idle timer
ok('saved after typing stopped', DRAFT.aDomain === 'abinci.uk', JSON.stringify(DRAFT));
ok('the long answer went too', (DRAFT.aGoal||'').startsWith('Take pre orders'));
const afterTyping = writes;
await p.waitForTimeout(1500);
ok('and it does not keep writing when idle', writes === afterTyping, `${writes} vs ${afterTyping}`);
await ctx.close();

// ---- device two: never seen this project, empty storage
console.log('\n— device two picks it up —');
({ ctx, p } = await openPortal());
await p.click('.step-btn[data-step="assets"]');
await p.waitForTimeout(300);
ok('the domain is there', await p.inputValue('#aDomain') === 'abinci.uk');
ok('so is the long answer', (await p.inputValue('#aGoal')).startsWith('Take pre orders'));
ok('and the untouched boxes are still empty', await p.inputValue('#aFiles') === '');

// ---- closing the tab mid-typing, BEFORE the idle timer could fire
console.log('\n— closing the tab mid sentence —');
DRAFT = {}; writes = 0;
await p.fill('#aNotes', 'Half a thought that never got fini');
/* Hidden first, then the event, which is the order a real browser does it.
   Well inside the 1800ms idle timer, so only the flush can save this. */
await p.evaluate(() => {
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
});
await p.waitForTimeout(400);
ok('flushed before the timer could have fired', writes === 1 && DRAFT.aNotes === 'Half a thought that never got fini',
   `writes=${writes} ${JSON.stringify(DRAFT.aNotes)}`);
await ctx.close();

console.log('\n— what device three sees —');
({ ctx, p } = await openPortal());
await p.click('.step-btn[data-step="assets"]');
await p.waitForTimeout(300);
ok('the half sentence survived', (await p.inputValue('#aNotes')).startsWith('Half a thought'),
   await p.inputValue('#aNotes'));
await ctx.close();

await b.close(); srv.close();
console.log(bad ? `\n${bad} FAILED` : '\nAll good');
