/* Keeping a client's plan in step with Stripe.

   Two ways in, one way through. The portal calls settleSession when a client
   comes back from checkout, and the webhook calls it when Stripe says a
   checkout finished, whichever is first. The webhook also calls
   syncSubscription whenever the subscription itself changes: a renewal, a
   failed payment, a cancellation booked from the billing page.

   Either way the object is fetched from Stripe here and the stored plan is
   written from that, never from whatever the caller was handed. */

import { stripe, summarise, onPlan, PLAN_NAME } from './stripe.js';
import { patchProjectByRef, readProjectByRef, claimBillingMail } from './store.js';
import { send, myInbox, looksLikeEmail } from './mail.js';
import { planStartedDoc, pence } from './documents.js';

const RUNNING = ['active', 'trialing'];

const fail = (status, message) => Object.assign(new Error(message), { status });

const longDate = (isoText) => {
  const d = new Date(isoText || '');
  return isNaN(d) ? '' : d.toLocaleDateString('en-GB', {
    day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London',
  });
};

/* A checkout, finished or not.

   ref is the client the portal has already matched the code to. When it is
   given, a session belonging to anybody else is refused: without that, one
   client could hand the portal another client's session id and have that
   plan written onto their own project. */
export async function settleSession(sessionId, { ref = '' } = {}) {
  const id = String(sessionId || '');
  if (!/^cs_(live|test)_[A-Za-z0-9]{8,240}$/.test(id)) throw fail(422, 'That is not a checkout.');

  const session = await stripe(`checkout/sessions/${id}`, { query: { expand: ['subscription'] } });
  const owner = String(session.client_reference_id || (session.metadata && session.metadata.project) || '');
  if (!owner) return { ignored: 'not one of ours' };
  if (ref && owner !== ref) throw fail(403, 'That checkout belongs to a different project.');
  if (session.mode !== 'subscription') return { ignored: 'not a subscription' };

  if (session.status === 'expired') return { expired: true };
  if (session.status !== 'complete' || !session.subscription) return { pending: true };

  const sub = typeof session.subscription === 'string'
    ? await stripe(`subscriptions/${session.subscription}`)
    : session.subscription;
  const plan = session.metadata && session.metadata.plan;
  const m = summarise(sub, { plan });
  if (!m) throw fail(502, 'Stripe did not return the subscription.');

  const saved = await patchProjectByRef(owner, () => ({ maintenance: m }));
  if (!saved) return { ignored: 'no client with that reference' };

  /* The address the plan's confirmation goes to is the one saved against the
     client. If there is none, the one they gave Stripe at checkout will do:
     that is the person who just paid. */
  const payer = session.customer_details && session.customer_details.email;
  const mailed = await announce(saved, m, payer);
  return { project: saved, maintenance: m, mailed };
}

/* A subscription changed. Everything the webhook hears about a plan after
   checkout comes through here. */
export async function syncSubscription(subId) {
  const id = String(subId || '');
  if (!/^sub_[A-Za-z0-9]{6,160}$/.test(id)) return { ignored: 'not a subscription id' };

  const sub = await stripe(`subscriptions/${id}`);
  const ref = String((sub.metadata && sub.metadata.project) || '');
  const before = await readProjectByRef(ref);
  if (!before) return { ignored: 'no client with that reference' };

  const was = before.maintenance || {};
  /* A late event about an old subscription must not overwrite a live one. A
     client who cancelled and later started again has one of each, and Stripe
     does not promise to deliver events in order. */
  if (was.subscription && was.subscription !== sub.id && onPlan(was)) {
    return { ignored: 'a different subscription is current' };
  }

  const m = summarise(sub);
  if (!m) return { ignored: 'unreadable subscription' };
  const saved = await patchProjectByRef(ref, () => ({ maintenance: m }));
  if (!saved) return { ignored: 'no client with that reference' };

  await tellMe(saved, was, m);
  /* A plan paid by a method that takes days to clear starts life incomplete
     and only becomes active here. That is its start, so it gets its email. */
  const mailed = await announce(saved, m);
  return { project: saved, maintenance: m, mailed };
}

/* ---- the emails ---------------------------------------------------------- */

/* Once per subscription, and only once it is actually running. */
async function announce(project, m, fallbackEmail = '') {
  if (!RUNNING.includes(m.status) || !m.subscription) return false;
  if (!(await claimBillingMail(project.ref, m.subscription))) return false;

  const planName = PLAN_NAME[m.plan] || 'Your plan';
  const to = looksLikeEmail(project.email) ? project.email
    : looksLikeEmail(fallbackEmail) ? String(fallbackEmail).trim() : '';

  let theirs = '';
  if (to) {
    try {
      const doc = planStartedDoc({
        client: project.client, planName, amount: m.amount, since: m.since, renews: m.renews,
        minimum: m.minimum,
      });
      await send({ to, replyTo: myInbox(), subject: doc.subject, text: doc.text, html: doc.html });
      theirs = `Their confirmation went to ${to}.`;
    } catch (err) {
      console.error('Could not send the plan confirmation:', err && err.message);
      theirs = `Their confirmation did not send to ${to}. Send them a line by hand.`;
    }
  } else {
    theirs = `No email is saved against ${project.client}, and Stripe had none either, so they have no confirmation. Add one.`;
  }

  await note(`${project.client} is on ${planName}, ${pence(m.amount)} a month`, [
    `${project.client} started ${planName} at ${pence(m.amount)} a month.`,
    m.renews ? `First renewal: ${longDate(m.renews)}.` : '',
    theirs,
    m.live ? '' : 'This is a TEST MODE subscription. No real money moved.',
    '',
    `Subscription: ${m.subscription}`,
    `Customer: ${m.customer}`,
  ]);
  return true;
}

/* Changes worth hearing about, and only on the change itself: the same event
   delivered twice finds nothing different the second time and says nothing. */
async function tellMe(project, was, m) {
  const planName = PLAN_NAME[m.plan] || 'their plan';
  const who = project.client;

  if (m.status === 'canceled' && was.status && was.status !== 'canceled') {
    return note(`${who}'s ${planName} plan has ended`, [
      `${who}'s ${planName} plan has ended${m.ends ? ` as of ${longDate(m.ends)}` : ''}. Nothing more will be taken.`,
      '',
      `Subscription: ${m.subscription}`,
    ]);
  }
  if (m.ends && !was.ends && m.status !== 'canceled') {
    return note(`${who} has cancelled ${planName}`, [
      `${who} has cancelled ${planName}. It runs until ${longDate(m.ends)} and stops there.`,
      'Worth a message to ask why, while there is still time to change their mind.',
      '',
      `Subscription: ${m.subscription}`,
    ]);
  }
  if (['past_due', 'unpaid'].includes(m.status) && !['past_due', 'unpaid'].includes(was.status)) {
    return note(`${who}'s ${planName} payment has failed`, [
      `The latest ${planName} payment from ${who} did not go through.`,
      'Stripe retries it on its own and emails them to update their card, as long as',
      'those emails are switched on in Stripe. They can also update it from their portal.',
      '',
      `Subscription: ${m.subscription}`,
    ]);
  }
  return null;
}

async function note(subject, lines) {
  try {
    await send({
      to: myInbox(),
      subject: `Plans: ${subject}`,
      text: [...lines, '', '--', 'Sent from 21portfolios.uk'].filter((l, i, a) => l !== '' || a[i - 1] !== '').join('\n'),
    });
  } catch (err) {
    console.error('Could not send a plan notification:', err && err.message);
  }
}
