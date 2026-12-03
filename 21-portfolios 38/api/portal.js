/* The client portal's server side.

   The portal page itself ships empty. It holds no client name, no fee, no
   dates and no bank details, because it is a static file on a public host
   and anything baked into it is readable by anyone who guesses the URL. The
   client opens it with a code, this endpoint looks the code up, and only
   then does anything about that project reach the browser.

   That matters most for the payment details. A page carrying a sort code and
   an account number in its source is worth cloning: change two numbers,
   forward it to the client, and the money goes somewhere else. Behind a code
   there is nothing to clone.

   Actions:
     open       a code, and the project behind it comes back
     submit     a step the client has completed, which is emailed on
     steps      steps one browser remembers that the store never heard of
     draft      a half filled form, so it can be finished on another device
     subscribe  start a maintenance plan: returns a Stripe checkout to go to
     billing    back from checkout, or from Stripe's billing page: read the
                plan from Stripe and write it against the project
     manage     open Stripe's billing page for this client: card, invoices,
                cancelling

   The plan actions need the Stripe variables in lib/stripe.js as well.

   Mail goes out through the same Gmail account as the project form, using
   the same two variables. See api/send.js for how to get an app password.

   Set these in Vercel: Project, Settings, Environment Variables.

     SUPABASE_URL      the project URL from Supabase, Project Settings, API.
                       Looks like https://xxxxxxxx.supabase.co

     SUPABASE_SERVICE_ROLE_KEY
                       the key named secret on the same page, sb_secret_...
                       The older service role JWT works too. It bypasses row
                       level security, so it belongs in Vercel's variables
                       box and nowhere else. Never in a file, never in the
                       repo, never pasted into a chat.

                       Clients themselves are added in the admin page, not
                       here. It writes them to the database; this endpoint
                       only reads. Codes are compared without case or
                       spacing, so what you send the client can read however
                       you like.

                       Generate codes, never invent them. A code built from
                       the client's name is the first thing tried, and the
                       clients are named on the work page. The README has a
                       one line generator. The rate limit below buys time;
                       the code's own length is what stops a guessing run.

                       A project's stage is where the build has got to and is
                       the one thing on that page the client cannot move. One
                       of: waiting, design, build, review, ready, live.

     PORTAL_PAYMENT    optional. The payment details shown once the deposit
                       step is reached, as plain text, newlines and all.
                       Left unset, the portal asks the client to request an
                       invoice by email instead, which is the safer default:
                       nothing is shown that was not deliberately put there.

     GMAIL_USER, GMAIL_APP_PASSWORD, MAIL_TO   as in api/send.js. */

import { timingSafeEqual, createHash } from 'node:crypto';
import {
  readProjects, readSite, patchProject, canWrite, STAGES, DRAFT_FIELDS, PORTAL_STEPS,
  PLANS, PLAN_STAGES,
} from '../lib/store.js';
import { stripe, stripeReady, plansReady, priceFor, onPlan, portalFor, PLAN_NAME } from '../lib/stripe.js';
import { settleSession, syncSubscription } from '../lib/billing.js';
import { send, mailReady, myInbox, looksLikeEmail } from '../lib/mail.js';
import { agreementDoc, paymentNotedDoc } from '../lib/documents.js';

/* A mail header is a single line, so anything going into one loses its
   newlines. Without this the portal becomes a way to send mail as somebody
   else. */
const oneLine = (v) => String(v ?? '').replace(/[\r\n\0]/g, ' ').trim();
const clamp = (v, n) => String(v ?? '').slice(0, n);

/* Codes are compared as fixed length digests so the comparison takes the
   same time whether the first character is wrong or the last one is. A
   direct string compare returns early on the first difference, which is
   enough to recover a code one character at a time. */
