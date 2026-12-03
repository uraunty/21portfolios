/* A stand-in for Supabase's REST layer, for the checks in this folder.

   One stand-in, shared, rather than one per test file. The point of the last
   few days is that a test which agrees with a hand written imitation of the
   real thing proves very little, so this keeps the imitation in one place
   where it can be read against the real behaviour and corrected once.

   It covers exactly the calls lib/store.js makes and refuses anything else
   loudly, so a query added to the store without being thought about here
   fails rather than quietly passing. The schema it enforces is the one in the
   migration: the code key is unique, the stage is one of six, the fee cannot
   be negative.

   What it cannot prove is that Supabase behaves this way. That is settled by
   running the real thing, which the live database now allows. */

import { randomUUID } from 'node:crypto';

export const SUPABASE_URL = 'https://stand-in.supabase.co';

/* The shape Supabase hands out now. The older service role key is a JWT and
   starts eyJ; both are covered, and which headers each one wants is checked
   below rather than assumed. */
export const SERVICE_KEY = 'sb_secret_stand_in_key_for_the_checks';
export const LEGACY_KEY = 'eyJ.stand-in-service-role-jwt.for-the-checks';

const STAGES = ['waiting', 'design', 'build', 'review', 'ready', 'live'];

export function makeDatabase() {
  return { projects: [], site: [], site_history: [], nextId: 1 };
}

