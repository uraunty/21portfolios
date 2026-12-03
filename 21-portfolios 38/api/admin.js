/* The admin side of the portal: reading and changing the client list.

   This is the highest value thing on the site. Behind this password are every
   client's access code and, through them, their agreements. So it is stricter
   than the portal: a harder rate limit, a password compared in constant time,
   and nothing cached anywhere.

   Set these in Vercel: Project, Settings, Environment Variables.

     PORTAL_ADMIN_PASSWORD   a long random password. Generate it, do not think
                             of one. There is no username, no reset and no
                             second factor, so its length is the whole of the
                             protection. Twenty characters or more.

   Plus the ones in lib/store.js that make saving possible. Without them this
   still lists the clients and says plainly that it cannot save, rather than
   accepting an edit and quietly dropping it.

   Payment details deliberately do not live here. They stay in PORTAL_PAYMENT,
   so this password cannot be used to change where a client sends money.

   Issuing a receipt lives here rather than in the portal, and that is the
   whole design. The client's deposit button says they have sent money; only
   I can say it arrived. So the portal acknowledges and this receipts, and
   the address a receipt goes to is read from the saved project rather than
   from the request, so nothing a browser sends decides where it lands. */

import { timingSafeEqual, createHash, randomBytes } from 'node:crypto';
import {
  readProjects, writeProjects, canWrite, clean, STAGES, nextReceiptNo, PLANS,
  readEverything, writeSite, cleanSite, SITE_SETTINGS, whyRefused, writeCheck,
} from '../lib/store.js';

/* The date the tracker shows the client, in the form the rest of the portal
   writes dates: a day and a month they can read, not a timestamp. */
const today = () =>
  new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'Europe/London' });
import { send, mailReady, myInbox, looksLikeEmail, money, oneLine } from '../lib/mail.js';
import { receiptDoc } from '../lib/documents.js';
import { stripe, stripeReady, liveMode, priceFor } from '../lib/stripe.js';

/* The two versions of Stripe's billing page, and what each must be to keep
   the three month minimum: no cancel button during it, cancel at the end of
   the month paid for after it. */
const BILLING_PAGES = [
  { name: 'STRIPE_PORTAL_MINIMUM', cancel: false },
  { name: 'STRIPE_PORTAL_STANDARD', cancel: true },
];

const digest = (s) => createHash('sha256').update(String(s ?? '')).digest();

function samePassword(given) {
  const want = process.env.PORTAL_ADMIN_PASSWORD || '';
  /* An unset password must never be an open door, so it fails closed rather
     than matching an empty string. */
  if (want.length < 8) return false;
  const a = digest(given), b = digest(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

/* Stricter than the portal's: five wrong tries buys a twenty minute wait.
   Per instance and therefore best effort, the same caveat as over there, so
   the password's own length is what actually protects this. */
const misses = new Map();
const WINDOW = 20 * 60 * 1000;
const LIMIT = 5;

function locked(ip) {
  const now = Date.now();
  const hits = (misses.get(ip) || []).filter((t) => now - t < WINDOW);
  if (hits.length) misses.set(ip, hits); else misses.delete(ip);
  return hits.length >= LIMIT;
}
function missed(ip) {
  const now = Date.now();
  const hits = (misses.get(ip) || []).filter((t) => now - t < WINDOW);
  hits.push(now);
  misses.set(ip, hits);
  if (misses.size > 200) {
    for (const [k, v] of misses) if (!v.some((t) => now - t < WINDOW)) misses.delete(k);
  }
}

function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') {
    try { return JSON.parse(req.body); } catch { return {}; }
  }
  return {};
}

/* Twelve characters from an alphabet with no 0, O, 1, I or L in it, so a code
   read down the phone cannot be written down wrong. Drawn from the crypto
   source rather than Math.random, and rejection sampled so every character is
   equally likely: taking a byte modulo 31 would quietly favour the first few
   letters of the alphabet. */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function newCode() {
  let out = '';
  while (out.length < 12) {
    for (const byte of randomBytes(24)) {
      if (byte >= 248) continue;               // 248 = 31 * 8, the clean cut
      out += ALPHABET[byte % 31];
      if (out.length === 12) break;
    }
  }
  return out.replace(/(.{4})(?=.)/g, '$1-');
}

