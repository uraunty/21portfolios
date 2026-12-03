/* End to end: portal steps and admin receipts, against a real SMTP server
   and a stubbed Global Config. Nothing leaves the machine. */
import net from 'node:net';
import { install, makeDatabase, SUPABASE_URL, SERVICE_KEY } from './fake-postgrest.mjs';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');

/* ---- a throwaway SMTP server that keeps what it is handed ---------------- */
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
    let line;
    while ((line = buf.indexOf('\r\n')) !== -1) {
      const cmd = buf.slice(0, line); buf = buf.slice(line + 2);
      const c = cmd.toUpperCase();
      if (c.startsWith('EHLO') || c.startsWith('HELO')) sock.write('250-test\r\n250 AUTH PLAIN LOGIN\r\n');
      else if (c.startsWith('AUTH')) sock.write('235 ok\r\n');
      else if (c.startsWith('MAIL') || c.startsWith('RCPT')) sock.write('250 OK\r\n');
      else if (c.startsWith('DATA')) { data = true; sock.write('354 go\r\n'); break; }
      else if (c.startsWith('QUIT')) { sock.write('221 bye\r\n'); sock.end(); }
      else sock.write('250 OK\r\n');
    }
  });
  sock.on('error', () => {});
});
await new Promise((r) => smtp.listen(0, '127.0.0.1', r));
const PORT = smtp.address().port;

/* ---- environment --------------------------------------------------------- */
Object.assign(process.env, {
  SMTP_HOST: '127.0.0.1', SMTP_PORT: String(PORT), SMTP_SECURE: 'false',
  GMAIL_USER: 'yahya@example.com', GMAIL_APP_PASSWORD: 'x'.repeat(16),
  MAIL_TO: 'yahya@example.com',
  PORTAL_ADMIN_PASSWORD: 'a-long-enough-admin-password',
  SUPABASE_URL: SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
});

/* ---- the database, in memory, behind the same REST layer the store uses -- */
const db = makeDatabase();
install(db);
db.projects = [{
  id: 1, code_key: 'qxkk98drknfx', code: 'QXKK-98DR-KNFX',
  client: 'Abinci', project: 'Site rebuild', email: 'ismail@abinci.example',
  fee: 2999, starts_on: '6 October 2026', launch_by: '17 November 2026',
  stage: 'design', note: '', updated: '',
  steps: {}, draft: {}, receipts: [],
  created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
}];
const held = () => db.projects[0];

/* ---- harness ------------------------------------------------------------- */
const portal = (await import(ROOT + '/api/portal.js')).default;
const admin  = (await import(ROOT + '/api/admin.js')).default;

function reply() {
  const r = { code: 0, body: null, headers: {} };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
}
const call = async (fn, body) => {
  const res = reply();
  await fn({ method: 'POST', headers: {}, socket: { remoteAddress: '1.2.3.4' }, body }, res);
  return res;
};

const sent = () => {
  const out = inbox.map((raw) => {
    const to = /^To: (.+)$/m.exec(raw)?.[1]?.trim() || '';
    let subject = /^Subject: (.+(?:\r\n[ \t].+)*)$/m.exec(raw)?.[1] || '';
    subject = subject.replace(/\r\n[ \t]/g, '');
    if (/=\?/.test(subject)) {
      subject = subject.replace(/=\?UTF-8\?[QB]\?([^?]*)\?=/gi, (_, enc) =>
        Buffer.from(enc.replace(/_/g, ' ').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), 'binary').toString('utf8'));
    }
    /* Nodemailer encodes the body quoted-printable, so a soft line break can
       land in the middle of the very sentence being asserted on. Decode it
       or the test measures the encoding rather than the message. */
    const body = raw
      .replace(/=\r?\n/g, '')
      .replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
    return { to, subject, hasHtml: /Content-Type: text\/html/.test(raw), hasPng: /image\/png/.test(raw), raw: body };
  });
  inbox.length = 0;
  return out;
};

let bad = 0;
const ok = (label, cond, extra = '') => {
  if (!cond) bad++;
  console.log(`${cond ? '  ok  ' : ' FAIL '} ${label}${extra ? '  ' + extra : ''}`);
};

const PW = process.env.PORTAL_ADMIN_PASSWORD;
const CODE = 'qxkk98drknfx';

console.log('\n— the agreement step —');
let r = await call(portal, {
  action: 'submit', code: CODE, step: 'agreement',
  fields: { 'Signed by': 'Ismail Khan', Email: 'ismail@abinci.example', Company: 'Abinci Ltd' },
  signature: 'data:image/png;base64,' + Buffer.from('fake png bytes').toString('base64'),
});
let mail = sent();
ok('accepted', r.code === 200, JSON.stringify(r.body));
ok('two emails went out', mail.length === 2, `got ${mail.length}`);
ok('client got their copy', mail.some(m => m.to === 'ismail@abinci.example' && /signed agreement/i.test(m.subject)));
ok('client copy is styled HTML', mail.find(m => m.to === 'ismail@abinci.example')?.hasHtml === true);
ok('client copy carries the signature', mail.find(m => m.to === 'ismail@abinci.example')?.hasPng === true);
ok('I got the notification', mail.some(m => m.to === 'yahya@example.com' && /Agreement signed/.test(m.subject)));
ok('my copy says where theirs went', /Their copy went to ismail@abinci\.example/.test(mail.find(m => m.to === 'yahya@example.com')?.raw || ''));