const ok = (body, status = 200) =>
  new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const fail = (status, message) =>
  new Response(JSON.stringify({ message }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

/* PostgREST puts the filters in the query string: code_key=eq.abc,
   id=in.(1,2), code_key=not.in.(a,b). Only the shapes the store uses. */
function matches(row, params) {
  for (const [column, raw] of params) {
    if (['select', 'order', 'limit', 'offset', 'on_conflict'].includes(column)) continue;
    const [op, ...rest] = raw.split('.');
    const value = rest.join('.');

    if (op === 'eq') { if (String(row[column]) !== value) return false; continue; }
    /* Used as a compare and set: the update lands only on a row whose value
       is not already this. The column it is used on is NOT NULL, so SQL's
       rule that NULL matches neither eq nor neq never comes up. */
    if (op === 'neq') { if (String(row[column] ?? '') === value) return false; continue; }
    if (op === 'in') {
      const set = value.replace(/^\(|\)$/g, '').split(',').map((v) => decodeURIComponent(v.replace(/^"|"$/g, '')));
      if (!set.includes(String(row[column]))) return false;
      continue;
    }
    if (op === 'not') {
      const [op2, ...rest2] = rest;
      const v2 = rest2.join('.');
      if (op2 === 'in') {
        const set = v2.replace(/^\(|\)$/g, '').split(',').map((v) => decodeURIComponent(v.replace(/^"|"$/g, '')));
        if (set.includes(String(row[column]))) return false;
        continue;
      }
      if (op2 === 'is' && v2 === 'null') { if (row[column] == null) return false; continue; }
    }
    throw new Error(`the stand-in does not know the filter ${column}=${raw}`);
  }
  return true;
}

/* What the database fills in for a new client when the insert leaves a
   column out, which the admin page's save now does for everything it does
   not own. */
const PROJECT_DEFAULTS = {
  client: 'Client', project: 'Website', email: '', fee: 0, starts_on: '', launch_by: '',
  stage: 'waiting', note: '', updated: '', steps: {}, draft: {}, receipts: [],
  maintenance: {}, billing_mailed: '',
};

function check(row) {
  if (row.stage !== undefined && !STAGES.includes(row.stage)) {
    return fail(400, `new row for relation "projects" violates check constraint "projects_stage_check"`);
  }
  if (row.fee !== undefined && Number(row.fee) < 0) {
    return fail(400, `new row for relation "projects" violates check constraint "projects_fee_check"`);
  }
  return null;
}

/* Installs itself over globalThis.fetch and hands back a restore function.
   Anything that is not the stand-in's own host falls through to whatever was
   there before, so a test can still reach a local SMTP server. */
export function install(db, { url = SUPABASE_URL, key = SERVICE_KEY } = {}) {
  const before = globalThis.fetch;

  globalThis.fetch = async (input, opts = {}) => {
    const href = String(input);
    if (!href.startsWith(url + '/rest/v1/')) return before(input, opts);

    const headers = opts.headers || {};

    /* What the real gateway does, verified against it:

       The apikey header is what identifies the key, for both generations.
       A JWT key also has to arrive in Authorization, because that is where
       PostgREST reads the role from. A sb_secret_ key must not be put in
       Authorization: the gateway writes that header itself, and Supabase
       documents sending one there as unsupported. Absent is the only shape
       this accepts, so the store cannot drift back to sending both. */
    if (headers.apikey !== key) return fail(401, 'Invalid API key');

    const auth = headers.Authorization;
    if (key.startsWith('eyJ')) {
      if (auth !== `Bearer ${key}`) return fail(401, 'Invalid JWT');
    } else if (auth !== undefined) {
      return fail(401, 'a secret key does not belong in Authorization');
    }

    const u = new URL(href);
    const table = u.pathname.replace('/rest/v1/', '');
    if (!(table in db)) return fail(404, `relation "public.${table}" does not exist`);

    const params = [...u.searchParams.entries()];
    const prefer = String(headers.Prefer || '');
    const body = opts.body ? JSON.parse(opts.body) : undefined;
    const method = opts.method || 'GET';

    let rows = db[table];

    if (method === 'GET') {
      let out = rows.filter((r) => matches(r, params));
      const order = u.searchParams.get('order');
      if (order) {
        const [col, dir] = order.split('.');
        out = [...out].sort((a, b) =>
          (a[col] > b[col] ? 1 : a[col] < b[col] ? -1 : 0) * (dir === 'desc' ? -1 : 1));
      }
      const offset = Number(u.searchParams.get('offset') || 0);
      const limit = u.searchParams.get('limit');
      out = out.slice(offset, limit ? offset + Number(limit) : undefined);

      const select = u.searchParams.get('select');
      if (select && select !== '*') {
        const cols = select.split(',');
        out = out.map((r) => Object.fromEntries(cols.map((c) => [c, r[c]])));
      }
      return ok(out);
    }

    if (method === 'POST') {
      const conflict = u.searchParams.get('on_conflict');
      const incoming = Array.isArray(body) ? body : [body];
      const written = [];

      for (const raw of incoming) {
        const bad = check(raw);
        if (bad) return bad;

        const existing = conflict ? rows.find((r) => r[conflict] === raw[conflict]) : null;
        if (existing) {
          if (!prefer.includes('merge-duplicates')) {
            return fail(409, `duplicate key value violates unique constraint "${table}_${conflict}_key"`);
          }
          Object.assign(existing, raw, { updated_at: new Date().toISOString() });
          written.push(existing);
        } else {
          /* Projects are keyed on a uuid in the real schema, and the store
             refuses to look a client up by anything that is not one. */
          const row = {
            id: table === 'projects' ? randomUUID() : db.nextId++,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            at: new Date().toISOString(),
            ...(table === 'projects' ? structuredClone(PROJECT_DEFAULTS) : {}),
            ...raw,
          };
          rows.push(row);
          written.push(row);
        }
      }
      return prefer.includes('return=minimal') ? ok(null, 204) : ok(written, 201);
    }

    if (method === 'PATCH') {
      const hit = rows.filter((r) => matches(r, params));
      const bad = check(body);
      if (bad) return bad;
      hit.forEach((r) => Object.assign(r, body, { updated_at: new Date().toISOString() }));
      return prefer.includes('return=minimal') ? ok(null, 204) : ok(hit);
    }

    if (method === 'DELETE') {
      const keep = rows.filter((r) => !matches(r, params));
      db[table] = keep;
      return ok(null, 204);
    }

    return fail(405, `method ${method} not allowed`);
  };

  return () => { globalThis.fetch = before; };
}
