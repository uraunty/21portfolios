/* The two tracks the portal shows, end to end.

   Your side is what the client has sent. It used to live in their browser,
   which meant signing on a laptop and opening the portal on a phone showed
   four steps all saying Waiting to somebody who had done all four. It is
   recorded on the project now, so this covers the second device as its own
   case rather than trusting that one device works.

   My side is the stage, which only I move, except for the one place it moves
   itself: a deposit receipt is the moment the money is real, so a project
   still at waiting goes to design.

   Against a throwaway SMTP server and an in memory store. Nothing leaves the
   machine. */

import net from 'node:net';
import { install, makeDatabase, SUPABASE_URL, SERVICE_KEY } from './fake-postgrest.mjs';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');

/* ---- somewhere for the mail to go --------------------------------------- */
const inbox = [];
const smtp = net.createServer((sock) => {
  let data = false, buf = '';
  sock.write('220 test\r\n');
  sock.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    if (data) {
      const end = buf.indexOf('\r\n.\r\n');
      if (end === -1) return;
      inbox.push(buf.slice(0, end));
      buf = buf.slice(end + 5);
      data = false;
      sock.write('250 OK\r\n');
      return;
    }
    let i;
    while ((i = buf.indexOf('\r\n')) !== -1) {
      const c = buf.slice(0, i).toUpperCase();
      buf = buf.slice(i + 2);
      if (c.startsWith('EHLO') || c.startsWith('HELO')) sock.write('250-test\r\n250 AUTH PLAIN\r\n');
      else if (c.startsWith('DATA')) { data = true; sock.write('354 go\r\n'); break; }
      else if (c.startsWith('QUIT')) { sock.write('221 bye\r\n'); sock.end(); }
      else sock.write('250 OK\r\n');
    }
  });
  sock.on('error', () => {});
});
await new Promise((r) => smtp.listen(0, '127.0.0.1', r));

Object.assign(process.env, {
  SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.address().port), SMTP_SECURE: 'false',
  GMAIL_USER: 'yahya@example.com', GMAIL_APP_PASSWORD: 'x'.repeat(16),
  MAIL_TO: 'yahya@example.com',
  PORTAL_ADMIN_PASSWORD: 'a-long-enough-admin-password',
  SUPABASE_URL: SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
});

const CODE = 'QXKK-98DR-KNFX';
const db = makeDatabase();
install(db);

/* Seeded straight into the table, the way a row really sits there. */
const seed = () => {
  db.projects = [{
    id: 1, code_key: 'qxkk98drknfx', code: CODE,
    client: 'Abinci', project: 'Site rebuild', email: 'ismail@abinci.example',
    fee: 2999, starts_on: '6 October 2026', launch_by: '17 November 2026',
    stage: 'waiting', note: '', updated: '',
    steps: {}, draft: {}, receipts: [],
    created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  }];
};
seed();
const held = () => {
  const r = db.projects[0];
  return { ...r, start: r.starts_on, launch: r.launch_by };
};

const portal = (await import(ROOT + '/api/portal.js')).default;
const admin = (await import(ROOT + '/api/admin.js')).default;

