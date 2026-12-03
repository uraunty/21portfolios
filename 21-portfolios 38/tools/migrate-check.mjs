/* Carrying an existing client list from the old store into the new one.

   This runs once, on the first read against an empty database, and it is the
   only thing standing between a working portal and a client list that has to
   be retyped. Worth its own check: it is the step that happens exactly once
   and can therefore only be got wrong once. */

import { install, makeDatabase, SUPABASE_URL, SERVICE_KEY } from './fake-postgrest.mjs';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const OLD = 'https://old-store.test/ecfg_x?token=t';

Object.assign(process.env, {
  SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
  GLOBAL_CONFIG: OLD,
});

const db = makeDatabase();
install(db);

/* The old store, answering the way Global Config did. */
const afterStub = globalThis.fetch;
globalThis.fetch = async (u, o) => {
  if (String(u).startsWith('https://old-store.test/')) {
    return new Response(JSON.stringify({
      projects: [
        { code: 'QXKK-98DR-KNFX', client: 'Abinci', project: 'Site rebuild', fee: 2999, stage: 'design', email: 'a@b.co' },
        { code: 'MTBW-4KQR-HFPZ', client: 'Prunt',  project: 'Brand site',   fee: 1800, stage: 'waiting' },
        { client: 'No code, so not a client' },
      ],
    }), { status: 200 });
  }
  return afterStub(u, o);
};

const store = await import(ROOT + '/lib/store.js');

let bad = 0;
const ok = (l, c, x = '') => { if (!c) bad++; console.log(`${c ? '  ok  ' : ' FAIL '} ${l}${x ? '  ' + x : ''}`); };

console.log('\n— first read of an empty database —');
let list = await store.readProjects();
ok('both real clients came across', list.length === 2, String(list.length));
ok('and they are in the table, not just returned', db.projects.length === 2, String(db.projects.length));
ok('the fee survived', list.find(p => p.client === 'Abinci')?.fee === 2999);
ok('the code is keyed for lookup', db.projects[0].code_key === 'qxkk98drknfx', db.projects[0].code_key);
ok('an entry with no code was dropped', !list.some(p => p.client.startsWith('No code')));

console.log('\n— and it does not run twice —');
db.projects[0].client = 'Abinci Ltd';
list = await store.readProjects();
ok('the second read leaves the edit alone', list.find(p => p.code === 'QXKK-98DR-KNFX')?.client === 'Abinci Ltd',
   list.map(p => p.client).join(', '));
ok('nothing was duplicated', db.projects.length === 2, String(db.projects.length));

console.log('\n— a client removed since is not resurrected —');
db.projects = db.projects.filter(p => p.client !== 'Prunt');
list = await store.readProjects();
ok('still gone', !list.some(p => p.client === 'Prunt'), list.map(p => p.client).join(', '));

console.log(bad ? `\n${bad} FAILED\n` : '\nAll good\n');
process.exit(bad ? 1 : 0);
