/* The portal's Maintenance tab, in a real browser.

   tools/billing-check.mjs covers what the server does with a plan. This
   covers what only a browser can answer: that the tab opens when it should
   and not before, that the buttons are off for the right reason and say so,
   that pressing one goes to Stripe, and that coming back, in the same tab or
   a new one, lands on the plan with the address tidied so a refresh cannot
   confirm it twice. The server and Stripe's two pages are played by the test.

   Needs Playwright, which this project does not depend on for anything it
   ships. Install it to run this:  npm i -D playwright

   node tools/plan-ui-check.mjs */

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
const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const T = { html: 'text/html', css: 'text/css', js: 'text/javascript', woff2: 'font/woff2', svg: 'image/svg+xml',
  jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', json: 'application/json' };

/* The site's own files. The API is not served here: each test answers it. */
const srv = http.createServer((req, res) => {
  /* Clean URLs, the way vercel.json has Vercel serve them: /portal is portal.html. */
  let p = ROOT + decodeURIComponent(req.url.split('?')[0]);
  if (!existsSync(p) && existsSync(p + '.html')) p += '.html';
  if (!existsSync(p) || !statSync(p).isFile()) { res.statusCode = 404; return res.end('no'); }
  res.setHeader('Content-Type', T[p.split('.').pop()] || 'application/octet-stream');
  res.end(readFileSync(p));
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${srv.address().port}`;
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});

let bad = 0;
const ok = (label, cond, extra = '') => { if (!cond) bad++; console.log(`${cond ? '  ok  ' : ' FAIL '} ${label}${extra ? '  ' + extra : ''}`); };

const baseProject = (over = {}) => ({
  client: 'Abinci', project: 'Site rebuild', fee: 2999, deposit: 1500, balance: 1499,
  start: '6 October 2026', launch: '17 November 2026', stage: 'live', note: '', updated: '',
  steps: {}, draft: {}, plan: null, plans: { online: true, stageOk: true }, ...over,
});

/* The server, played by the test: every call the page makes to /api/portal
   is answered from here, and recorded. */
async function page(ctx, handlers) {
  const pg = await ctx.newPage();
  const calls = [];
  const errors = [];
  pg.on('pageerror', e => errors.push(e.message));
  pg.on('console', m => { if (m.type() === 'error' && !/404|ERR_/.test(m.text())) errors.push(m.text()); });
  await pg.route('**/api/portal', async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    calls.push(body);
    const h = handlers[body.action];
    const out = typeof h === 'function' ? await h(body, calls) : h;
    await route.fulfill({ status: out?.status || 200, contentType: 'application/json', body: JSON.stringify(out?.body ?? out) });
  });
  await pg.route('**/api/content**', route => route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true,"content":{},"seo":{},"settings":{},"work":[]}' }));
  // Stripe's checkout and billing pages, stood in for by a blank page
  await pg.route('https://checkout.stripe.com/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<title>Stripe Checkout</title>stripe' }));
  await pg.route('https://billing.stripe.com/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<title>Stripe Billing</title>billing' }));
  return { pg, calls, errors };
}
const openWith = async (pg, code = 'QXKK-98DR-KNFX') => {
  await pg.fill('#code', code);
  await pg.click('#openBtn');
  await pg.waitForSelector('#app:not([hidden])');
  await pg.waitForTimeout(600);
};
const tabState = pg => pg.evaluate(() => {
  const b = document.querySelector('.step-btn[data-step="maintenance"]');
  return { disabled: b.disabled, lockHidden: b.querySelector('.lock').hidden };
});

console.log('\n— a live site, no plan yet —');
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const { pg, calls, errors } = await page(ctx, {
    open: { ok: true, project: baseProject() },
    subscribe: { ok: true, url: 'https://checkout.stripe.com/c/pay/cs_test_abc123abc123abc' },
  });
  await pg.goto(BASE + '/portal');
  await openWith(pg);
  const tab = await tabState(pg);
  ok('the Maintenance tab is open for a live site, with no steps done', !tab.disabled && tab.lockHidden, JSON.stringify(tab));
  await pg.click('.step-btn[data-step="maintenance"]');
  await pg.waitForTimeout(300);
  const st = await pg.evaluate(() => ({
    pickShown: !document.querySelector('#planPick').hidden,
    nowShown: !document.querySelector('#planNow').hidden,
    btns: [...document.querySelectorAll('[data-subscribe]')].map(b => b.disabled),
    gate: document.querySelector('#planGate').hidden,
  }));
  ok('the plan is shown', st.pickShown && !st.nowShown);
  ok('one button, and it can be pressed', st.btns.length === 1 && st.btns[0] === false, JSON.stringify(st.btns));
  const keys = await pg.evaluate(() => document.querySelector('.plan-keys')?.textContent || '');
  ok('it says what access will be needed, and never to type keys in', /Stripe/.test(keys) && /Never type a password, key or secret/.test(keys));
  ok('no gate note', st.gate === true);

  await Promise.all([
    pg.waitForURL(/checkout\.stripe\.com/),
    pg.click('[data-subscribe="partner"]'),
  ]);
  const sent = calls.find(c => c.action === 'subscribe');
  ok('Start Partner asks the server for Partner, with the code', sent?.plan === 'partner' && sent?.code === 'QXKK-98DR-KNFX');
  ok('and goes to Stripe', /checkout\.stripe\.com/.test(pg.url()));
  const opensBefore = calls.filter(c => c.action === 'open').length;

  console.log('\n— back from paying, same tab —');
  let tries = 0;
  const handlers2 = {
    open: { ok: true, project: baseProject() },
    billing: () => (++tries < 2 ? { ok: true, pending: true }
      : { ok: true, plan: { plan: 'partner', name: 'Partner', status: 'active', amount: 24900,
          since: new Date().toISOString(), renews: new Date(Date.now() + 30 * 864e5).toISOString(),
          minimum: new Date(Date.now() + 91 * 864e5).toISOString(), ends: '', live: true } }),
  };
  await pg.unroute('**/api/portal');
  await pg.route('**/api/portal', async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    calls.push(body);
    const h = handlers2[body.action];
    const out = typeof h === 'function' ? h(body) : h;
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(out) });
  });
  await pg.goto(BASE + '/portal?billing=done&session_id=cs_test_abc123abc123abc');
  await pg.waitForFunction(() => !document.querySelector('#planNow').hidden, null, { timeout: 12000 });
  await pg.waitForTimeout(300);
  const back = await pg.evaluate(() => ({
    gateGone: document.querySelector('#gate').hidden || document.querySelector('#gate').classList.contains('gone'),
    panel: document.querySelector('.panel.on')?.dataset.panel,
    name: document.querySelector('#planName').textContent,
    state: document.querySelector('#planState').textContent,
    facts: [...document.querySelectorAll('#planFacts div')].map(d => d.textContent),
    msg: document.querySelector('[data-msg="plan"]').textContent,
    pick: document.querySelector('#planPick').hidden,
    url: location.href,
    trip: sessionStorage.getItem('portal:trip'),
  }));
  ok('opened itself without asking for the code', back.gateGone);
  const reopened = calls.filter(c => c.action === 'open').slice(opensBefore)[0];
  ok('using the code kept for the trip, typed by nobody', reopened?.code === 'QXKK-98DR-KNFX', JSON.stringify(reopened));
  ok('and landed on Maintenance', back.panel === 'maintenance', back.panel);
  ok('asked again while Stripe was settling', calls.filter(c => c.action === 'billing').length === 2);
  ok('with the session from the address', calls.find(c => c.action === 'billing')?.session === 'cs_test_abc123abc123abc');
  ok('shows Partner, running', back.name === 'Partner' && back.state === 'Running', `${back.name} / ${back.state}`);
  ok('with the price and the next payment', back.facts.some(f => /£249/.test(f)) && back.facts.some(f => /^Next payment/.test(f)), JSON.stringify(back.facts));
  ok('and when the minimum term is up', back.facts.some(f => /^Minimum term until/.test(f)), JSON.stringify(back.facts));
  const note = await pg.evaluate(() => document.querySelector('#planNote').hidden ? '' : document.querySelector('#planNote').textContent);
  ok('saying cancelling opens after it', /first three months/.test(note), note);
  ok('the two plans are put away', back.pick === true);
  ok('says what happened', /You are on Partner/.test(back.msg), back.msg);
  ok('the address is tidied, so a refresh does not confirm twice', !/billing=|session_id/.test(back.url), back.url);
  ok('and the kept code is gone', back.trip === null);

  console.log('\n— manage billing —');
  handlers2.manage = { ok: true, url: 'https://billing.stripe.com/p/session/test_xyz' };
  await Promise.all([pg.waitForURL(/billing\.stripe\.com/), pg.click('#planManage')]);
  ok('Manage billing goes to Stripe\'s billing page', /billing\.stripe\.com/.test(pg.url()));
  ok('errors in the page', errors.length === 0, JSON.stringify(errors));
  await ctx.close();
}

console.log('\n— a site still in design —');
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const { pg } = await page(ctx, { open: { ok: true, project: baseProject({ stage: 'design', plans: { online: true, stageOk: false } }) } });
  await pg.goto(BASE + '/portal');
  await openWith(pg);
  let tab = await tabState(pg);
  ok('before the deposit, Maintenance is locked', tab.disabled === true);
  await ctx.close();

  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const { pg: pg2 } = await page(ctx2, { open: { ok: true, project: baseProject({ stage: 'design', steps: { agreement: 'x', assets: 'x', deposit: 'x' }, plans: { online: true, stageOk: false } }) } });
  await pg2.goto(BASE + '/portal');
  await openWith(pg2);
  tab = await tabState(pg2);
  ok('after the deposit it opens', tab.disabled === false);
  await pg2.click('.step-btn[data-step="maintenance"]');
  const st = await pg2.evaluate(() => ({
    btns: [...document.querySelectorAll('[data-subscribe]')].map(b => b.disabled),
    gate: document.querySelector('#planGate').hidden ? '' : document.querySelector('#planGate').textContent,
  }));
  ok('but the plans cannot be started yet', st.btns.every(Boolean));
  ok('and it says why', /ready to launch/.test(st.gate), st.gate);
  await ctx2.close();
}

console.log('\n— Stripe not set up —');
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const { pg } = await page(ctx, { open: { ok: true, project: baseProject({ plans: { online: false, stageOk: true } }) } });
  await pg.goto(BASE + '/portal');
  await openWith(pg);
  await pg.click('.step-btn[data-step="maintenance"]');
  const st = await pg.evaluate(() => ({
    btns: [...document.querySelectorAll('[data-subscribe]')].map(b => b.disabled),
    gate: document.querySelector('#planGate').textContent,
  }));
  ok('buttons are off, and it says to email', st.btns.every(Boolean) && /Email me/.test(st.gate), st.gate);
  await ctx.close();
}

console.log('\n— a payment failing, on a phone —');
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const { pg, errors } = await page(ctx, { open: { ok: true, project: baseProject({
    plan: { plan: 'partner', name: 'Partner', status: 'past_due', amount: 24900, since: '2026-06-01T10:00:00.000Z', renews: '2026-10-01T10:00:00.000Z', minimum: '2026-09-01T10:00:00.000Z', ends: '', live: true },
  }) } });
  await pg.goto(BASE + '/portal');
  await openWith(pg);
  await pg.click('.step-btn[data-step="maintenance"]');
  await pg.waitForTimeout(400);
  const st = await pg.evaluate(() => ({
    tag: document.querySelector('#planState').textContent,
    tagBad: document.querySelector('#planState').classList.contains('bad'),
    note: document.querySelector('#planNote').hidden ? '' : document.querySelector('#planNote').textContent,
    overflow: document.documentElement.scrollWidth - innerWidth,
  }));
  ok('says the payment failed, in red', st.tag === 'Payment failed' && st.tagBad, st.tag);
  ok('and what to do about it', /Manage billing/.test(st.note), st.note);
  ok('no sideways scroll on a phone', st.overflow <= 0, String(st.overflow));
  ok('errors in the page', errors.length === 0, JSON.stringify(errors));
  await ctx.close();
}

console.log('\n— a phone choosing a plan —');
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const { pg } = await page(ctx, { open: { ok: true, project: baseProject() } });
  await pg.goto(BASE + '/portal');
  await openWith(pg);
  await pg.click('.step-btn[data-step="maintenance"]');
  await pg.waitForTimeout(500);
  const overflow = await pg.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  ok('no sideways scroll', overflow <= 0, String(overflow));
  await ctx.close();
}

console.log('\n— coming back in a different tab, and cancelling —');
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const { pg, calls } = await page(ctx, { open: { ok: true, project: baseProject() } });
  await pg.goto(BASE + '/portal?billing=cancelled');
  await pg.waitForTimeout(500);
  const gateShown = await pg.evaluate(() => !document.querySelector('#gate').hidden && !document.querySelector('#gate').classList.contains('gone'));
  ok('with no kept code, it asks for one as usual', gateShown);
  await openWith(pg);
  await pg.waitForTimeout(300);
  const st = await pg.evaluate(() => ({
    panel: document.querySelector('.panel.on')?.dataset.panel,
    msg: document.querySelector('[data-msg="plan"]').textContent,
    url: location.href,
  }));
  ok('then lands on Maintenance', st.panel === 'maintenance');
  ok('and says nothing was taken', /Nothing was taken/.test(st.msg), st.msg);
  ok('without asking Stripe anything', !calls.some(c => c.action === 'billing'));
  ok('address tidied', !/billing=/.test(st.url));
  await ctx.close();
}

console.log(`\n${bad ? bad + ' FAILED' : 'All good'}\n`);
await browser.close();
srv.close();
process.exit(bad ? 1 : 0);