const call = async (fn, body) => {
  const r = { code: 0, body: null, setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await fn({ method: 'POST', headers: {}, socket: { remoteAddress: '1.2.3.4' }, body }, r);
  return r;
};
const PW = process.env.PORTAL_ADMIN_PASSWORD;

let bad = 0;
const ok = (label, cond, extra = '') => {
  if (!cond) bad++;
  console.log(`${cond ? '  ok  ' : ' FAIL '} ${label}${extra ? '  ' + extra : ''}`);
};

/* ---- your side ----------------------------------------------------------- */
console.log('\n— the client sends a step —');
let r = await call(portal, {
  action: 'submit', code: CODE, step: 'agreement',
  fields: { 'Signed by': 'Ismail Khan', Email: 'ismail@abinci.example' },
  signature: 'data:image/png;base64,' + Buffer.from('p').toString('base64'),
});
inbox.length = 0;
ok('accepted', r.code === 200, JSON.stringify(r.body && r.body.error));
ok('written onto the project', Boolean(held().steps.agreement), JSON.stringify(held().steps));
ok('and handed back to the page', Boolean(r.body.steps && r.body.steps.agreement));
ok('the others are untouched', Object.keys(held().steps).join() === 'agreement', Object.keys(held().steps).join());

console.log('\n— the same client, on a different device —');
/* A second device has an empty localStorage, so the only thing that can tell
   it the agreement is done is what open hands back. */
r = await call(portal, { action: 'open', code: CODE });
ok('the code still opens', r.code === 200);
ok('and the step comes with it', r.body.project.steps.agreement === held().steps.agreement,
   JSON.stringify(r.body.project.steps));

console.log('\n— a browser that remembers more than the store —');
/* Exactly the case that turned up live: steps finished before any of this
   was being recorded, sitting in one browser and nowhere else. */
db.projects[0].steps = {};
r = await call(portal, { action: 'steps', code: CODE, done: ['agreement', 'assets'] });
ok('taken', r.code === 200, JSON.stringify(r.body));
ok('both are on the project now', Object.keys(held().steps).sort().join() === 'agreement,assets',
   JSON.stringify(held().steps));
r = await call(portal, { action: 'open', code: CODE });
ok('and the next device sees them', Object.keys(r.body.project.steps).sort().join() === 'agreement,assets');

console.log('\n— but a browser can never take one away —');
const had = held().steps.agreement;
r = await call(portal, { action: 'steps', code: CODE, done: ['deposit'] });
ok('the new one is added', Boolean(held().steps.deposit));
ok('the old ones are untouched', held().steps.agreement === had, held().steps.agreement);
ok('a claim of nothing removes nothing',
   (await call(portal, { action: 'steps', code: CODE, done: [] }),
    Object.keys(held().steps).sort().join() === 'agreement,assets,deposit'),
   JSON.stringify(Object.keys(held().steps)));

console.log('\n— and it cannot invent a step that does not exist —');
await call(portal, { action: 'steps', code: CODE, done: ['launch', 'admin', '__proto__'] });
ok('nothing unknown got in',
   Object.keys(held().steps).sort().join() === 'agreement,assets,deposit',
   JSON.stringify(Object.keys(held().steps)));

db.projects[0].steps = {};
await call(portal, {
  action: 'submit', code: CODE, step: 'agreement',
  fields: { 'Signed by': 'Ismail Khan', Email: 'ismail@abinci.example' },
  signature: 'data:image/png;base64,' + Buffer.from('p').toString('base64'),
});
inbox.length = 0;

console.log('\n— a step that fails to record still counts —');
const good = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  /* The database refuses a write while the mail still goes. */
  if (String(url).startsWith(SUPABASE_URL) && (opts?.method || 'GET') !== 'GET') {
    return new Response('{"message":"nope"}', { status: 500 });
  }
  return good(url, opts);
};
r = await call(portal, { action: 'submit', code: CODE, step: 'assets', fields: { Domain: 'abinci.uk' } });
inbox.length = 0;
globalThis.fetch = good;
ok('the client is still told it sent', r.code === 200 && r.body.ok === true);
ok('and the page is told so too', r.body.steps.assets !== undefined, JSON.stringify(r.body.steps));
ok('the store did not take it, which is survivable', held().steps.assets === undefined);

/* put it back the ordinary way */
await call(portal, { action: 'submit', code: CODE, step: 'assets', fields: { Domain: 'abinci.uk' } });
inbox.length = 0;

/* ---- my side ------------------------------------------------------------- */
console.log('\n— moving the stage by hand —');
const stamped = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'Europe/London' });
r = await call(admin, {
  password: PW, action: 'save',
  projects: [{ ...held(), stage: 'build', steps: {} }],
});
ok('saved', r.code === 200, JSON.stringify(r.body && r.body.error));
ok('the date stamped itself', held().updated === stamped, held().updated);
ok('and the steps survived the admin form', Object.keys(held().steps).sort().join() === 'agreement,assets',
   JSON.stringify(held().steps));

console.log('\n— a date typed by hand wins —');
r = await call(admin, {
  password: PW, action: 'save',
  projects: [{ ...held(), stage: 'review', updated: 'Whenever I say' }],
});
ok('what was typed is kept', held().updated === 'Whenever I say', held().updated);

console.log('\n— the deposit receipt moves a waiting project —');
db.projects[0].stage = 'waiting';
db.projects[0].updated = '';
r = await call(admin, { password: PW, action: 'receipt', code: CODE, what: 'deposit' });
inbox.length = 0;
ok('receipt sent', r.code === 200, JSON.stringify(r.body && r.body.error));
ok('the stage moved to design', held().stage === 'design', held().stage);
ok('the client sees a date with it', held().updated === stamped, held().updated);
ok('and the page is told to say so', r.body.receipt.advanced === 'design');

