/* Image uploads for the admin page.

   Pictures cannot live in Global Config: it holds a small amount of JSON and
   a single photograph would be most of it. They go to Vercel Blob instead,
   which hands back a permanent URL that the content store points at.

   Setting it up is the easiest of the lot. In Vercel: Storage, Create
   Database, Blob, then Connect Project. That sets BLOB_READ_WRITE_TOKEN for
   you, so unlike Global Config there is nothing to copy across. Until it is
   connected the admin page says so and the image fields stay read only,
   rather than accepting a file and losing it.

   Behind the same password as the rest of the admin, because an open upload
   endpoint is somebody else's free file host by the end of the week. */

import { timingSafeEqual, createHash, randomBytes } from 'node:crypto';

export const config = {
  api: {
    /* Off, not merely widened. The body is a picture, and any parser in front
       of it would either refuse the bytes or hand back something that is no
       longer the file. The size limit is enforced while reading instead, so
       an oversized upload is dropped as it arrives rather than after. */
    bodyParser: false,
  },
};

const digest = (s) => createHash('sha256').update(String(s ?? '')).digest();

function samePassword(given) {
  const want = process.env.PORTAL_ADMIN_PASSWORD || '';
  if (want.length < 8) return false;
  const a = digest(given), b = digest(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

/* Types the site actually uses. Anything else is refused by extension and by
   the bytes themselves, because a name is a claim and a magic number is
   evidence. */
const TYPES = {
  'image/webp': { ext: 'webp', magic: (b) => b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50 },
  'image/jpeg': { ext: 'jpg',  magic: (b) => b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF },
  'image/png':  { ext: 'png',  magic: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47 },
  'image/svg+xml': { ext: 'svg', magic: () => true },
};

const MAX = 8 * 1024 * 1024;

async function rawBody(req) {
  if (Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') return Buffer.from(req.body, 'binary');
  const chunks = [];
  let total = 0;
  for await (const c of req) {
    total += c.length;
    if (total > MAX) throw new Error('too big');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');

  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Use POST' });
  }

  /* Header rather than body, because the body is the file. */
  if (!samePassword(req.headers['x-admin-password'])) {
    await new Promise((r) => setTimeout(r, 600));
    return res.status(401).json({ ok: false, error: 'Not the password.' });
  }

  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token) {
    return res.status(503).json({
      ok: false,
      error: 'Image uploads need Vercel Blob. Storage, Create Database, Blob, Connect Project.',
    });
  }

  const type = String(req.headers['content-type'] || '').split(';')[0].trim();
  const spec = TYPES[type];
  if (!spec) {
    return res.status(415).json({ ok: false, error: 'Images only: webp, jpg, png or svg.' });
  }

  let buf;
  try {
    buf = await rawBody(req);
  } catch {
    return res.status(413).json({ ok: false, error: 'That file is over 8MB.' });
  }
  if (!buf.length) return res.status(422).json({ ok: false, error: 'Nothing arrived.' });
  if (buf.length > MAX) return res.status(413).json({ ok: false, error: 'That file is over 8MB.' });

  /* The declared type has to match what the bytes actually are, so a script
     renamed to .png cannot be served back from your own domain. */
  if (!spec.magic(buf)) {
    return res.status(415).json({ ok: false, error: 'That file is not really a ' + spec.ext + '.' });
  }
  if (spec.ext === 'svg') {
    const head = buf.slice(0, 2048).toString('utf8').toLowerCase();
    if (!head.includes('<svg')) {
      return res.status(415).json({ ok: false, error: 'That does not look like an SVG.' });
    }
    /* An SVG is a document, so it can carry script. Served from this domain
       it would run with the site's own origin. */
    if (/<script|\bon[a-z]+\s*=|javascript:/i.test(buf.toString('utf8'))) {
      return res.status(415).json({ ok: false, error: 'That SVG has script in it. Export it flattened, or use a PNG.' });
    }
  }

  /* A random name, not the one the file came with. Uploading cover.jpg twice
     should give two pictures, and a name from outside should never decide a
     path. */
  const slug = String(req.headers['x-name'] || 'image')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'image';
  const name = `site/${slug}-${randomBytes(6).toString('hex')}.${spec.ext}`;

  try {
    const put = await fetch(`https://blob.vercel-storage.com/${encodeURI(name)}`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'x-api-version': '7',
        'x-content-type': type,
        'x-add-random-suffix': '0',
        'x-cache-control-max-age': '31536000',
      },
      body: buf,
    });
    if (!put.ok) {
      const text = await put.text().catch(() => '');
      console.error('Blob refused the upload:', put.status, text.slice(0, 200));
      return res.status(502).json({ ok: false, error: 'Vercel Blob would not take that file.' });
    }
    const data = await put.json();
    return res.status(200).json({ ok: true, url: data.url, size: buf.length, type });
  } catch (err) {
    console.error('Could not upload:', err && err.message);
    return res.status(502).json({ ok: false, error: 'Could not upload that file.' });
  }
}
