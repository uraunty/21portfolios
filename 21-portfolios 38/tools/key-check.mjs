/* Supabase hands out two generations of key and they want different headers.
   This runs the real store against the stand-in under both, so neither can
   quietly stop working. The stand-in enforces the rule the live gateway was
   measured doing; see tools/fake-postgrest.mjs.

   Nothing leaves the machine. */
import { install, makeDatabase, SUPABASE_URL, SERVICE_KEY, LEGACY_KEY } from './fake-postgrest.mjs';

let bad = 0;
const ok = (label, cond, extra = '') => {
  if (!cond) bad++;
  console.log(`${cond ? '  ok  ' : ' FAIL '} ${label}${extra ? '  ' + extra : ''}`);
};

/* Imported once. The store reads the key per call, so one import covers both. */
const store = await import('../lib/store.js');

async function run(label, apiKey) {
  console.log(`\n— ${label} —`);
  const db = makeDatabase();
  const restore = install(db, { key: apiKey });
  process.env.SUPABASE_URL = SUPABASE_URL;
  process.env.SUPABASE_SERVICE_ROLE_KEY = apiKey;

  ok('the store says it can write', store.canWrite());

  await store.writeProjects([{
    code: 'QXKK-98DR-KNFX', client: 'Abinci', project: 'Site rebuild',
    email: 'ismail@abinci.example', fee: 2999, stage: 'design',
  }]);
  ok('a client went in', db.projects.length === 1, JSON.stringify(db.projects.map(r => r.client)));

  const back = await store.readProjects();
  ok('and reads back', back[0]?.client === 'Abinci', JSON.stringify(back[0]?.client));

  await store.patchProject('qxkk98drknfx', (p) => ({ ...p, stage: 'build' }));
  ok('one row changes on its own', db.projects[0].stage === 'build', db.projects[0].stage);

  const report = await store.writeCheck();
  ok('Check saving passes', report.ok === true, JSON.stringify(report.why || report.ops));
  restore();
}

await run('the key Supabase hands out now, sb_secret_', SERVICE_KEY);
await run('the older service role key, a JWT', LEGACY_KEY);

console.log('\n— a key of the wrong shape —');
const db = makeDatabase();
install(db, { key: SERVICE_KEY });
process.env.SUPABASE_SERVICE_ROLE_KEY = 'sb_secret_not_the_right_one';
const refused = await store.writeCheck();
ok('is refused, not accepted quietly', refused.ok === false && refused.read?.status === 401,
   JSON.stringify(refused.read));
ok('and is explained', /key/i.test(refused.why || ''), refused.why);

console.log(`\n${bad ? bad + ' FAILED' : 'All good'}\n`);
process.exit(bad ? 1 : 0);
