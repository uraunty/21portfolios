/* Stripe, for the two maintenance plans.

   No SDK. Every call here is one HTTPS request with the secret key in a
   header, which is all the SDK does underneath, and it keeps this project at
   a single dependency. The Abinci site takes its orders the same way.

   Nothing is decided from what a browser or a webhook says. A browser coming
   back from checkout names a session; that session is fetched from Stripe and
   checked against the client before anything is written. A webhook names an
   object; that object is fetched from Stripe too. The signature on a webhook
   stops strangers making this site call Stripe for them, and the fetch is
   what makes a forged or replayed one harmless even if it got through.

   Set these in Vercel, Project, Settings, Environment Variables:

     STRIPE_SECRET_KEY      sk_live_... from Stripe, Developers, API keys.
                            Secret: it can take and refund money.
     STRIPE_WEBHOOK_SECRET  whsec_... from the webhook endpoint pointed at
                            /api/stripe. Secret.
     STRIPE_PRICE_PARTNER   price_... of the Partner plan's monthly price
     STRIPE_PORTAL_MINIMUM  bpc_... Stripe's billing page as it is for the
                            first three months: card and invoices, no cancel
     STRIPE_PORTAL_STANDARD bpc_... the billing page after that, with cancel
                            at the end of the month paid for

   None of the last three is secret. They are in Vercel rather than in this
   file so a change of price is a change in Stripe and Vercel, not a
   redeploy of code.

   The three month minimum is kept by which billing page a client is sent
   to, not by a rule anybody has to remember: until it is up, the page they
   reach has no cancel button on it. */

import { createHmac, timingSafeEqual } from 'node:crypto';
import { PLANS } from './store.js';

const API = 'https://api.stripe.com/v1/';
const key = () => (process.env.STRIPE_SECRET_KEY || '').trim();

export const PLAN_NAME = { partner: 'Partner' };

/* The first three months are the minimum. At £249 a month the first payment
   does not cover building a client's admin panel, and without a minimum it
   could be paid once and cancelled. Counted in calendar months from the day
   the plan started. */
export const MINIMUM_MONTHS = 3;

export function minimumEnds(sinceIso) {
  const d = new Date(sinceIso || '');
  if (isNaN(d)) return '';
  const day = d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth() + MINIMUM_MONTHS);
  /* The 31st of a month without one rolls into the next; it is held to the
     last day instead, which is what anybody reading the date expects. */
  if (d.getUTCDate() !== day) d.setUTCDate(0);
  return d.toISOString();
}

/* Which of the two billing pages a client gets today. With neither set,
   Stripe's default is used, and the default is the one without a cancel
   button, so a missing setting errs towards the minimum being kept. */
export function portalFor(m, now = Date.now()) {
  const pick = (name) => {
    const v = (process.env[name] || '').trim();
    return /^bpc_[A-Za-z0-9]{6,80}$/.test(v) ? v : '';
  };
  const within = !m || !m.minimum || now < new Date(m.minimum).getTime();
  return within ? pick('STRIPE_PORTAL_MINIMUM') : pick('STRIPE_PORTAL_STANDARD');
}

export function priceFor(plan) {
  if (!PLANS.includes(plan)) return '';
  const v = (process.env[`STRIPE_PRICE_${plan.toUpperCase()}`] || '').trim();
  return /^price_[A-Za-z0-9]{6,120}$/.test(v) ? v : '';
}

/* Which plan a Stripe price is, read back the other way. A subscription is
   matched to a plan by its price, never by a label anybody could edit. */
export function planForPrice(priceId) {
  return PLANS.find((p) => priceFor(p) && priceFor(p) === priceId) || '';
}

export const stripeReady = () => /^(sk|rk)_(live|test)_/.test(key());
export const plansReady = () => stripeReady() && PLANS.every((p) => priceFor(p));
export const liveMode = () => /^(sk|rk)_live_/.test(key());

/* Stripe takes form encoding, with nesting written as brackets:
   line_items[0][price]=price_123. Anything undefined, null or '' is left out
   rather than sent empty, because an empty value is not the same thing to
   Stripe as no value. */
export function form(obj, prefix = '', out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj || {})) {
    if (v === undefined || v === null || v === '') continue;
    const name = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) v.forEach((item, i) => {
      if (item && typeof item === 'object') form(item, `${name}[${i}]`, out);
      else out.append(`${name}[${i}]`, String(item));
    });
    else if (typeof v === 'object') form(v, name, out);
    else out.append(name, String(v));
  }
  return out;
}

