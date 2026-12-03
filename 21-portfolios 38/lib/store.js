/* Where the client list and the site's own copy live.

   This is the only file that knows where anything is kept. api/portal.js,
   api/admin.js and api/content.js import named functions from here and have
   no idea what is behind them, which is what made moving the store a change
   to one file rather than to the site.

   It was Vercel Global Config, which is a config store and not a database.
   Every change rewrote the entire client list through a management API, two
   tabs could overwrite each other, it needed a full account Vercel token to
   write at all, and none of it could be looked at from outside the running
   site. That last part is why several hours went on diagnosing a store
   nobody could see.

   It is Postgres now, through Supabase. One row per client, so a client
   finishing a step updates their row and touches nobody else's. Reached over
   PostgREST with plain fetch rather than the SDK: it is one HTTP call either
   way and it keeps this project at a single dependency.

   Set these in Vercel, Project, Settings, Environment Variables:

     SUPABASE_URL                 https://<ref>.supabase.co
     SUPABASE_SERVICE_ROLE_KEY    the service role key, from Supabase under
                                  Project Settings, API keys

   The service role key bypasses row level security, which every table here
   has enabled with no policies. So this key reads and writes everything and
   the publishable key reads nothing. It belongs in Vercel and nowhere else:
   not in the repo, not in a file, not in a browser.

   GLOBAL_CONFIG and PORTAL_PROJECTS are still read, once, to carry an
   existing client list across. See migrate below. Once the admin page shows
   your clients they can be deleted. */

export const STAGES = ['waiting', 'design', 'build', 'review', 'ready', 'live'];
export const PORTAL_STEPS = ['agreement', 'assets', 'deposit', 'feedback'];

/* The maintenance plans, by the name everything else uses for them. One,
   since Maintain was dropped: Partner, with the client's own admin panel at
   its centre. A list rather than a constant so a second plan is a line here
   and a price in Stripe. Its price lives in Stripe; see lib/stripe.js. */
export const PLANS = ['partner'];

/* A plan can only be started once there is a live site to look after, or one
   about to be. Before that it would bill for maintaining nothing. */
export const PLAN_STAGES = ['ready', 'live'];

/* The fields the portal may keep a draft of. Named one by one rather than
   taken as whatever arrives, so a form that grows a field cannot quietly
   start storing something nobody decided to store. */
export const DRAFT_FIELDS = [
  'signName', 'signEmail',
  'aDomain', 'aFiles', 'aAccess', 'aRefs', 'aGoal', 'aNotes',
  'dRef', 'dWhen',
  'fNotes',
];

const clamp = (v, n) => String(v ?? '').slice(0, n);

/* Codes are read down the phone and typed back in, so they are matched with
   case and spacing thrown away. This is the form the database keys on. */
export const codeKey = (v) => String(v ?? '').toLowerCase().replace(/[\s-]/g, '');

/* ---- reaching the database ---------------------------------------------- */

