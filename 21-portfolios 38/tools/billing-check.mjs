/* Maintenance plans, end to end: the portal starting a checkout, the client
   coming back from it, Stripe's webhook, the billing page, and what the admin
   page can and cannot do to a plan.

   Stripe, the database and the mail server are all stand-ins running in this
   process, so nothing leaves the machine and no money moves. The Stripe one
   answers the calls the site makes in the shapes the real API uses, both the
   old and the 2025 ones, and refuses a wrong key the way the real one does.
   What it cannot prove is that Stripe agrees; that is what the admin page's
   Check button is for, against the real account. */
import net from 'node:net';
import { Readable } from 'node:stream';
import { createHmac, randomBytes } from 'node:crypto';
import { install, makeDatabase, SUPABASE_URL, SERVICE_KEY } from './fake-postgrest.mjs';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');

/* ---- mail ---------------------------------------------------------------- */
const inbox = [];
const smtp = net.createServer((sock) => {
  let data = false, buf = '';
  sock.write('220 test\r\n');
  sock.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    if (data) {
      const end = buf.indexOf('\r\n.\r\n');
      if (end === -1) return;
      inbox.push(buf.slice(0, end)); buf = buf.slice(end + 5); data = false;
      sock.write('250 OK\r\n'); return;
    }
    let line;
    while ((line = buf.indexOf('\r\n')) !== -1) {
      const c = buf.slice(0, line).toUpperCase(); buf = buf.slice(line + 2);
      if (c.startsWith('EHLO') || c.startsWith('HELO')) sock.write('250-test\r\n250 AUTH PLAIN LOGIN\r\n');
      else if (c.startsWith('AUTH')) sock.write('235 ok\r\n');
      else if (c.startsWith('DATA')) { data = true; sock.write('354 go\r\n'); break; }
      else if (c.startsWith('QUIT')) { sock.write('221 bye\r\n'); sock.end(); }
      else sock.write('250 OK\r\n');
    }
  });
  sock.on('error', () => {});
});
await new Promise((r) => smtp.listen(0, '127.0.0.1', r));

const decodeSubject = (raw) => {
  let s = /^Subject: (.+(?:\r\n[ \t].+)*)$/m.exec(raw)?.[1] || '';
  /* A long subject is folded into several encoded words, and the space
     between two of them is not part of the subject (RFC 2047). Without
     dropping it the test reads "a mont h" where every mail client shows
     "a month". */
  s = s.replace(/\r\n[ \t]/g, ' ').replace(/\?=\s+=\?/g, '?==?');
  return s.replace(/=\?UTF-8\?([QB])\?([^?]*)\?=/gi, (_, kind, enc) => kind.toUpperCase() === 'B'
    ? Buffer.from(enc, 'base64').toString('utf8')
    : Buffer.from(enc.replace(/_/g, ' ').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), 'binary').toString('utf8'));
};
const settle = () => new Promise((r) => setTimeout(r, 60));
async function mail() {
  await settle();
  const out = inbox.map((raw) => ({
    to: /^To: (.+)$/m.exec(raw)?.[1]?.trim() || '',
    subject: decodeSubject(raw),
    body: raw.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))),
  }));
  inbox.length = 0;
  return out;
}

/* ---- environment --------------------------------------------------------- */
const STRIPE_KEY = 'sk_test_' + 'x'.repeat(24);
const WHSEC = 'whsec_' + randomBytes(24).toString('hex');
const PRICE = { partner: 'price_PartnerMonthly22' };
const PORTAL = { minimum: 'bpc_FirstThreeMonths1', standard: 'bpc_AfterThreeMonths1' };
Object.assign(process.env, {
  SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.address().port), SMTP_SECURE: 'false',
  GMAIL_USER: 'yahya@example.com', GMAIL_APP_PASSWORD: 'x'.repeat(16), MAIL_TO: 'yahya@example.com',
  PORTAL_ADMIN_PASSWORD: 'a-long-enough-admin-password',
  SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
  STRIPE_SECRET_KEY: STRIPE_KEY, STRIPE_WEBHOOK_SECRET: WHSEC,
  STRIPE_PRICE_PARTNER: PRICE.partner,
  STRIPE_PORTAL_MINIMUM: PORTAL.minimum, STRIPE_PORTAL_STANDARD: PORTAL.standard,
});

/* ---- the database -------------------------------------------------------- */
const db = makeDatabase();
install(db);