/* One call. Throws with Stripe's own message and code attached, so the
   caller can tell a missing price from a declined card from a bad key. The
   key never appears in anything thrown from here. */
export async function stripe(path, { method = 'GET', body, query } = {}) {
  if (!stripeReady()) throw Object.assign(new Error('Stripe is not set up'), { status: 0 });
  const q = query ? '?' + form(query).toString() : '';
  const res = await fetch(API + path + q, {
    method,
    headers: {
      Authorization: `Bearer ${key()}`,
      ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    },
    ...(body ? { body: form(body).toString() } : {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = data && data.error ? data.error : {};
    throw Object.assign(new Error(e.message || `Stripe refused (${res.status})`), {
      status: res.status, code: e.code || '', type: e.type || '',
    });
  }
  return data;
}

/* ---- webhooks ------------------------------------------------------------

   Stripe signs the exact bytes it sent, with a timestamp in front: the
   Stripe-Signature header is t=1700000000,v1=<hmac>[,v1=<hmac>...], and the
   hmac is SHA-256 over "<t>.<body>" keyed with the whole whsec_ string. More
   than one v1 appears while a secret is being rolled. Five minutes of
   tolerance is Stripe's own default, and it is what stops a captured event
   being replayed next week. */
export function verifySignature(raw, header, secret, { now = Date.now(), tolerance = 300 } = {}) {
  if (!raw || !header || !secret) return false;
  const parts = String(header).split(',').map((kv) => kv.trim().split('='));
  const t = Number((parts.find(([k]) => k === 't') || [])[1]);
  const sigs = parts.filter(([k]) => k === 'v1').map(([, v]) => v).filter(Boolean);
  if (!Number.isFinite(t) || !sigs.length) return false;
  if (Math.abs(now / 1000 - t) > tolerance) return false;

  const body = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), 'utf8');
  const expected = createHmac('sha256', secret)
    .update(Buffer.concat([Buffer.from(`${t}.`, 'utf8'), body]))
    .digest();
  return sigs.some((hex) => {
    if (!/^[0-9a-f]{64}$/i.test(hex)) return false;
    const given = Buffer.from(hex, 'hex');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

/* ---- reading a subscription back ---------------------------------------- */

const iso = (secs) => (Number(secs) > 0 ? new Date(Number(secs) * 1000).toISOString() : '');

/* What gets stored against the client: enough to show the portal and the
   admin page where things stand without asking Stripe on every page load.

   The billing period moved in 2025. Older API versions keep it on the
   subscription, newer ones on each item, and which one an account gets
   depends on when it was opened, so both places are read. */
export function summarise(sub, { plan = '' } = {}) {
  if (!sub || typeof sub !== 'object' || !String(sub.id || '').startsWith('sub_')) return null;
  const item = (sub.items && Array.isArray(sub.items.data) && sub.items.data[0]) || {};
  const price = item.price || {};
  const periodEnd = sub.current_period_end || item.current_period_end;
  const customer = typeof sub.customer === 'string' ? sub.customer : (sub.customer && sub.customer.id) || '';

  /* Ending is either booked for the end of the period or already done. */
  const ends = sub.status === 'canceled'
    ? iso(sub.ended_at || sub.canceled_at)
    : iso(sub.cancel_at || (sub.cancel_at_period_end ? periodEnd : 0));

  const since = iso(sub.start_date || sub.created);
  return {
    plan: planForPrice(price.id) || plan || (sub.metadata && sub.metadata.plan) || '',
    status: sub.status || '',
    customer,
    subscription: sub.id,
    since,
    minimum: minimumEnds(since),
    renews: sub.status === 'canceled' ? '' : iso(periodEnd),
    ends,
    amount: Number(price.unit_amount) || 0,
    live: sub.livemode === true,
    synced: new Date().toISOString(),
  };
}

/* The statuses where a client is on a plan and should not be sold another.
   past_due still counts: they owe for this month and Stripe is retrying. */
export const ONGOING = ['active', 'trialing', 'past_due', 'unpaid', 'paused'];
export const onPlan = (m) => Boolean(m && m.subscription && ONGOING.includes(m.status));
