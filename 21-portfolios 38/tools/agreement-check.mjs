/* Does the agreement in lib/documents.js still say what portal.html says?

   The client signs what is on the page and keeps what arrives in their
   inbox. If those two ever drift apart, the drift is invisible: both look
   fine on their own, and the only person who would notice is a client
   reading their copy against the page months later, which is the worst
   possible time to find out.

   The two cannot share one source, because the page is static HTML the
   browser renders and the email is a string the server builds. So this
   compares them instead. Run it after editing either:

     node tools/agreement-check.mjs

   It reports a key the email has and the page does not, a key the page has
   in the agreement and the email leaves out, and any clause whose wording
   differs. It exits non zero if anything is off. */

import { readFileSync } from 'node:fs';
import { CLAUSE_KEYS, CLAUSE_TEXT } from '../lib/documents.js';

const html = readFileSync(new URL('../portal.html', import.meta.url), 'utf8');

/* Just the agreement section: the portal repeats some of these words in its
   summary cards at the top, and a card is not a clause. */
const from = html.indexOf('The agreement</h2>');
const to = html.indexOf('What I need from you', from);
const section = html.slice(html.lastIndexOf('<section', from), to);

const unescape = (s) => s
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&mdash;/g, '—')
  .replace(/&nbsp;/g, ' ');

/* The text of every tagged element in the agreement, keyed the way the admin
   page keys it. Tags nested inside are dropped rather than followed, because
   a <strong> inside a sentence is part of that sentence's words. */
const onPage = new Map();
for (const m of section.matchAll(/data-c="([^"]+)"[^>]*>([\s\S]*?)<\/(?:h2|h3|p|li|b|strong|span|em)>/g)) {
  const text = unescape(m[2].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
  if (!onPage.has(m[1])) onPage.set(m[1], text);
}

const problems = [];

for (const key of CLAUSE_KEYS) {
  if (!onPage.has(key)) {
    problems.push(`MISSING   ${key}\n          The email has this clause. portal.html does not.`);
    continue;
  }
  const page = onPage.get(key);
  const mail = CLAUSE_TEXT[key];
  if (page !== mail) {
    problems.push(
      `DIFFERENT ${key}\n`
      + `          page:  ${page}\n`
      + `          email: ${mail}`,
    );
  }
}

/* The other direction. A clause added to the page and not to the email is
   the more likely mistake of the two, because the page is the one being
   edited. Headings and the figure labels are skipped: those are rendered
   from the project rather than copied. */
const SKIP = /^portal\.(this-project|the-money|signing|client-portal|how-this-works|the-agreement|what-i-need|the-deposit|the-build)\./;
for (const [key, text] of onPage) {
  if (CLAUSE_KEYS.includes(key) || SKIP.test(key)) continue;
  if (text.length < 60) continue;                 // a label, not a clause
  problems.push(`EXTRA     ${key}\n          portal.html has this clause. The emailed copy does not.\n          ${text.slice(0, 90)}…`);
}

if (problems.length) {
  console.error(`The signed agreement and the emailed one disagree in ${problems.length} place${problems.length > 1 ? 's' : ''}:\n`);
  console.error(problems.join('\n\n'));
  console.error('\nFix lib/documents.js, or portal.html, so the client signs and keeps the same words.');
  process.exit(1);
}

console.log(`The emailed agreement matches portal.html on all ${CLAUSE_KEYS.length} clauses.`);