console.log('\n— but never moves one that is further on —');
db.projects[0].stage = 'review';
db.projects[0].receipts = [];
r = await call(admin, { password: PW, action: 'receipt', code: CODE, what: 'balance' });
inbox.length = 0;
ok('receipt sent', r.code === 200, JSON.stringify(r.body && r.body.error));
ok('the stage is left alone', held().stage === 'review', held().stage);
ok('and nothing claims otherwise', !r.body.receipt.advanced);

console.log('\n— the portal shows what the admin set —');
r = await call(portal, { action: 'open', code: CODE });
ok('the stage comes through', r.body.project.stage === 'review', r.body.project.stage);
ok('with the steps alongside', Object.keys(r.body.project.steps).sort().join() === 'agreement,assets');

/* ---- drafts -------------------------------------------------------------- */
console.log('\n— a half filled form —');
db.projects[0].steps = {};
db.projects[0].draft = {};
r = await call(portal, {
  action: 'draft', code: CODE,
  draft: { aDomain: 'abinci.uk', aGoal: 'Take pre orders', fNotes: 'Later' },
});
ok('kept', r.code === 200 && r.body.saved === true, JSON.stringify(r.body));
ok('on the project', held().draft.aDomain === 'abinci.uk', JSON.stringify(held().draft));

console.log('\n— picked up on another device —');
r = await call(portal, { action: 'open', code: CODE });
ok('comes back with the project', r.body.project.draft.aGoal === 'Take pre orders',
   JSON.stringify(r.body.project.draft));

console.log('\n— only the named fields survive —');
r = await call(portal, {
  action: 'draft', code: CODE,
  draft: { aDomain: 'abinci.uk', stage: 'live', fee: 1, code: 'HACK', receipts: [{ no: 'x' }] },
});
/* Merged now, so the earlier fields are still there. What matters is that
   nothing arrived that is not a draft field. */
ok('nothing unknown got in',
   Object.keys(held().draft).every((k) => ['aDomain', 'aGoal', 'fNotes', 'aNotes', 'signName'].includes(k)),
   JSON.stringify(Object.keys(held().draft)));
ok('the stage is untouched', held().stage === 'review', held().stage);
ok('the fee is untouched', held().fee === 2999, String(held().fee));
ok('the code is untouched', held().code === CODE, held().code);

console.log('\n— an enormous answer is capped —');
await call(portal, { action: 'draft', code: CODE, draft: { aNotes: 'x'.repeat(99999) } });
ok('cut to 4000', held().draft.aNotes.length === 4000, String(held().draft.aNotes.length));

console.log('\n— sending a step clears only its own draft —');
await call(portal, {
  action: 'draft', code: CODE,
  draft: { aDomain: 'abinci.uk', aGoal: 'Pre orders', fNotes: 'Keep me', signName: 'Keep me too' },
});
r = await call(portal, { action: 'submit', code: CODE, step: 'assets', fields: { Domain: 'abinci.uk' } });
inbox.length = 0;
ok('sent', r.code === 200);
ok('the assets fields are gone', held().draft.aDomain === undefined && held().draft.aGoal === undefined,
   JSON.stringify(held().draft));
ok('the feedback note is still there', held().draft.fNotes === 'Keep me', JSON.stringify(held().draft));
ok('and so is the signing name', held().draft.signName === 'Keep me too');

console.log('\n— two tabs cannot wipe each other —');
db.projects[0].draft = {};
/* One tab fills the goal. */
await call(portal, { action: 'draft', code: CODE, draft: { aGoal: 'Take pre orders' } });
/* Another, open since before that, fills only the domain. It never touched
   the goal, so it does not send one. */
await call(portal, { action: 'draft', code: CODE, draft: { aDomain: 'abinci.uk' } });
ok('the goal survived the other tab', held().draft.aGoal === 'Take pre orders', JSON.stringify(held().draft));
ok('and the domain landed', held().draft.aDomain === 'abinci.uk');

console.log('\n— but clearing a box on purpose still clears it —');
await call(portal, { action: 'draft', code: CODE, draft: { aGoal: '' } });
ok('the goal is gone', held().draft.aGoal === undefined, JSON.stringify(held().draft));
ok('the domain is untouched', held().draft.aDomain === 'abinci.uk');

console.log('\n— a wrong code cannot read or write a draft —');
const untouched = JSON.stringify(held().draft);
r = await call(portal, { action: 'draft', code: 'ZZZZ-ZZZZ-ZZZZ', draft: { aDomain: 'no' } });
ok('refused', r.code === 401, String(r.code));
ok('nothing changed', JSON.stringify(held().draft) === untouched, JSON.stringify(held().draft));

console.log(bad ? `\n${bad} FAILED\n` : '\nAll good\n');
smtp.close();
process.exit(bad ? 1 : 0);