const clampNote = (v) => String(v ?? '').replace(/[\r\n]/g, ' ').slice(0, 120).trim();

/* Has anything actually been put in this draft, or is it the empty shape the
   store hands back when the key has never been written? */
function hasAnything(site) {
  if (!site) return false;
  return Object.keys(site.content || {}).length > 0
      || Object.keys(site.seo || {}).length > 0
      || (site.work || []).length > 0;
}

/* Compared as JSON because the shapes come out of the same cleaner, so key
   order is stable and a string compare is honest here. */
const sameSite = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/* Is taking plans set up, and set up right? The same question Check saving
   asks of the database, asked of Stripe: every variable, whether the key is
   the live one or the test one, whether each price is what the site says it
   is, and whether the billing page clients use to manage their plan has been
   switched on. Read only: nothing here creates or changes anything. */
async function paymentsCheck() {
  const out = {
    key: stripeReady() ? (liveMode() ? 'live' : 'test') : 'missing',
    webhook: /^whsec_/.test((process.env.STRIPE_WEBHOOK_SECRET || '').trim()),
    prices: {},
    billingPage: null,
  };
  if (!stripeReady()) return out;

  await Promise.all(PLANS.map(async (plan) => {
    const id = priceFor(plan);
    if (!id) { out.prices[plan] = { ok: false, why: `STRIPE_PRICE_${plan.toUpperCase()} is not set` }; return; }
    try {
      const pr = await stripe(`prices/${id}`);
      const monthly = pr.type === 'recurring' && pr.recurring && pr.recurring.interval === 'month'
        && Number(pr.recurring.interval_count || 1) === 1;
      out.prices[plan] = {
        ok: Boolean(pr.active && monthly && pr.currency === 'gbp'),
        amount: Number(pr.unit_amount) || 0,
        why: !pr.active ? 'that price is archived in Stripe'
          : !monthly ? 'that price is not billed monthly'
          : pr.currency !== 'gbp' ? `that price is in ${String(pr.currency).toUpperCase()}, not pounds`
          : '',
      };
    } catch (err) {
      out.prices[plan] = {
        ok: false,
        why: err.status === 404
          ? `Stripe has no price ${id}${liveMode() ? ' in live mode' : ' in test mode'}. A test price will not work with a live key, or the other way round.`
          : err.message,
      };
    }
  }));

  /* Each billing page is read back and checked for the one thing that
     matters about it, so a page that lets a client cancel in month one is
     caught here rather than by the client. */
  out.billingPages = {};
  await Promise.all(BILLING_PAGES.map(async ({ name, cancel }) => {
    const id = (process.env[name] || '').trim();
    if (!/^bpc_/.test(id)) { out.billingPages[name] = { ok: false, why: `${name} is not set` }; return; }
    try {
      const c = await stripe(`billing_portal/configurations/${id}`);
      const f = (c.features && c.features.subscription_cancel) || {};
      const right = cancel ? (f.enabled && f.mode === 'at_period_end') : !f.enabled;
      out.billingPages[name] = {
        ok: Boolean(c.active && right),
        why: !c.active ? 'it is switched off in Stripe'
          : right ? ''
          : cancel ? 'it should let clients cancel at the end of the month'
          : 'it lets clients cancel during the minimum term',
      };
    } catch (err) {
      out.billingPages[name] = { ok: false, why: err.status === 404 ? `Stripe has no billing page ${id}` : err.message };
    }
  }));
  out.billingPage = Object.values(out.billingPages).every((b) => b.ok);
  return out;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');

  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Use POST' });
  }

  const ip = String(
    (req.headers['x-forwarded-for'] || '').split(',')[0] ||
    req.socket?.remoteAddress || 'unknown'
  ).replace(/[\r\n\0]/g, '').trim() || 'unknown';

  if (locked(ip)) {
    return res.status(429).json({ ok: false, error: 'Too many wrong passwords. Wait twenty minutes.' });
  }

  const body = readBody(req);

  if (!samePassword(body.password)) {
    missed(ip);
    await new Promise((r) => setTimeout(r, 600));
    return res.status(401).json({
      ok: false,
      error: process.env.PORTAL_ADMIN_PASSWORD
        ? 'That is not the password.'
        : 'No admin password is set in Vercel yet.',
    });
  }

  const action = String(body.action || '');

  if (action === 'list') {
    const all = await readEverything();
    return res.status(200).json({
      ok: true,
      projects: all.projects,
      /* The draft is what you were last working on. With nothing saved yet it
         starts from whatever is live, so the first edit is a change to the
         real site rather than to an empty sheet. */
      draft: hasAnything(all.draft) ? all.draft : all.live,
      live: all.live,
      history: all.history.map((h) => ({ at: h.at, note: h.note || '' })),
      published: hasAnything(all.draft) ? sameSite(all.draft, all.live) : true,
      canSave: canWrite(),
      canUpload: Boolean(process.env.BLOB_READ_WRITE_TOKEN),
      canMail: mailReady(),
      stages: STAGES,
      settings: SITE_SETTINGS,
      /* A fresh code offered with every listing, so adding a client is one
         click rather than a second round trip. Unused ones cost nothing. */
      suggestion: newCode(),
    });
  }

  /* ---- the site itself --------------------------------------------------
     Saving and publishing are separate on purpose. Save puts it in the draft,
     which only the preview reads. Publish copies the draft over the live copy
     and pushes what was live onto the history first, so there is always
     something to go back to. */
  if (action === 'save-draft' || action === 'publish') {
    if (!canWrite()) {
      return res.status(503).json({
        ok: false,
        error: 'Saving needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY set in Vercel. Nothing was changed.',
      });
    }

    const all = await readEverything();
    const draft = cleanSite(body.site);

    try {
      if (action === 'save-draft') {
        await writeSite({ draft });
      } else {
        /* What is live now goes onto the history before it is replaced. Ten
           deep, newest first, trimmed in the store so it cannot grow until a
           write is refused for size. */
        const history = [
          { at: new Date().toISOString(), note: clampNote(body.note), site: all.live },
          ...all.history,
        ].slice(0, 10);
        await writeSite({ draft, live: draft, history });
      }
    } catch (err) {
      console.error('Could not save the site:', err && err.message);
      return res.status(502).json({
        ok: false, status: err && err.status, error: whyRefused(err && err.status),
      });
    }

    return res.status(200).json({ ok: true, site: draft, published: action === 'publish' });
  }

  /* Putting an old version back is a publish like any other, so the version
     it replaces goes onto the history too and the restore itself can be
     undone. */
  if (action === 'restore') {
    if (!canWrite()) {
      return res.status(503).json({ ok: false, error: 'Saving is not configured. Nothing was changed.' });
    }
    const all = await readEverything();
    const at = String(body.at || '');
    const found = all.history.find((h) => h.at === at);
    if (!found) {
      return res.status(404).json({ ok: false, error: 'That version is no longer in the history.' });
    }
    const site = cleanSite(found.site);
    try {
      const history = [
        { at: new Date().toISOString(), note: 'Before restoring ' + at, site: all.live },
        ...all.history,
      ].slice(0, 10);
      await writeSite({ draft: site, live: site, history });
    } catch (err) {
      console.error('Could not restore:', err && err.message);
      return res.status(502).json({
        ok: false, status: err && err.status, error: whyRefused(err && err.status),
      });
    }
    return res.status(200).json({ ok: true, site, published: true });
  }

  if (action === 'save') {
    if (!canWrite()) {
      return res.status(503).json({
        ok: false,
        error: 'Saving needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY set in Vercel. Nothing was changed.',
      });
    }

    if (!Array.isArray(body.projects)) {
      return res.status(422).json({ ok: false, error: 'Expected a list of projects' });
    }
    if (body.projects.length > 100) {
      return res.status(422).json({ ok: false, error: 'That is more projects than this is meant to hold' });
    }

    const list = body.projects.map(clean).filter(Boolean);

    /* Moving a client along the track is the thing the portal shows a date
       for, and typing that date by hand is the step most likely to be
       forgotten, which leaves the client reading a stage that says Build
       under a line saying it was last touched three weeks ago. So a stage
       that has changed stamps today's date, unless the date was edited in the
       same save, in which case what was typed wins. */
    const before = await readProjects();
    const key = (v) => String(v ?? '').toLowerCase().replace(/[\s-]/g, '');
    for (const p of list) {
      const was = before.find((x) => key(x.code) === key(p.code));
      if (was && was.stage !== p.stage && was.updated === p.updated) p.updated = today();
    }
    /* Steps, drafts and plans are not this form's to write, and writeProjects
       does not write them: whatever the store holds is kept, whatever this
       tab happened to load is ignored. See COLUMN in lib/store.js. */

    /* Two clients sharing a code would mean one of them opening the other's
       agreement, so it is refused rather than silently resolved. */
    const seen = new Set();
    for (const p of list) {
      const key = p.code.toLowerCase().replace(/[\s-]/g, '');
      if (seen.has(key)) {
        return res.status(422).json({ ok: false, error: `Two clients share the code ${p.code}. Nothing was saved.` });
      }
      seen.add(key);
    }

    try {
      await writeProjects(list);
    } catch (err) {
      console.error('Could not save the client list:', err && err.message);
      return res.status(502).json({
        ok: false,
        status: err && err.status,
        error: whyRefused(err && err.status),
      });
    }

    return res.status(200).json({ ok: true, projects: list, suggestion: newCode() });
  }

  /* ---- issuing a receipt --------------------------------------------------

     The one action here that puts my name on a statement of fact, so it is
     the one that takes the most care. It is deliberately not reachable from
     the portal: the client's deposit button says they have sent money, this
     says I have received it, and only one of us can know the second thing.

     The client's address is read from the saved project rather than taken
     from the request, so nothing a browser sends decides where a receipt
     goes. The record is written before this returns, so the number issued is
     the number stored and a re-press cannot quietly issue a second one. */
  if (action === 'receipt') {
    if (!mailReady()) {
      return res.status(503).json({ ok: false, error: 'GMAIL_USER and GMAIL_APP_PASSWORD are not set in Vercel, so nothing can be sent.' });
    }
    if (!canWrite()) {
      return res.status(503).json({
        ok: false,
        error: 'A receipt has to be recorded as well as sent, and saving is not configured. Nothing was sent.',
      });
    }

    const list = await readProjects();
    const key = (v) => String(v ?? '').toLowerCase().replace(/[\s-]/g, '');
    const project = list.find((x) => key(x.code) === key(body.code));
    if (!project) {
      return res.status(404).json({ ok: false, error: 'No client with that code. Nothing was sent.' });
    }
    if (!looksLikeEmail(project.email)) {
      return res.status(422).json({
        ok: false,
        error: `There is no email saved against ${project.client}. Add one and save before sending a receipt.`,
      });
    }

    const fee = Number(project.fee) || 0;
    const deposit = Math.round(fee / 2);
    const WHAT = {
      deposit: { label: 'Deposit, half of the agreed fee', amount: deposit, outstanding: fee - deposit },
      balance: { label: 'Balance on completion',          amount: fee - deposit, outstanding: 0 },
      full:    { label: 'The project in full',            amount: fee, outstanding: 0 },
    };
    const which = WHAT[String(body.what || 'deposit')];
    if (!which) {
      return res.status(422).json({ ok: false, error: 'A receipt is for the deposit, the balance or the full amount.' });
    }

    /* An amount typed over the top, for the project that was part paid or
       settled at a figure the two of us agreed later. Never above the fee,
       because a receipt for more than the project is worth is a mistake
       worth catching here rather than in somebody's accounts. */
    const typed = Math.max(0, Math.round(Number(body.amount) || 0));
    const amount = typed || which.amount;
    if (amount <= 0) {
      return res.status(422).json({ ok: false, error: 'A receipt for nothing is not a receipt. Set the fee first.' });
    }
    if (fee > 0 && amount > fee) {
      return res.status(422).json({ ok: false, error: `That is more than the ${money(fee)} agreed for this project. Nothing was sent.` });
    }

    const already = (project.receipts || []).reduce((n, r) => n + (Number(r.amount) || 0), 0);
    if (fee > 0 && already + amount > fee && !body.force) {
      return res.status(409).json({
        ok: false,
        needsForce: true,
        error: `${money(already)} has already been receipted against a ${money(fee)} project. Sending this would take it to ${money(already + amount)}.`,
      });
    }

    const no = nextReceiptNo(list);
    const paidOn = oneLine(body.paidOn) ||
      new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London' });
    const method = String(body.method || '').replace(/[\r\n]/g, ' ').slice(0, 80).trim();
    const outstanding = typed ? Math.max(0, fee - already - amount) : which.outstanding;

    const doc = receiptDoc({
      view: { client: project.client, project: project.project },
      number: no,
      paidOn,
      amount,
      method,
      forWhat: which.label,
      outstanding,
    });

    /* Recorded first. A receipt that went out and was not written down is a
       number I cannot account for later; one written down that failed to
       send is a number I can simply send again. Of the two ways for this to
       half happen, that is the recoverable one. */
    project.receipts = [
      ...(project.receipts || []),
      { no, on: paidOn, what: which.label, amount, method, to: project.email },
    ].slice(-12);

    /* A deposit receipt is the moment the money is real, which is the moment
       the thirty working day clock starts and the moment design begins. A
       project still sitting at waiting is moved along here rather than
       waiting to be remembered, and the date the client sees is stamped with
       it. Only from waiting: anywhere further on, the stage is something I
       have set deliberately and this has no business moving it. */
    let advanced = '';
    if (which === WHAT.deposit && project.stage === 'waiting') {
      project.stage = 'design';
      project.updated = today();
      advanced = 'design';
    }

    try {
      await writeProjects(list);
    } catch (err) {
      console.error('Could not record the receipt:', err && err.message);
      return res.status(502).json({
        ok: false, status: err && err.status,
        error: 'The receipt could not be recorded, so it was not sent. ' + whyRefused(err && err.status),
      });
    }

    try {
      await send({
        to: project.email,
        replyTo: myInbox(),
        subject: doc.subject,
        text: doc.text,
        html: doc.html,
      });
    } catch (err) {
      console.error('Could not send the receipt:', err && err.message);
      return res.status(502).json({
        ok: false,
        projects: list,
        error: `Receipt ${no} was recorded but would not send. Press send again and it will go out under the same number.`,
      });
    }

    /* My own copy, after theirs, and failing to get it is not worth telling
       anybody the receipt did not go. It did. */
    try {
      await send({
        to: myInbox(),
        subject: `Receipt ${no} sent to ${project.client}, ${money(amount)}`,
        text: [
          `Receipt ${no} has gone to ${project.client} at ${project.email}.`,
          '',
          `For: ${which.label}`,
          `Amount: ${money(amount)}`,
          `Received: ${paidOn}`,
          method ? `How: ${method}` : '',
          outstanding > 0 ? `Still outstanding: ${money(outstanding)}` : 'Nothing further outstanding.',
          '',
          'Their copy follows.',
          '',
          '--',
          doc.text,
        ].filter(Boolean).join('\n'),
      });
    } catch (err) {
      console.error('The receipt sent but my copy did not:', err && err.message);
    }

    return res.status(200).json({
      ok: true,
      projects: list,
      receipt: { no, on: paidOn, amount, to: project.email, advanced },
    });
  }

  /* Can this thing save at all? Reading and writing use different
     credentials, so a page that lists every client perfectly may still be
     unable to store a word of it, and until you press save there is nothing
     to tell you which. This writes a scratch key and removes it again. */
  if (action === 'check') {
    const [r, payments] = await Promise.all([writeCheck(), paymentsCheck()]);
    return res.status(200).json({
      ok: true,
      report: {
        ...r,
        mail: mailReady(),
        uploads: Boolean(process.env.BLOB_READ_WRITE_TOKEN),
        payments,
      },
    });
  }

  return res.status(400).json({ ok: false, error: 'Unknown action' });
}