/* ---- Stripe -------------------------------------------------------------- */
const S = { sessions: {}, subs: {}, customers: 0, calls: [], portalOn: false, newShape: true };
const rid = (n) => randomBytes(n).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, n).padEnd(n, 'q');
const prices = {
  [PRICE.partner]:  { id: PRICE.partner,  object: 'price', active: true, currency: 'gbp', unit_amount: 24900, type: 'recurring', recurring: { interval: 'month', interval_count: 1 }, livemode: false },
};
/* The two billing pages, as the admin check reads them back. */
const portals = {
  [PORTAL.minimum]:  { id: PORTAL.minimum,  object: 'billing_portal.configuration', active: true, features: { subscription_cancel: { enabled: false, mode: 'at_period_end' } } },
  [PORTAL.standard]: { id: PORTAL.standard, object: 'billing_portal.configuration', active: true, features: { subscription_cancel: { enabled: true,  mode: 'at_period_end' } } },
};
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const nope = (status, message, code = '') => json(status, { error: { message, code, type: 'invalid_request_error' } });

function subscriptionFor(session) {
  const now = Math.floor(Date.now() / 1000);
  const end = now + 30 * 86400;
  const price = prices[session.params['line_items[0][price]']];
  const sub = {
    id: 'sub_' + rid(14), object: 'subscription', status: 'active', livemode: false,
    customer: session.customer || ('cus_' + rid(14)),
    created: now, start_date: now, cancel_at_period_end: false, cancel_at: null, canceled_at: null, ended_at: null,
    metadata: {
      project: session.params['subscription_data[metadata][project]'],
      plan: session.params['subscription_data[metadata][plan]'],
    },
    items: { data: [{ id: 'si_' + rid(10), price: { ...price } }] },
  };
  /* 2025 and later keep the billing period on the item; before that, on the
     subscription. Both are exercised. */
  if (S.newShape) sub.items.data[0].current_period_end = end;
  else sub.current_period_end = end;
  S.subs[sub.id] = sub;
  return sub;
}

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, opts = {}) => {
  const href = String(input);
  if (!href.startsWith('https://api.stripe.com/v1/')) return realFetch(input, opts);
  if ((opts.headers || {}).Authorization !== `Bearer ${STRIPE_KEY}`) return nope(401, 'Invalid API Key provided');

  const u = new URL(href);
  const path = u.pathname.replace('/v1/', '');
  const method = opts.method || 'GET';
  const params = Object.fromEntries(new URLSearchParams(opts.body || ''));
  S.calls.push({ method, path, params, query: Object.fromEntries(u.searchParams) });

  let m;
  if (method === 'POST' && path === 'checkout/sessions') {
    if (!prices[params['line_items[0][price]']]) return nope(400, 'No such price', 'resource_missing');
    const id = 'cs_test_' + rid(40);
    S.sessions[id] = {
      id, object: 'checkout.session', mode: params.mode, status: 'open', livemode: false,
      client_reference_id: params.client_reference_id || null,
      metadata: { project: params['metadata[project]'], plan: params['metadata[plan]'] },
      customer: params.customer || null, customer_details: null, subscription: null,
      url: `https://checkout.stripe.com/c/pay/${id}`, params,
    };
    return json(200, S.sessions[id]);
  }
  if (method === 'GET' && (m = /^checkout\/sessions\/(cs_[A-Za-z0-9_]+)$/.exec(path))) {
    const s = S.sessions[m[1]];
    if (!s) return nope(404, `No such checkout.session: '${m[1]}'`, 'resource_missing');
    const expand = u.searchParams.get('expand[0]') === 'subscription';
    const { params: _p, ...pub } = s;
    return json(200, { ...pub, subscription: s.subscription && expand ? S.subs[s.subscription] : s.subscription });
  }
  if (method === 'GET' && (m = /^subscriptions\/(sub_[A-Za-z0-9]+)$/.exec(path))) {
    return S.subs[m[1]] ? json(200, S.subs[m[1]]) : nope(404, `No such subscription: '${m[1]}'`, 'resource_missing');
  }
  if (method === 'GET' && (m = /^prices\/(price_[A-Za-z0-9]+)$/.exec(path))) {
    return prices[m[1]] ? json(200, prices[m[1]]) : nope(404, `No such price: '${m[1]}'`, 'resource_missing');
  }
  if (method === 'POST' && path === 'billing_portal/sessions') {
    if (!S.portalOn) {
      return nope(400, "You can't create a portal session in test mode until you save your customer portal settings in test mode at https://dashboard.stripe.com/test/settings/billing/portal.");
    }
    return json(200, { id: 'bps_' + rid(12), url: `https://billing.stripe.com/p/session/test_${rid(20)}`, customer: params.customer });
  }
  if (method === 'GET' && (m = /^billing_portal\/configurations\/(bpc_[A-Za-z0-9]+)$/.exec(path))) {
    return portals[m[1]] ? json(200, portals[m[1]]) : nope(404, `No such configuration: '${m[1]}'`, 'resource_missing');
  }
  return nope(404, `Unrecognized request URL (${method}: /v1/${path})`);
};

