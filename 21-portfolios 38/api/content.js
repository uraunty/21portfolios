/* What the public pages fetch to pick up any copy you have changed.

   Open on purpose: everything it returns is already on the page it is going
   to, so there is nothing here to protect. It deliberately reads only the
   live site content, never the draft and never the client list, so a page
   that has this endpoint cannot be walked back to anything private.

   Cached at Vercel's edge for a minute, with stale-while-revalidate, so a
   page load is almost never waiting on the store and a publish still shows
   up within about a minute. The admin page asks for it uncached when it
   needs the current truth. */

import { readSite } from '../lib/store.js';

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(405).json({ ok: false, error: 'Use GET' });
  }

  try {
    const site = await readSite('live');
    res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=600');
    return res.status(200).json({
      ok: true,
      content: site.content,
      seo: site.seo,
      settings: site.settings,
      /* Drafts are yours, so they never leave through here. */
      work: site.work.filter((w) => !w.draft),
    });
  } catch (err) {
    console.error('Could not read the site content:', err && err.message);
    /* An empty answer leaves every page exactly as it was written, which is
       the right failure: the site is whole without this. */
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ ok: true, content: {}, seo: {}, settings: {}, work: [] });
  }
}