const digest = (s) => createHash('sha256').update(normalise(s)).digest();
const normalise = (s) => String(s ?? '').toLowerCase().replace(/[\s-]/g, '');
function sameCode(a, b) {
  const x = digest(a), y = digest(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/* Only wrong codes are counted. Counting every request would mean a client
   working through five steps, re-sending their assets and coming back the
   next day could lock themselves out of their own project, which is a worse
   failure than the one being defended against.

   Best effort, and honestly so: each serverless instance keeps its own map
   and instances come and go, so this slows a guessing run rather than
   stopping one. It is worth having anyway, because the alternative is a code
   space that can be swept at the speed of the network. The real protection
   is code length, which is yours to choose when you add the client. */
const misses = new Map();
const WINDOW = 10 * 60 * 1000;
const LIMIT = 10;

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
  if (misses.size > 500) {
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

/* The list comes from Global Config when it is set up and the environment
   variable otherwise. See lib/store.js. The loop runs to the end rather than
   returning early so that the time taken does not depend on how far down the
   list the matching project sits. */
async function find(code) {
  if (!normalise(code)) return null;
  let found = null;
  for (const p of await readProjects()) if (sameCode(p.code, code)) found = p;
  return found;
}

/* What the browser is allowed to know about a project. The code itself never
   comes back, and neither does anything belonging to another project. */
function publicView(p) {
  const fee = Number(p.fee) || 0;
  return {
    client:  clamp(p.client, 120)  || 'Your project',
    project: clamp(p.project, 160) || 'Website',
    fee,
    deposit: Math.round(fee / 2),
    balance: fee - Math.round(fee / 2),
    start:   clamp(p.start, 60)  || 'To be agreed',
    launch:  clamp(p.launch, 60) || 'To be agreed',
    stage:   STAGES.includes(p.stage) ? p.stage : 'waiting',
    note:    clamp(p.note, 400),
    updated: clamp(p.updated, 60),
    /* Which steps this client has already sent, so the track reads the same
       on their phone as on the laptop they signed from. */
    steps:   (p.steps && typeof p.steps === 'object') ? { ...p.steps } : {},
    draft:   (p.draft && typeof p.draft === 'object') ? { ...p.draft } : {},
    plan:    publicPlan(p.maintenance),
    /* Whether a plan can be started from the page right now, and if not,
       which of the two reasons it is. */
    plans: {
      online: plansReady(),
      stageOk: PLAN_STAGES.includes(p.stage),
    },
  };
}

/* What the page needs to say where a plan stands. Stripe's own ids stay on
   the server: nothing in the browser has any use for them. */
function publicPlan(m) {
  if (!m || !m.subscription) return null;
  return {
    plan: PLANS.includes(m.plan) ? m.plan : '',
    name: PLAN_NAME[m.plan] || 'Your plan',
    status: m.status || '',
    amount: Number(m.amount) || 0,
    since: m.since || '',
    renews: m.renews || '',
    ends: m.ends || '',
    minimum: m.minimum || '',
    live: m.live === true,
  };
}

/* Where to send the client back to after Stripe. Taken from the request so a
   preview deployment returns to itself, and checked, so a header cannot
   point it anywhere that is not a plain host name. */
function siteOrigin(req) {
  const host = oneLine(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  if (!/^[a-z0-9.-]+(:\d{2,5})?$/i.test(host)) return 'https://21portfolios.uk';
  const local = /^(localhost|127\.0\.0\.1)(:|$)/.test(host);
  return `${local ? 'http' : 'https'}://${host}`;
}

/* Stripe's refusals, said so a client knows whether to try again or to
   email. Nothing of Stripe's own wording reaches the page: it is written for
   developers and can name things a client has no reason to see. */
function billingError(res, err, fallback) {
  const status = err && err.status;
  console.error('Stripe:', status, err && err.code, err && err.message);
  if (status === 0) {
    return res.status(503).json({ ok: false, error: 'Plans cannot be started online just yet. Email me and I will set it up for you.' });
  }
  if (status === 403 && /different project/.test(err.message || '')) {
    return res.status(403).json({ ok: false, error: err.message });
  }
  return res.status(502).json({ ok: false, error: fallback });
}

/* Which drafted fields belong to which step, so sending one clears its own
   and leaves the rest alone. */
const DRAFT_OF = {
  agreement: ['signName', 'signEmail'],
  assets:    ['aDomain', 'aFiles', 'aAccess', 'aRefs', 'aGoal', 'aNotes'],
  deposit:   ['dRef', 'dWhen'],
  feedback:  ['fNotes'],
};

const STEPS = {
  agreement: 'Agreement signed',
  assets:    'Assets and answers sent',
  deposit:   'Deposit marked as paid',
  feedback:  'Feedback sent',
};

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Use POST' });
  }

  const ip = oneLine(
    (req.headers['x-forwarded-for'] || '').split(',')[0] ||
    req.socket?.remoteAddress
  ) || 'unknown';

  const body = readBody(req);
  const action = oneLine(body.action);

  if (locked(ip)) {
    return res.status(429).json({ ok: false, error: 'Too many wrong codes. Wait a few minutes.' });
  }

  const project = await find(body.code);
  if (!project) {
    missed(ip);
    /* Same answer whether the code was wrong or no projects are configured
       at all, so a wrong guess reveals nothing about the shape of the list.
       The pause is deliberate. */
    await new Promise((r) => setTimeout(r, 400));
    return res.status(401).json({ ok: false, error: 'That code does not match a project.' });
  }

  if (action === 'open') {
    return res.status(200).json({
      ok: true,
      project: publicView(project),
      payment: (process.env.PORTAL_PAYMENT || '').trim(),
    });
  }

  /* Steps this browser knows about and the store does not.

     Everything a client did before their steps were being recorded lived in
     one browser and nowhere else. The store cannot invent that history, so
     the browser that still remembers it hands it over the first time it
     opens the portal, and from then on every device agrees.

     Only ever adds. A browser can tell the store about a step it has not
     heard of; it can never take one away, so a cleared phone cannot undo
     what a laptop did. The date recorded is when this was learned rather
     than when it happened, which is the only honest thing available. */
  /* ---- maintenance plans ----------------------------------------------- */

  /* Start a plan. The price comes from the server's own settings and never
     from the page, and a client already on a plan is not sold a second one:
     changing plans is done from Stripe's billing page, which moves the one
     subscription rather than stacking two. */
  if (action === 'subscribe') {
    /* One plan now, so a page that does not say which means that one. */
    const plan = oneLine(body.plan) || PLANS[0];
    if (!PLANS.includes(plan)) {
      return res.status(422).json({ ok: false, error: 'That is not a plan I offer.' });
    }
    if (!plansReady()) {
      return res.status(503).json({ ok: false, error: 'Plans cannot be started online just yet. Email me and I will set it up for you.' });
    }
    if (!PLAN_STAGES.includes(project.stage)) {
      return res.status(409).json({ ok: false, error: 'A plan can start once your site is ready to launch. Nothing is billed before then.' });
    }
    const m = project.maintenance || {};
    if (onPlan(m)) {
      return res.status(409).json({
        ok: false,
        error: `You are already on ${PLAN_NAME[m.plan] || 'a plan'}. Your card and invoices are under Manage billing.`,
      });
    }
    if (!project.ref) {
      return res.status(500).json({ ok: false, error: 'This project cannot take a plan yet. Email me and I will sort it.' });
    }

    const origin = siteOrigin(req);
    try {
      /* The client is named to Stripe by the row id, never by the code: the
         code opens this portal, and Stripe has no need of it. A returning
         customer is reused, so their card and invoices stay in one place. */
      const session = await stripe('checkout/sessions', {
        method: 'POST',
        body: {
          mode: 'subscription',
          line_items: [{ price: priceFor(plan), quantity: 1 }],
          client_reference_id: project.ref,
          ...(m.customer
            ? { customer: m.customer }
            : (looksLikeEmail(project.email) ? { customer_email: project.email } : {})),
          metadata: { project: project.ref, plan },
          subscription_data: {
            metadata: { project: project.ref, plan },
            description: `${PLAN_NAME[plan]} for ${clamp(project.client, 100)}`,
          },
          success_url: `${origin}/portal?billing=done&session_id={CHECKOUT_SESSION_ID}`,
          cancel_url: `${origin}/portal?billing=cancelled`,
          locale: 'en-GB',
        },
      });
      if (!session || !session.url) throw Object.assign(new Error('No checkout url'), { status: 502 });
      return res.status(200).json({ ok: true, url: session.url });
    } catch (err) {
      return billingError(res, err, 'Stripe would not open a checkout just now. Try again in a minute, or email me.');
    }
  }

  /* Back from Stripe. With a session, that checkout is read and written down;
     without one, the plan this client is already on is read again, which is
     what coming back from the billing page needs. Either way the page gets
     the plan as Stripe has it now. */
  if (action === 'billing') {
    if (!stripeReady()) {
      return res.status(200).json({ ok: true, plan: publicPlan(project.maintenance) });
    }
    try {
      const sid = oneLine(body.session);
      if (sid) {
        const r = await settleSession(sid, { ref: project.ref });
        if (r.pending) return res.status(200).json({ ok: true, pending: true });
        if (r.expired) return res.status(200).json({ ok: true, expired: true, plan: publicPlan(project.maintenance) });
        return res.status(200).json({ ok: true, plan: publicPlan((r.project && r.project.maintenance) || r.maintenance) });
      }
      const sub = project.maintenance && project.maintenance.subscription;
      if (!sub) return res.status(200).json({ ok: true, plan: null });
      const r = await syncSubscription(sub);
      return res.status(200).json({ ok: true, plan: publicPlan((r.project && r.project.maintenance) || project.maintenance) });
    } catch (err) {
      return billingError(res, err, 'Stripe did not answer just now. Your payment is safe; refresh in a minute and it will show.');
    }
  }

  /* Stripe's own billing page, for this client's card, invoices and
     cancelling. Which version of it they get depends on the minimum term:
     until three months are up it has no cancel button. See portalFor. */
  if (action === 'manage') {
    const m = project.maintenance || {};
    if (!m.customer) {
      return res.status(409).json({ ok: false, error: 'There is no plan on this project yet.' });
    }
    try {
      const portal = await stripe('billing_portal/sessions', {
        method: 'POST',
        body: {
          customer: m.customer,
          return_url: `${siteOrigin(req)}/portal?billing=back`,
          ...(portalFor(m) ? { configuration: portalFor(m) } : {}),
        },
      });
      return res.status(200).json({ ok: true, url: portal.url });
    } catch (err) {
      if (/configuration|portal settings|customer portal/i.test((err && err.message) || '')) {
        console.error('Stripe billing page is not switched on:', err.message);
        return res.status(503).json({ ok: false, error: 'Managing billing online is not switched on yet. Email me and I will sort it the same day.' });
      }
      return billingError(res, err, 'Stripe would not open the billing page just now. Try again in a minute, or email me.');
    }
  }

  if (action === 'steps') {
    const held = project.steps || {};
    if (!canWrite()) return res.status(200).json({ ok: true, steps: held });

    const claimed = Array.isArray(body.done) ? body.done : [];
    const missing = claimed.filter((name) => PORTAL_STEPS.includes(name) && !held[name]);
    if (!missing.length) return res.status(200).json({ ok: true, steps: held });

    try {
      const saved = await patchProject(project.code, (proj) => {
        const steps = { ...(proj.steps || {}) };
        const at = new Date().toISOString();
        for (const name of missing) if (!steps[name]) steps[name] = at;
        return { steps };
      });
      return res.status(200).json({ ok: true, steps: (saved && saved.steps) || held });
    } catch (err) {
      console.error('Could not take the steps this browser remembered:', err && err.message);
      return res.status(200).json({ ok: true, steps: held });
    }
  }

  /* A half filled form, kept so it can be finished somewhere else.

     Deliberately its own action rather than a side effect of anything: it
     writes often, it carries nothing that has been agreed to, and it must
     never be able to touch a stage, a receipt or a step. Only the fields
     named in DRAFT_FIELDS survive the trip, so a form that grows a field
     cannot quietly start storing something nobody decided to store. */
  if (action === 'draft') {
    if (!canWrite()) return res.status(200).json({ ok: true, saved: false });

    /* Merged, never replaced.

       A page sends only the boxes somebody has actually touched since it
       loaded. Replacing the whole draft with whatever a page happens to be
       holding means an empty box on a stale tab saves its emptiness over
       work done somewhere else, and that costs nothing to get wrong with two
       people and just as much with one person and two tabs open.

       A field that arrives empty was cleared on purpose, so it is removed. A
       field that does not arrive at all was not touched, so whatever the
       store has is left exactly as it is. */
    const sent = body.draft && typeof body.draft === 'object' ? body.draft : {};

    try {
      await patchProject(project.code, (proj) => {
        const draft = { ...(proj.draft || {}) };
        for (const name of DRAFT_FIELDS) {
          if (!Object.prototype.hasOwnProperty.call(sent, name)) continue;
          const v = clamp(sent[name], 4000);
          if (v) draft[name] = v; else delete draft[name];
        }
        return { draft };
      });
      return res.status(200).json({ ok: true, saved: true });
    } catch (err) {
      /* Typing must not be able to fail. They still have what is on screen,
         and pressing send does not go through here. */
      console.error('Could not keep the draft:', err && err.message);
      return res.status(200).json({ ok: true, saved: false });
    }
  }

  if (action !== 'submit') {
    return res.status(400).json({ ok: false, error: 'Unknown action' });
  }

  const step = oneLine(body.step);
  if (!STEPS[step]) {
    return res.status(422).json({ ok: false, error: 'Unknown step' });
  }

  if (!mailReady()) {
    console.error('GMAIL_USER or GMAIL_APP_PASSWORD is not set in the environment');
    return res.status(500).json({ ok: false, error: 'Mail is not configured' });
  }

  const view = publicView(project);
  const when = new Date().toLocaleString('en-GB', { timeZone: 'Europe/London' });

  /* Whatever the step sent, rendered as lines. Keys come from the portal's
     own forms, but they are treated as untrusted anyway: capped in number,
     capped in length, and never interpolated anywhere but the body. */
  const fields = body.fields && typeof body.fields === 'object' ? body.fields : {};
  const lines = Object.entries(fields)
    .slice(0, 30)
    .map(([k, v]) => `${clamp(k, 60)}: ${clamp(v, 4000) || 'Not given'}`);

  /* The signature is a PNG the client drew in the browser. It is attached as
     a file rather than described, because a record of a signature that
     nobody kept is not a record of anything. */
  const attachments = [];
  const sig = String(body.signature || '');
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(sig);
  if (m && m[1].length < 900000) {
    attachments.push({
      filename: `signature-${normalise(view.client) || 'client'}.png`,
      content: Buffer.from(m[1], 'base64'),
      contentType: 'image/png',
    });
  }

  /* Where the client's own copy goes.

     On the agreement step it is the address they just typed, because that is
     who is signing and it is their copy. On every later step it is the one
     held against the project, which only the admin page can set: a receipt or
     anything else with my name on it does not follow a form field. */
  const typed = oneLine(fields.Email || fields.email);
  const onFile = oneLine(project.email);
  const clientAddress = step === 'agreement'
    ? (looksLikeEmail(typed) ? typed : (looksLikeEmail(onFile) ? onFile : ''))
    : (looksLikeEmail(onFile) ? onFile : '');

  /* Mine goes first and on its own. If the client's copy fails to send I
     still want the step in my inbox, and I want to be told which of the two
     happened rather than finding out from the client. */
  let copySent = '';
  let copyFailed = '';

  if (step === 'agreement' || step === 'deposit') {
    if (!clientAddress) {
      copyFailed = step === 'agreement'
        ? 'No usable address was given, so they have no copy of what they signed. Send them one.'
        : `No email is saved against ${view.client} in the admin page, so they got no acknowledgement. Add one.`;
    } else {
      try {
        const doc = step === 'agreement'
          ? agreementDoc({
              view,
              signer: {
                name: clamp(oneLine(fields['Signed by']), 120),
                company: clamp(oneLine(fields.Company || fields.company), 120),
              },
              when,
              content: (await readSite('live')).content,
            })
          : paymentNotedDoc({ view, when });

        await send({
          to: clientAddress,
          replyTo: myInbox(),
          subject: doc.subject,
          text: doc.text,
          html: doc.html,
          /* Their signature goes with their copy of the agreement, not with
             an acknowledgement about money. */
          attachments: step === 'agreement' ? attachments : [],
        });
        copySent = clientAddress;
      } catch (err) {
        console.error('Could not send the client their copy:', err && err.message);
        copyFailed = `Their copy did not send to ${clientAddress}. Send it by hand.`;
      }
    }
  }

  const text = [
    `${STEPS[step]}`,
    `Client: ${view.client}`,
    `Project: ${view.project}`,
    `Sent: ${when}`,
    '',
    ...lines,
    '',
    copySent   ? `Their copy went to ${copySent}.` : '',
    copyFailed ? `Heads up: ${copyFailed}` : '',
    step === 'deposit'
      ? 'This says they have paid, not that it has arrived. Check the account, then press Send receipt on the admin page.'
      : '',
    '',
    '--',
    'Sent from the 21 Portfolios client portal',
  ].filter((l, i, a) => l !== '' || a[i - 1] !== '').join('\n');

  try {
    await send({
      to: myInbox(),
      replyTo: looksLikeEmail(typed) ? typed : undefined,
      subject: `Portal: ${STEPS[step]}, ${view.client}`,
      text,
      attachments,
    });
  } catch (err) {
    console.error('Could not send the portal step:', err && err.message);
    return res.status(500).json({ ok: false, error: 'Could not send' });
  }

  /* Written down only once the mail is away, and never allowed to fail the
     request. The email is the record; this is so the client's own track
     survives them changing device, and so the progress shows on the admin
     page. If the store refuses, the step still happened and they still get
     told it did. */
  let steps = { ...(project.steps || {}), [step]: new Date().toISOString() };
  if (canWrite()) {
    try {
      const saved = await patchProject(project.code, (p) => ({
        steps: { ...(p.steps || {}), [step]: new Date().toISOString() },
        /* What was drafted for this step has been sent, so it stops being a
           draft. Other steps keep theirs. */
        draft: Object.fromEntries(
          Object.entries(p.draft || {}).filter(([k]) => !DRAFT_OF[step].includes(k)),
        ),
      }));
      if (saved) steps = saved.steps;
    } catch (err) {
      console.error('The step was sent but not recorded:', err && err.message);
    }
  }

  return res.status(200).json({ ok: true, copySent: Boolean(copySent), steps });
}