const url = () => (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const key = () => process.env.SUPABASE_SERVICE_ROLE_KEY || '';

export function canWrite() {
  return Boolean(url() && key());
}

/* Supabase has two generations of key and they want different headers.

   The old service role key is a JWT, and PostgREST reads the role out of its
   claims, so it goes in Authorization. The newer secret key, sb_secret_...,
   is not a JWT: the gateway looks it up from the apikey header and writes an
   Authorization header of its own. Supabase's own documentation says not to
   put one of those in Authorization at all.

   Sending both does in fact work, tested against the live gateway, which
   substitutes its header over ours. But it works by a behaviour the
   documentation warns against, and a key format is not the thing to be
   clever about. So: apikey always, Authorization only when the key is
   actually a JWT. Either generation works, and neither relies on luck. */
const headers = () => {
  const k = key();
  return {
    apikey: k,
    ...(k.startsWith('eyJ') ? { Authorization: `Bearer ${k}` } : {}),
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
};

/* One PostgREST call. Returns the rows, or throws with the status attached so
   the admin page can say which of the two settings is wrong rather than that
   something went wrong. The key is in the headers and never in anything
   thrown from here. */
async function rest(path, { method = 'GET', body, prefer } = {}) {
  if (!canWrite()) throw Object.assign(new Error('The store is not configured'), { status: 0 });

  const res = await fetch(`${url()}/rest/v1/${path}`, {
    method,
    headers: { ...headers(), ...(prefer ? { Prefer: prefer } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 200);
    throw Object.assign(
      new Error(`Supabase refused (${res.status} ${detail})`),
      { status: res.status, detail },
    );
  }
  if (res.status === 204) return [];
  return res.json().catch(() => []);
}

/* ---- shaping ------------------------------------------------------------ */

function cleanSteps(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const name of PORTAL_STEPS) {
    const at = clamp(raw[name], 40).trim();
    if (at) out[name] = at;
  }
  return out;
}

function cleanDraft(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const name of DRAFT_FIELDS) {
    const v = clamp(raw[name], 4000);
    if (v) out[name] = v;
  }
  return out;
}

function cleanReceipt(r) {
  if (!r || typeof r !== 'object') return null;
  const no = clamp(r.no, 40).trim();
  if (!no) return null;
  return {
    no,
    on:     clamp(r.on, 60).trim(),
    what:   clamp(r.what, 80).trim() || 'Payment',
    amount: Math.max(0, Math.round(Number(r.amount) || 0)),
    method: clamp(r.method, 80).trim(),
    to:     clamp(r.to, 254).trim(),
  };
}

/* Their plan as Stripe last reported it. Everything here was copied out of a
   Stripe object by the server, never typed by anybody, but it is shaped on
   the way in anyway: an id that does not look like one is dropped rather
   than stored, and dates are the ISO strings the server wrote. */
const SUB_STATUSES = ['active', 'trialing', 'past_due', 'unpaid', 'canceled',
  'incomplete', 'incomplete_expired', 'paused'];
const STRIPE_ID = /^[a-z]{2,6}_[A-Za-z0-9]{6,160}$/;

function cleanMaintenance(m) {
  if (!m || typeof m !== 'object') return {};
  const id = (v, prefix) => {
    const x = clamp(v, 180).trim();
    return x.startsWith(prefix) && STRIPE_ID.test(x) ? x : '';
  };
  const iso = (v) => {
    const x = clamp(v, 40).trim();
    return /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(x) ? x : '';
  };
  const out = {
    plan:         PLANS.includes(m.plan) ? m.plan : '',
    status:       SUB_STATUSES.includes(m.status) ? m.status : '',
    customer:     id(m.customer, 'cus_'),
    subscription: id(m.subscription, 'sub_'),
    since:        iso(m.since),
    renews:       iso(m.renews),
    // Set once a cancellation is booked, and kept once it has happened.
    ends:         iso(m.ends),
    // When the three month minimum is up, and cancelling opens.
    minimum:      iso(m.minimum),
    amount:       Math.max(0, Math.round(Number(m.amount) || 0)),   // pence a month
    live:         m.live === true,
    synced:       iso(m.synced),
  };
  return out.subscription || out.customer ? out : {};
}

/* One project, with everything the rest of the code assumes is present. Used
   on the way in from the admin page and on the way out to the portal, so a
   half filled entry cannot reach either. */
export function clean(p) {
  if (!p || typeof p !== 'object') return null;
  const code = clamp(p.code, 80).trim();
  if (!code) return null;
  const stage = String(p.stage || '').toLowerCase().trim();
  return {
    code,
    client:  clamp(p.client, 120).trim()  || 'Client',
    project: clamp(p.project, 160).trim() || 'Website',
    /* Where their copy of the agreement and their receipt go. Set by you in
       the admin page, never taken from whatever is typed into the portal: a
       receipt is a document with my name on it and the address it goes to
       should not be a form field. */
    email:   clamp(p.email, 254).trim().toLowerCase(),
    fee:     Math.max(0, Math.round(Number(p.fee) || 0)),
    start:   clamp(p.start, 60).trim(),
    launch:  clamp(p.launch, 60).trim(),
    stage:   STAGES.includes(stage) ? stage : 'waiting',
    note:    clamp(p.note, 400).trim(),
    updated: clamp(p.updated, 60).trim(),
    steps:   cleanSteps(p.steps),
    draft:   cleanDraft(p.draft),
    receipts: Array.isArray(p.receipts) ? p.receipts.slice(0, 12).map(cleanReceipt).filter(Boolean) : [],
    maintenance: cleanMaintenance(p.maintenance),
    /* The row's own id, which is what Stripe is told about this client. The
       code opens their portal, so it is never handed to anybody else, Stripe
       included. Only ever read from the database, never written from here. */
    ref: isRef(p.ref) ? p.ref : '',
  };
}

const isRef = (v) => typeof v === 'string'
  && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

/* A row as the database holds it, and a project as the rest of the code wants
   it. Two names differ because start and launch would need quoting in SQL
   forever otherwise. */
const fromRow = (r) => clean({
  code: r.code,
  client: r.client,
  project: r.project,
  email: r.email,
  fee: r.fee,
  start: r.starts_on,
  launch: r.launch_by,
  stage: r.stage,
  note: r.note,
  updated: r.updated,
  steps: r.steps,
  draft: r.draft,
  receipts: r.receipts,
  maintenance: r.maintenance,
  ref: r.id,
});

const toRow = (p) => ({
  code_key: codeKey(p.code),
  code: p.code,
  client: p.client,
  project: p.project,
  email: p.email,
  fee: p.fee,
  starts_on: p.start,
  launch_by: p.launch,
  stage: p.stage,
  note: p.note,
  updated: p.updated,
  steps: p.steps,
  draft: p.draft,
  receipts: p.receipts,
  maintenance: p.maintenance,
});

/* Which column each field of a project is kept in, and who may write it.

   The admin page's Save writes the whole list at once, from whatever that
   tab loaded, so it writes only the fields that page owns. The rest belong to
   things that change one row at a time and read it first: the portal writes
   steps and drafts, Stripe writes the plan. Before this, a Save from a tab
   opened ten minutes earlier wrote back the draft it had loaded, over
   whatever the client had typed since. */
const COLUMN = {
  code: 'code', client: 'client', project: 'project', email: 'email', fee: 'fee',
  start: 'starts_on', launch: 'launch_by', stage: 'stage', note: 'note',
  updated: 'updated', steps: 'steps', draft: 'draft', receipts: 'receipts',
  maintenance: 'maintenance',
};
const ADMIN_OWNS = ['code', 'client', 'project', 'email', 'fee', 'start', 'launch',
  'stage', 'note', 'updated', 'receipts'];

const only = (row, fields) => {
  const out = { code_key: row.code_key };
  for (const f of fields) out[COLUMN[f]] = row[COLUMN[f]];
  return out;
};

/* ---- the site's own copy -------------------------------------------------

   Only what has been changed is stored. Every page ships its copy in the HTML
   as it always did, and this holds the overrides on top: change six words and
   the store holds six words, not the whole site. That keeps search engines
   reading real copy rather than an empty shell, and means a page whose
   overrides never arrive is simply the page as written. */

const EMPTY_SITE = { content: {}, seo: {}, settings: {}, work: [] };

export const SITE_SETTINGS = {
  workSort: { values: ['recent', 'oldest'], fallback: 'recent' },
};

function cleanWorkItem(w) {
  if (!w || typeof w !== 'object') return null;
  const slug = clamp(w.slug, 80).trim();
  if (!slug) return null;
  return {
    slug,
    title:   clamp(w.title, 120).trim() || 'Untitled',
    tags:    clamp(w.tags, 200).trim(),
    href:    clamp(w.href, 300).trim(),
    image:   clamp(w.image, 500).trim(),
    phone:   clamp(w.phone, 500).trim(),
    embed:   clamp(w.embed, 300).trim(),
    date:    clamp(w.date, 20).trim(),
    draft:   w.draft === true,
  };
}

/* Shapes whatever is in the store, or whatever the admin page just sent, into
   something every reader can rely on. Keys and values are both capped: this
   is the one place a typo or a paste of something enormous gets caught. */
export function cleanSite(raw) {
  const out = { ...EMPTY_SITE, content: {}, seo: {}, settings: {}, work: [] };
  /* Settings always come back complete, even for a site that has never been
     saved, so no reader has to know what the fallback was supposed to be. */
  for (const [name, spec] of Object.entries(SITE_SETTINGS)) out.settings[name] = spec.fallback;
  if (!raw || typeof raw !== 'object') return out;

  if (raw.content && typeof raw.content === 'object') {
    for (const [k, v] of Object.entries(raw.content).slice(0, 2000)) {
      const k2 = clamp(k, 120).trim();
      if (k2) out.content[k2] = clamp(v, 8000);
    }
  }

  if (raw.seo && typeof raw.seo === 'object') {
    for (const [page, v] of Object.entries(raw.seo).slice(0, 50)) {
      if (!v || typeof v !== 'object') continue;
      const title = clamp(v.title, 200).trim();
      const description = clamp(v.description, 400).trim();
      if (title || description) out.seo[clamp(page, 60)] = { title, description };
    }
  }

  if (raw.settings && typeof raw.settings === 'object') {
    for (const [name, spec] of Object.entries(SITE_SETTINGS)) {
      const v = String(raw.settings[name] ?? '').trim();
      if (spec.values.includes(v)) out.settings[name] = v;
    }
  }

  if (Array.isArray(raw.work)) out.work = raw.work.slice(0, 60).map(cleanWorkItem).filter(Boolean);

  return out;
}

/* ---- carrying the old store across ---------------------------------------

   Run once per instance, and only while the new store is empty. Reads the
   client list out of Global Config, or out of PORTAL_PROJECTS if that is all
   there is, and writes it in here. Upserting on the code means two instances
   doing it at the same time is harmless.

   It is deliberately quiet about failing. If the old store cannot be reached
   there is nothing to carry, which is the same position as a site that never
   had one. */
let migrated = false;

async function oldList() {
  const conn = process.env.GLOBAL_CONFIG || process.env.EDGE_CONFIG || '';
  if (conn) {
    try {
      const u = new URL(conn);
      u.pathname = u.pathname.replace(/\/+$/, '') + '/items';
      const res = await fetch(u.toString(), { headers: { Accept: 'application/json' } });
      if (res.ok) {
        const all = await res.json();
        if (all && Array.isArray(all.projects) && all.projects.length) return all.projects;
      }
    } catch { /* nothing to carry */ }
  }
  try {
    const raw = JSON.parse(process.env.PORTAL_PROJECTS || '[]');
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

async function migrate(rows) {
  if (migrated || rows.length || !canWrite()) return rows;
  migrated = true;

  const old = (await oldList()).map(clean).filter(Boolean);
  if (!old.length) return rows;

  try {
    await rest('projects?on_conflict=code_key', {
      method: 'POST',
      body: old.map(toRow),
      prefer: 'resolution=merge-duplicates,return=minimal',
    });
    console.log(`Carried ${old.length} client(s) over from the old store.`);
    return old;
  } catch (err) {
    console.error('Could not carry the old client list over:', err && err.message);
    return rows;
  }
}

/* ---- reading ------------------------------------------------------------- */

export async function readProjects() {
  if (!canWrite()) return [];
  try {
    const rows = await rest('projects?select=*&order=created_at.asc');
    return migrate(rows.map(fromRow).filter(Boolean));
  } catch (err) {
    console.error('Could not read the client list:', err && err.message);
    return [];
  }
}

export async function readSite(which = 'live') {
  if (!canWrite()) return cleanSite(null);
  try {
    const rows = await rest(`site?select=data&which=eq.${which === 'draft' ? 'draft' : 'live'}`);
    return cleanSite(rows[0] && rows[0].data);
  } catch (err) {
    console.error('Could not read the site copy:', err && err.message);
    return cleanSite(null);
  }
}

/* Everything the admin page opens with. Three queries rather than one, run
   together, because they are three tables and waiting for each in turn would
   be three times the wait for no reason. */
export async function readEverything() {
  const [projects, live, draft, history] = await Promise.all([
    readProjects(),
    readSite('live'),
    readSite('draft'),
    (async () => {
      if (!canWrite()) return [];
      try {
        const rows = await rest('site_history?select=at,note,data&order=at.desc&limit=10');
        return rows.map((h) => ({ at: h.at, note: h.note || '', site: h.data }));
      } catch {
        return [];
      }
    })(),
  ]);
  return { projects, live, draft, history };
}

/* ---- writing ------------------------------------------------------------- */

/* The whole client list, as the admin page holds it. Everything in the list
   is written, and anything in the database that is no longer in it is removed,
   because a client taken off the page is a client whose code should stop
   working. */
export async function writeProjects(list) {
  /* A new client gets the database's defaults for everything left out, and
     an existing one keeps what it had: an upsert only sets the columns it is
     given. */
  const rows = list.map((p) => only(toRow(p), ADMIN_OWNS));

  if (rows.length) {
    await rest('projects?on_conflict=code_key', {
      method: 'POST',
      body: rows,
      prefer: 'resolution=merge-duplicates,return=minimal',
    });
  }

  /* A code key is letters and digits by the time it gets here, so there is
     nothing in it that needs quoting, but it is encoded anyway rather than
     trusted to stay that way. */
  const keep = rows.map((r) => encodeURIComponent(r.code_key)).filter(Boolean);
  const gone = keep.length
    ? `projects?code_key=not.in.(${keep.join(',')})`
    : 'projects?code_key=not.is.null';
  await rest(gone, { method: 'DELETE', prefer: 'return=minimal' });
}

/* One project changed, and nothing else touched.

   This is the whole reason for moving off a single JSON blob. The portal
   writes through here when a client finishes a step or leaves a form half
   filled, and it reads the row immediately before writing it rather than
   working from whatever the caller happens to be holding, so a client
   pressing send cannot roll back an edit made while they were typing. */
export async function patchProject(code, change) {
  return patchWhere(`code_key=eq.${encodeURIComponent(codeKey(code))}`, change);
}

/* The same, found by the row's id. This is how Stripe's side reaches a
   client, since the id is what it was given. */
export async function patchProjectByRef(ref, change) {
  if (!isRef(ref)) return null;
  return patchWhere(`id=eq.${ref}`, change);
}

export async function readProjectByRef(ref) {
  if (!isRef(ref) || !canWrite()) return null;
  const rows = await rest(`projects?select=*&id=eq.${ref}`);
  return (rows[0] && fromRow(rows[0])) || null;
}

/* Only the columns the change names are sent. Two writers touching different
   fields of one row, a client saving a draft while Stripe reports a renewal,
   can no longer undo each other by writing back a field they only read. */
async function patchWhere(filter, change) {
  const rows = await rest(`projects?select=*&${filter}`);
  const found = rows[0] && fromRow(rows[0]);
  if (!found) return null;

  const delta = change(found) || {};
  const next = clean({ ...found, ...delta });
  if (!next) return null;

  const full = toRow(next);
  const body = {};
  for (const f of Object.keys(delta)) if (COLUMN[f]) body[COLUMN[f]] = full[COLUMN[f]];
  if ('code' in delta) body.code_key = full.code_key;
  if (!Object.keys(body).length) return found;

  const saved = await rest(`projects?${filter}`, {
    method: 'PATCH',
    body,
    prefer: 'return=representation',
  });
  return (saved[0] && fromRow(saved[0])) || next;
}

/* The one email that must go exactly once: a plan has started. The browser
   returning from Stripe and Stripe's webhook get here within a second of each
   other, and both mean to send it. This moves billing_mailed on to the new
   subscription in one conditional update, and the database lets only one of
   them do it: the other matches no row and learns it has nothing to send. */
export async function claimBillingMail(ref, token) {
  if (!isRef(ref) || !/^sub_[A-Za-z0-9]{6,160}$/.test(String(token || ''))) return false;
  const rows = await rest(`projects?id=eq.${ref}&billing_mailed=neq.${token}&select=id`, {
    method: 'PATCH',
    body: { billing_mailed: token },
    prefer: 'return=representation',
  });
  return rows.length > 0;
}

/* Saving a draft, publishing it, and pushing what was live onto the history.
   The history is trimmed here rather than in the caller, because it is the
   thing that would otherwise grow without limit. */
export async function writeSite({ draft, live, history }) {
  const jobs = [];

  if (draft) {
    jobs.push(rest('site?on_conflict=which', {
      method: 'POST',
      body: [{ which: 'draft', data: cleanSite(draft) }],
      prefer: 'resolution=merge-duplicates,return=minimal',
    }));
  }
  if (live) {
    jobs.push(rest('site?on_conflict=which', {
      method: 'POST',
      body: [{ which: 'live', data: cleanSite(live) }],
      prefer: 'resolution=merge-duplicates,return=minimal',
    }));
  }
  if (history && history.length) {
    const newest = history[0];
    jobs.push(
      rest('site_history', {
        method: 'POST',
        body: [{ note: clamp(newest.note, 120), data: cleanSite(newest.site) }],
        prefer: 'return=minimal',
      }).then(trimHistory).catch(() => {}),
    );
  }

  await Promise.all(jobs);
}

/* Ten deep, newest first. PostgREST has no subqueries, so the ones past the
   tenth are asked for by id and then deleted by id. Failing to trim is not
   worth failing a publish over: it costs a row. */
async function trimHistory() {
  const old = await rest('site_history?select=id&order=at.desc&offset=10');
  if (!old.length) return;
  const ids = old.map((r) => r.id).join(',');
  await rest(`site_history?id=in.(${ids})`, { method: 'DELETE', prefer: 'return=minimal' });
}

/* Receipt numbers run in one sequence across every client, which is what
   anybody's accountant expects and what makes a gap in the run meaningful.
   There is no counter kept anywhere: the next number is one past the highest
   already issued, so it cannot drift out of step with the receipts
   themselves, and a failed write leaves no number burnt. */
export function nextReceiptNo(projects) {
  let top = 0;
  for (const p of projects || []) {
    for (const r of p.receipts || []) {
      const m = /(\d+)\s*$/.exec(String(r.no || ''));
      if (m) top = Math.max(top, Number(m[1]));
    }
  }
  return `21P-${String(top + 1).padStart(4, '0')}`;
}

/* ---- saying what went wrong ---------------------------------------------- */

export function whyRefused(status) {
  switch (status) {
    case 0:
      return 'SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are not both set in Vercel, so there is nowhere to save to.';
    case 401:
    case 403:
      return 'Supabase would not accept the key in SUPABASE_SERVICE_ROLE_KEY. '
           + 'It needs to be the secret one, sb_secret_..., or the older service role key. '
           + 'The publishable key, sb_publishable_..., will not do: row level security blocks it on purpose. '
           + 'Both are in Supabase under Project Settings, API keys.';
    case 404:
      return 'Supabase answered not found. Either SUPABASE_URL points at the wrong project, or the tables have not been created in it.';
    case 409:
      return 'Two clients share a code, so the save was refused. Nothing was changed.';
    case 413:
      return 'That is more than the store will take in one go.';
    default:
      return `Supabase answered ${status}. Nothing was saved.`;
  }
}

/* Everything about saving, measured rather than inferred.

   Reading and writing use the same key here, which is already simpler than
   what came before, but it is still worth being able to ask the question
   without a client list riding on the answer. Writes a scratch row, reads it
   back, and removes it. */
export async function writeCheck() {
  const report = {
    store: url() || '(SUPABASE_URL not set)',
    hasKey: Boolean(key()),
    shadowed: Boolean(process.env.PORTAL_PROJECTS),
    read: null,
    ops: {},
    ok: false,
  };

  if (!canWrite()) {
    report.read = { ok: false, status: 0 };
    report.why = whyRefused(0);
    return report;
  }

  try {
    const rows = await rest('projects?select=code,client&order=created_at.asc&limit=50');
    report.read = { ok: true, status: 200, keys: rows.map((r) => r.client || r.code) };
  } catch (err) {
    report.read = { ok: false, status: err.status ?? -1, detail: err.detail || '' };
    report.why = whyRefused(err.status ?? -1);
    return report;
  }

  const CODE = '__write_check__';
  for (const [name, run] of [
    ['create', () => rest('projects?on_conflict=code_key', {
      method: 'POST',
      body: [toRow(clean({ code: CODE, client: 'Write check' }))],
      prefer: 'resolution=merge-duplicates,return=minimal',
    })],
    ['update', () => rest(`projects?code_key=eq.${CODE}`, {
      method: 'PATCH', body: { note: 'still here' }, prefer: 'return=minimal',
    })],
    ['remove', () => rest(`projects?code_key=eq.${CODE}`, {
      method: 'DELETE', prefer: 'return=minimal',
    })],
  ]) {
    try {
      await run();
      report.ops[name] = { ok: true, status: 200 };
    } catch (err) {
      report.ops[name] = { ok: false, status: err.status ?? -1, detail: err.detail || '' };
    }
  }

  report.ok = ['create', 'update', 'remove'].every((n) => report.ops[n] && report.ops[n].ok);
  report.tidy = Boolean(report.ops.remove && report.ops.remove.ok);
  if (!report.ok) {
    const first = Object.values(report.ops).find((o) => !o.ok) || {};
    report.why = whyRefused(first.status);
  }
  return report;
}