/* The customer paying on Stripe's page. */
function pay(sessionId, { email = 'ismail@abinci.example' } = {}) {
  const s = S.sessions[sessionId];
  const sub = subscriptionFor(s);
  s.status = 'complete';
  s.subscription = sub.id;
  s.customer = sub.customer;
  s.customer_details = { email };
  return sub;
}

/* ---- the site ------------------------------------------------------------ */
const portal = (await import(ROOT + '/api/portal.js')).default;
const admin  = (await import(ROOT + '/api/admin.js')).default;
const hook   = (await import(ROOT + '/api/stripe.js')).default;

function reply() {
  const r = { code: 0, body: null, headers: {} };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
}
const call = async (fn, body, headers = {}) => {
  const res = reply();
  await fn({ method: 'POST', headers: { host: '21portfolios.uk', ...headers }, socket: { remoteAddress: '9.9.9.9' }, body }, res);
  return res;
};

/* A webhook, as Vercel hands it over: a stream of the exact bytes, signed. */
const sign = (payload, { t = Math.floor(Date.now() / 1000), secret = WHSEC } = {}) =>
  `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${payload}`).digest('hex')}`;
async function webhook(event, { signature } = {}) {
  const payload = JSON.stringify(event);
  const req = Readable.from([Buffer.from(payload)]);
  req.method = 'POST';
  req.headers = { 'stripe-signature': signature ?? sign(payload) };
  const res = reply();
  await hook(req, res);
  return res;
}
const evt = (type, object) => ({ id: 'evt_' + rid(14), object: 'event', type, data: { object } });

let bad = 0;
const ok = (label, cond, extra = '') => {
  if (!cond) bad++;
  console.log(`${cond ? '  ok  ' : ' FAIL '} ${label}${extra ? '  ' + extra : ''}`);
};

/* ---- two clients --------------------------------------------------------- */
const PW = process.env.PORTAL_ADMIN_PASSWORD;
let r = await call(admin, { password: PW, action: 'save', projects: [
  { code: 'QXKK-98DR-KNFX', client: 'Abinci', project: 'Site rebuild', email: 'ismail@abinci.example', fee: 2999, stage: 'live' },
  { code: 'ZZTOP-11AA-2222', client: 'Prunt', project: 'Studio site', email: 'hello@prunt.example', fee: 3999, stage: 'design' },
] });
ok('two clients saved', r.code === 200, JSON.stringify(r.body?.error || ''));
const row = (code) => db.projects.find((p) => p.code === code);
const ABINCI = 'QXKK-98DR-KNFX', PRUNT = 'ZZTOP-11AA-2222';
const abinciRef = row(ABINCI).id;

console.log('\n— what the portal is told —');
r = await call(portal, { action: 'open', code: ABINCI });
ok('opens', r.code === 200);
ok('says plans can start online', r.body.project.plans?.online === true);
ok('says the stage allows it', r.body.project.plans?.stageOk === true);
ok('no plan yet', r.body.project.plan === null);
r = await call(portal, { action: 'open', code: PRUNT });
ok('a site still in design cannot start one', r.body.project.plans?.stageOk === false);

console.log('\n— starting a plan —');
r = await call(portal, { action: 'subscribe', code: ABINCI, plan: 'gold' });
ok('an unknown plan is refused', r.code === 422);
r = await call(portal, { action: 'subscribe', code: ABINCI, plan: 'maintain' });
ok('the dropped Maintain plan cannot be bought', r.code === 422, JSON.stringify(r.body));
r = await call(portal, { action: 'subscribe', code: PRUNT, plan: 'partner' });
ok('before the site is ready it is refused', r.code === 409 && /ready to launch/.test(r.body.error), r.body.error);
ok('and Stripe was never asked', !S.calls.some((c) => c.path === 'checkout/sessions'));
r = await call(portal, { action: 'subscribe', code: 'WRONG-CODE', plan: 'partner' });
ok('a wrong code is refused', r.code === 401);

r = await call(portal, { action: 'subscribe', code: ABINCI });
ok('a live site can start Partner, the plan named or not', r.code === 200 && /^https:\/\/checkout\.stripe\.com\//.test(r.body.url), JSON.stringify(r.body));
const made = S.calls.filter((c) => c.path === 'checkout/sessions').pop();
const sp = made.params;
ok('it is a subscription', sp.mode === 'subscription');
ok('for the price in the settings, not one the page chose', sp['line_items[0][price]'] === PRICE.partner);
ok('the client is named by row id', sp.client_reference_id === abinciRef && sp['subscription_data[metadata][project]'] === abinciRef);
ok('the portal code goes nowhere near Stripe', !JSON.stringify(sp).toLowerCase().includes('qxkk'));
ok('their email is filled in for them', sp.customer_email === 'ismail@abinci.example');
ok('back to this site, with the session', sp.success_url === 'https://21portfolios.uk/portal?billing=done&session_id={CHECKOUT_SESSION_ID}', sp.success_url);
ok('and a way back if they change their mind', sp.cancel_url === 'https://21portfolios.uk/portal?billing=cancelled');
const sessionId = new URL(r.body.url).pathname.split('/').pop();

r = await call(portal, { action: 'subscribe', code: ABINCI, plan: 'partner' }, { host: 'evil.example/phish?' });
const odd = S.calls.filter((c) => c.path === 'checkout/sessions').pop().params.success_url;
ok('a mangled host header cannot redirect the return', odd.startsWith('https://21portfolios.uk/'), odd);

console.log('\n— coming back before Stripe has settled —');
r = await call(portal, { action: 'billing', code: ABINCI, session: sessionId });
ok('says it is pending', r.code === 200 && r.body.pending === true, JSON.stringify(r.body));
ok('and nothing is stored', !row(ABINCI).maintenance?.subscription);

console.log('\n— paying, and coming back —');
const sub = pay(sessionId);
await mail();
r = await call(portal, { action: 'billing', code: ABINCI, session: sessionId });
ok('the plan comes back', r.code === 200 && r.body.plan?.status === 'active', JSON.stringify(r.body));
ok('as Partner at £249', r.body.plan?.name === 'Partner' && r.body.plan?.amount === 24900);
{
  const since = new Date(r.body.plan?.since), min = new Date(r.body.plan?.minimum);
  const months = (min.getUTCFullYear() - since.getUTCFullYear()) * 12 + min.getUTCMonth() - since.getUTCMonth();
  ok('with a minimum term three months on', months === 3, `${r.body.plan?.since} to ${r.body.plan?.minimum}`);
}
ok('with the next payment date, read from the 2025 shape', /^\d{4}-\d{2}-\d{2}T/.test(r.body.plan?.renews || ''), r.body.plan?.renews);
ok('and no Stripe ids reach the page', !JSON.stringify(r.body).includes('sub_') && !JSON.stringify(r.body).includes('cus_'));
ok('it is stored against the client', row(ABINCI).maintenance?.subscription === sub.id);
let m = await mail();
ok('the client is told', m.some((x) => x.to === 'ismail@abinci.example' && /Partner has started, £249 a month/.test(x.subject)), JSON.stringify(m.map((x) => [x.to, x.subject])));
ok('and so am I', m.some((x) => x.to === 'yahya@example.com' && /Abinci is on Partner/.test(x.subject)));
ok('their email names the minimum term', /three months are the minimum/.test(m.find((x) => x.to === 'ismail@abinci.example')?.body || ''));
ok('the client email is not called a receipt', /it is not a receipt/.test(m.find((x) => x.to === 'ismail@abinci.example')?.body || ''));

r = await call(portal, { action: 'billing', code: ABINCI, session: sessionId });
m = await mail();
ok('coming back twice sends nothing twice', r.code === 200 && m.length === 0, JSON.stringify(m.map((x) => x.subject)));

r = await call(portal, { action: 'open', code: ABINCI });
ok('the portal now shows the plan', r.body.project.plan?.name === 'Partner');

console.log('\n— the webhook for the same checkout —');
r = await webhook(evt('checkout.session.completed', { id: sessionId, object: 'checkout.session' }));
m = await mail();
ok('is accepted', r.code === 200, JSON.stringify(r.body));
ok('and sends nothing more', m.length === 0, JSON.stringify(m.map((x) => x.subject)));

console.log('\n— a second plan is not sold on top —');
r = await call(portal, { action: 'subscribe', code: ABINCI, plan: 'partner' });
ok('refused while one is running', r.code === 409 && /already on Partner/.test(r.body.error), r.body.error);

console.log('\n— somebody else\'s checkout —');
await call(admin, { password: PW, action: 'save', projects: [
  { code: ABINCI, client: 'Abinci', project: 'Site rebuild', email: 'ismail@abinci.example', fee: 2999, stage: 'live' },
  { code: PRUNT, client: 'Prunt', project: 'Studio site', email: 'hello@prunt.example', fee: 3999, stage: 'live' },
] });
r = await call(portal, { action: 'billing', code: PRUNT, session: sessionId });
ok('is refused', r.code === 403, JSON.stringify(r.body));
ok('and Prunt gets no plan out of it', !row(PRUNT).maintenance?.subscription);

console.log('\n— the admin page cannot roll a plan back —');
row(ABINCI).draft = { aNotes: 'typed on the phone a minute ago' };
r = await call(admin, { password: PW, action: 'save', projects: [
  /* A tab loaded before the plan started: no maintenance, no draft. */
  { code: ABINCI, client: 'Abinci Ltd', project: 'Site rebuild', email: 'ismail@abinci.example', fee: 2999, stage: 'live', maintenance: {}, draft: {} },
  { code: PRUNT, client: 'Prunt', project: 'Studio site', email: 'hello@prunt.example', fee: 3999, stage: 'live' },
] });
ok('the save goes through', r.code === 200);
ok('the name it changed is changed', row(ABINCI).client === 'Abinci Ltd');
ok('the plan it never knew about is still there', row(ABINCI).maintenance?.subscription === sub.id);
ok('and so is the draft typed after it loaded', row(ABINCI).draft?.aNotes === 'typed on the phone a minute ago');
r = await call(admin, { password: PW, action: 'list' });
ok('the admin list carries the plan', r.body?.projects?.find((p) => p.code === ABINCI)?.maintenance?.plan === 'partner');

console.log('\n— the webhook alone, for a client who closed the tab —');
r = await call(portal, { action: 'subscribe', code: PRUNT, plan: 'partner' });
const pruntSession = new URL(r.body.url).pathname.split('/').pop();
S.newShape = false;                       // this account is on the older API
const pruntSub = pay(pruntSession, { email: 'someone@prunt.example' });
await mail();
r = await webhook(evt('checkout.session.completed', { id: pruntSession, object: 'checkout.session' }));
m = await mail();
ok('is accepted', r.code === 200, JSON.stringify(r.body));
ok('writes the plan down', row(PRUNT).maintenance?.subscription === pruntSub.id && row(PRUNT).maintenance?.plan === 'partner');
ok('reads the period from the older shape too', /^\d{4}-/.test(row(PRUNT).maintenance?.renews || ''), row(PRUNT).maintenance?.renews);
ok('the confirmation goes to the saved address, not the one typed at Stripe', m.some((x) => x.to === 'hello@prunt.example' && /Partner has started/.test(x.subject)), JSON.stringify(m.map((x) => [x.to, x.subject])));
r = await call(portal, { action: 'billing', code: PRUNT, session: pruntSession });
m = await mail();
ok('and when they do come back later, nothing is sent again', r.body.plan?.name === 'Partner' && m.length === 0);

console.log('\n— both at once —');
row(PRUNT).maintenance = {}; row(PRUNT).billing_mailed = '';
r = await call(portal, { action: 'subscribe', code: PRUNT, plan: 'partner' });
const raceSession = new URL(r.body.url).pathname.split('/').pop();
pay(raceSession);
await mail();
await Promise.all([
  call(portal, { action: 'billing', code: PRUNT, session: raceSession }),
  webhook(evt('checkout.session.completed', { id: raceSession, object: 'checkout.session' })),
  webhook(evt('customer.subscription.created', { id: S.sessions[raceSession].subscription, object: 'subscription' })),
]);
m = await mail();
const started = m.filter((x) => /has started/.test(x.subject));
ok('the return, the checkout event and the subscription event land together: one email', started.length === 1, JSON.stringify(m.map((x) => x.subject)));

console.log('\n— signatures —');
const bodyOf = JSON.stringify(evt('checkout.session.completed', { id: raceSession }));
r = await webhook(JSON.parse(bodyOf), { signature: sign(bodyOf, { secret: 'whsec_wrong' }) });
ok('a wrong secret is refused', r.code === 400);
r = await webhook(JSON.parse(bodyOf), { signature: sign(bodyOf, { t: Math.floor(Date.now() / 1000) - 3600 }) });
ok('an hour old signature is refused', r.code === 400);
r = await webhook(JSON.parse(bodyOf), { signature: 'nonsense' });
ok('a malformed header is refused', r.code === 400);
const t = Math.floor(Date.now() / 1000);
const two = `t=${t},v1=${'0'.repeat(64)},v1=${createHmac('sha256', WHSEC).update(`${t}.${bodyOf}`).digest('hex')}`;
r = await webhook(JSON.parse(bodyOf), { signature: two });
ok('while a secret is being rolled, either signature will do', r.code === 200, JSON.stringify(r.body));

console.log('\n— what happens to a plan afterwards —');
const live = S.subs[sub.id];
live.cancel_at_period_end = true;
r = await webhook(evt('customer.subscription.updated', { id: sub.id }));
m = await mail();
ok('a cancellation booked from the billing page is written down', r.code === 200 && Boolean(row(ABINCI).maintenance?.ends));
ok('and I hear about it', m.some((x) => /has cancelled Partner/.test(x.subject)), JSON.stringify(m.map((x) => x.subject)));
r = await webhook(evt('customer.subscription.updated', { id: sub.id }));
m = await mail();
ok('the same event again says nothing', m.length === 0, JSON.stringify(m.map((x) => x.subject)));

live.cancel_at_period_end = false;
await webhook(evt('customer.subscription.updated', { id: sub.id }));
await mail();
live.status = 'past_due';
r = await webhook(evt('invoice.payment_failed', {
  id: 'in_' + rid(10), object: 'invoice',
  parent: { type: 'subscription_details', subscription_details: { subscription: sub.id } },
}));
m = await mail();
ok('a failed payment, found through the 2025 invoice shape', r.code === 200 && row(ABINCI).maintenance?.status === 'past_due', row(ABINCI).maintenance?.status);
ok('and I am told', m.some((x) => /payment has failed/.test(x.subject)));
r = await call(portal, { action: 'open', code: ABINCI });
ok('the portal shows it failing', r.body.project.plan?.status === 'past_due');

live.status = 'canceled'; live.ended_at = Math.floor(Date.now() / 1000);
r = await webhook(evt('customer.subscription.deleted', { id: sub.id }));
m = await mail();
ok('an ended plan is written down', row(ABINCI).maintenance?.status === 'canceled' && Boolean(row(ABINCI).maintenance?.ends));
ok('and I am told it ended', m.some((x) => /plan has ended/.test(x.subject)));
r = await call(portal, { action: 'subscribe', code: ABINCI, plan: 'partner' });
ok('once ended, a new plan can be started', r.code === 200, JSON.stringify(r.body));

console.log('\n— events that are not ours, or not there —');
S.sessions.cs_test_notoursnotoursnotours = { id: 'cs_test_notoursnotoursnotours', mode: 'payment', status: 'complete', client_reference_id: null, metadata: {} };
r = await webhook(evt('checkout.session.completed', { id: 'cs_test_notoursnotoursnotours' }));
ok('a shop order on the same account is ignored with a 200', r.code === 200 && r.body.ignored, JSON.stringify(r.body));
r = await webhook(evt('customer.subscription.updated', { id: 'sub_DoesNotExist123' }));
ok('an object Stripe has never heard of is dropped, not retried for three days', r.code === 200, JSON.stringify(r.body));
r = await webhook(evt('charge.refunded', { id: 'ch_123' }));
ok('an event this site does not use is answered 200', r.code === 200);

console.log('\n— the billing page —');
r = await call(portal, { action: 'manage', code: 'QXKK-98DR-KNFX' });
ok('before it is switched on in Stripe, says so plainly', r.code === 503 && /not switched on/.test(r.body.error), r.body.error);
S.portalOn = true;
r = await call(portal, { action: 'manage', code: PRUNT });
ok('once on, it opens', r.code === 200 && /^https:\/\/billing\.stripe\.com\//.test(r.body.url), JSON.stringify(r.body));
let bp = S.calls.filter((c) => c.path === 'billing_portal/sessions').pop().params;
ok('for their own customer, back to the portal', /^cus_/.test(bp.customer) && bp.return_url === 'https://21portfolios.uk/portal?billing=back');
ok('in the first three months, the page without a cancel button', bp.configuration === PORTAL.minimum, bp.configuration);
row(PRUNT).maintenance = { ...row(PRUNT).maintenance, minimum: new Date(Date.now() - 86400000).toISOString() };
r = await call(portal, { action: 'manage', code: PRUNT });
bp = S.calls.filter((c) => c.path === 'billing_portal/sessions').pop().params;
ok('once they are up, the page that lets them cancel', r.code === 200 && bp.configuration === PORTAL.standard, bp.configuration);

console.log('\n— back from the billing page —');
live.status = 'active';
r = await call(portal, { action: 'billing', code: PRUNT });
ok('with no session, the current plan is read again', r.code === 200 && r.body.plan?.name === 'Partner', JSON.stringify(r.body));

console.log('\n— the admin page\'s check —');
r = await call(admin, { password: PW, action: 'check' });
const pay2 = r.body?.report?.payments || {};
ok('reports the key as test mode', pay2.key === 'test', JSON.stringify(pay2));
ok('reports the one price, with its amount', pay2.prices?.partner?.ok && pay2.prices?.partner?.amount === 24900 && !('maintain' in (pay2.prices || {})), JSON.stringify(pay2.prices));
ok('reports the webhook secret', pay2.webhook === true);
ok('reports both billing pages as right', pay2.billingPage === true, JSON.stringify(pay2.billingPages));
portals[PORTAL.minimum].features.subscription_cancel.enabled = true;
r = await call(admin, { password: PW, action: 'check' });
ok('a first three months page with a cancel button is caught', r.body.report.payments.billingPages.STRIPE_PORTAL_MINIMUM.ok === false
  && /during the minimum term/.test(r.body.report.payments.billingPages.STRIPE_PORTAL_MINIMUM.why), JSON.stringify(r.body.report.payments.billingPages));
portals[PORTAL.minimum].features.subscription_cancel.enabled = false;
prices[PRICE.partner].recurring.interval = 'year';
r = await call(admin, { password: PW, action: 'check' });
ok('a yearly price is caught', r.body.report.payments.prices.partner.ok === false && /not billed monthly/.test(r.body.report.payments.prices.partner.why));
prices[PRICE.partner].recurring.interval = 'month';
process.env.STRIPE_PRICE_PARTNER = 'price_SomethingElse999';
r = await call(admin, { password: PW, action: 'check' });
ok('a price Stripe does not have is caught, with the likely reason', /test price will not work with a live key/.test(r.body.report.payments.prices.partner.why || ''), r.body.report.payments.prices.partner.why);
process.env.STRIPE_PRICE_PARTNER = PRICE.partner;

console.log('\n— with Stripe not set up at all —');
delete process.env.STRIPE_SECRET_KEY;
r = await call(portal, { action: 'open', code: PRUNT });
ok('the portal is told plans are not online', r.body.project.plans?.online === false);
r = await call(portal, { action: 'subscribe', code: PRUNT, plan: 'partner' });
ok('starting one says to email instead', r.code === 503 && /Email me/.test(r.body.error));
r = await webhook(evt('checkout.session.completed', { id: raceSession }));
ok('a webhook is held for Stripe to retry, not lost', r.code === 503);
process.env.STRIPE_SECRET_KEY = STRIPE_KEY;

console.log('\n— the minimum term\'s date —');
const { minimumEnds } = await import(ROOT + '/lib/stripe.js');
ok('from the 25th, the 25th three months on', minimumEnds('2026-09-25T10:00:00.000Z') === '2026-12-25T10:00:00.000Z');
ok('from 30 November, the last day of February', minimumEnds('2026-11-30T10:00:00.000Z') === '2027-02-28T10:00:00.000Z', minimumEnds('2026-11-30T10:00:00.000Z'));
ok('across a year end', minimumEnds('2026-12-31T10:00:00.000Z') === '2027-03-31T10:00:00.000Z', minimumEnds('2026-12-31T10:00:00.000Z'));

console.log(`\n${bad ? bad + ' FAILED' : 'All good'}\n`);
smtp.close();
process.exit(bad ? 1 : 0);
