/* Stripe's webhook: where Stripe says something happened to a plan.

   Point a webhook endpoint in Stripe at https://21portfolios.uk/api/stripe
   and give it these events:

     checkout.session.completed
     checkout.session.async_payment_succeeded
     customer.subscription.created
     customer.subscription.updated
     customer.subscription.deleted
     invoice.payment_failed

   It is the backup for the portal. A client who pays and closes the tab
   before coming back never gets to tell the portal anything; this is how the
   plan still gets written down, and how a renewal, a failed payment or a
   cancellation booked from Stripe's billing page reaches the project at all.

   Every event is checked in two ways. The signature proves it came from
   Stripe, over the exact bytes sent, within five minutes. And nothing in the
   event itself is believed: the session or subscription it names is fetched
   from Stripe again and the plan is written from that. See lib/billing.js. */

import { stripeReady, verifySignature } from '../lib/stripe.js';
import { settleSession, syncSubscription } from '../lib/billing.js';
import { canWrite } from '../lib/store.js';

/* The signature is over the raw bytes, so the body must not be parsed and
   re-serialised on the way in. This is how Vercel's own docs have a Node
   function read a signed body. */
export const config = { api: { bodyParser: false } };

async function readRaw(req) {
  if (req && typeof req[Symbol.asyncIterator] === 'function') {
    const chunks = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    if (chunks.length) return Buffer.concat(chunks);
  }
  /* A runtime that has already buffered the body leaves it here instead. A
     parsed object is not the bytes Stripe signed and cannot be checked. */
  if (Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') return Buffer.from(req.body, 'utf8');
  return Buffer.alloc(0);
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Use POST' });

  const secret = (process.env.STRIPE_WEBHOOK_SECRET || '').trim();
  /* Not set up yet. A 503 makes Stripe hold the event and try again for three
     days, so nothing is lost while the variables are being added. */
  if (!secret || !stripeReady() || !canWrite()) {
    console.error('Stripe webhook arrived but STRIPE_WEBHOOK_SECRET, STRIPE_SECRET_KEY or the database is not set');
    return res.status(503).json({ ok: false, error: 'Not configured' });
  }

  const raw = await readRaw(req);
  if (!raw.length) {
    console.error('Stripe webhook arrived with no readable body, so its signature cannot be checked');
    return res.status(400).json({ ok: false, error: 'No body' });
  }
  if (!verifySignature(raw, req.headers['stripe-signature'], secret)) {
    return res.status(400).json({ ok: false, error: 'Bad signature' });
  }

  let event;
  try { event = JSON.parse(raw.toString('utf8')); } catch {
    return res.status(400).json({ ok: false, error: 'Not JSON' });
  }

  const obj = (event && event.data && event.data.object) || {};
  try {
    let result = { ignored: 'not an event this site uses' };
    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded':
        result = await settleSession(obj.id);
        break;
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted':
      case 'customer.subscription.paused':
      case 'customer.subscription.resumed':
        result = await syncSubscription(obj.id);
        break;
      case 'invoice.payment_failed': {
        /* Where an invoice keeps its subscription moved in 2025, the same as
           the billing period did. Both places are read. */
        const sub = obj.subscription
          || (obj.parent && obj.parent.subscription_details && obj.parent.subscription_details.subscription);
        if (sub) result = await syncSubscription(typeof sub === 'string' ? sub : sub.id);
        break;
      }
      default:
        break;
    }
    /* Anything that is not ours, the Abinci shop's orders included if they
       share the account, is answered 200 so Stripe stops sending it. */
    return res.status(200).json({ ok: true, ...(result && result.ignored ? { ignored: result.ignored } : {}) });
  } catch (err) {
    const status = err && err.status;
    console.error(`Stripe webhook ${event.type} failed (${status}):`, err && err.message);
    /* Stripe retries anything that is not a 2xx for three days. That is
       right for a key that is wrong until it is fixed, a rate limit, or
       Stripe or the database being briefly down: answered 500, it lands
       later. It is wrong for an object Stripe says does not exist, such as a
       test mode event sent to a live key, which will never succeed however
       often it is tried. Those are answered 200 and dropped. */
    if ([400, 404, 422].includes(status)) {
      return res.status(200).json({ ok: true, ignored: 'Stripe could not find what the event named' });
    }
    return res.status(500).json({ ok: false, error: 'Could not process' });
  }
}