console.log('\n— the deposit step —');
r = await call(portal, { action: 'submit', code: CODE, step: 'deposit', fields: { Paid: 'Yes' } });
mail = sent();
ok('accepted', r.code === 200);
ok('client got an acknowledgement', mail.some(m => m.to === 'ismail@abinci.example' && /Payment noted/.test(m.subject)));
const noted = mail.find(m => m.to === 'ismail@abinci.example')?.raw || '';
ok('it does NOT call itself a receipt', /acknowledgement, not a receipt/i.test(noted));
ok('no signature rides along with it', mail.find(m => m.to === 'ismail@abinci.example')?.hasPng === false);
ok('I am told to check the account first',
   /Check the account, then press Send receipt/.test(mail.find(m => m.to === 'yahya@example.com')?.raw || ''));

console.log('\n— a step with no email on file —');
held().email = '';
r = await call(portal, { action: 'submit', code: CODE, step: 'deposit', fields: {} });
mail = sent();
ok('still accepted', r.code === 200);
ok('only I get mail', mail.length === 1 && mail[0].to === 'yahya@example.com');
ok('and I am told they got nothing', /got no acknowledgement/.test(mail[0].raw));
held().email = 'ismail@abinci.example';
sent();

console.log('\n— issuing a receipt —');
r = await call(admin, { password: PW, action: 'receipt', code: CODE, what: 'deposit', method: 'Bank transfer' });
mail = sent();
ok('accepted', r.code === 200, JSON.stringify(r.body?.error || ''));
ok('numbered 21P-0001', r.body?.receipt?.no === '21P-0001', r.body?.receipt?.no);
ok('for £1500', r.body?.receipt?.amount === 1500, String(r.body?.receipt?.amount));
ok('client got the receipt', mail.some(m => m.to === 'ismail@abinci.example' && /Receipt 21P-0001/.test(m.subject)));
ok('and it is styled HTML', mail.find(m => m.to === 'ismail@abinci.example')?.hasHtml === true);
ok('I got a copy', mail.some(m => m.to === 'yahya@example.com' && /Receipt 21P-0001 sent/.test(m.subject)));
ok('written into the store', held().receipts?.length === 1, JSON.stringify(held().receipts));
ok('the stored record says where it went', held().receipts?.[0]?.to === 'ismail@abinci.example');

console.log('\n— the balance, next —');
r = await call(admin, { password: PW, action: 'receipt', code: CODE, what: 'balance' });
sent();
ok('numbered 21P-0002', r.body?.receipt?.no === '21P-0002', r.body?.receipt?.no);
ok('for £1499', r.body?.receipt?.amount === 1499, String(r.body?.receipt?.amount));
ok('both are on the record', held().receipts?.length === 2);

console.log('\n— what it refuses —');
r = await call(admin, { password: PW, action: 'receipt', code: CODE, what: 'deposit' });
ok('a third receipt that would overpay is refused', r.code === 409 && r.body?.needsForce === true, JSON.stringify(r.body?.error));
ok('nothing was sent', sent().length === 0);
ok('nothing was recorded', held().receipts.length === 2);

r = await call(admin, { password: PW, action: 'receipt', code: CODE, what: 'deposit', force: true });
sent();
ok('and goes through when forced', r.code === 200 && r.body?.receipt?.no === '21P-0003', r.body?.receipt?.no);

held().receipts = [];
held().email = '';
r = await call(admin, { password: PW, action: 'receipt', code: CODE, what: 'deposit' });
ok('no email on file is refused', r.code === 422 && /no email saved/i.test(r.body?.error || ''), r.body?.error);
ok('and sends nothing', sent().length === 0);

held().email = 'ismail@abinci.example';
r = await call(admin, { password: PW, action: 'receipt', code: 'WRONG-CODE-XXXX', what: 'deposit' });
ok('an unknown client is refused', r.code === 404);
r = await call(admin, { password: 'not the password', action: 'receipt', code: CODE });
ok('a wrong password is refused', r.code === 401);
ok('neither sent anything', sent().length === 0);

r = await call(admin, { password: PW, action: 'receipt', code: CODE, what: 'deposit', amount: 99999 });
ok('an amount above the fee is refused', r.code === 422 && /more than/.test(r.body?.error || ''), r.body?.error);

console.log('\n— overrides reach the emailed agreement —');
db.site = [{ which: 'live', data: {
  content: { 'portal.revisions.further-rounds-or': 'Further rounds are two hundred pounds an hour.' },
  seo: {}, settings: {}, work: [],
} }];
held().receipts = [];
await call(portal, { action: 'submit', code: CODE, step: 'agreement',
  fields: { 'Signed by': 'Ismail Khan', Email: 'ismail@abinci.example' },
  signature: 'data:image/png;base64,' + Buffer.from('p').toString('base64') });
mail = sent();
const copy = mail.find(m => m.to === 'ismail@abinci.example')?.raw || '';
const decoded = Buffer.from(copy.split(/\r\n\r\n/).slice(1).join('\r\n\r\n'), 'base64').toString('utf8') + copy;
ok('an admin edit shows up in the signed copy', /two hundred pounds an hour/.test(decoded));
ok('and the untouched clauses are still there', /thirty calendar days/i.test(decoded));

console.log(`\n${bad ? bad + ' FAILED' : 'All checks passed'}\n`);
smtp.close();
process.exit(bad ? 1 : 0);
