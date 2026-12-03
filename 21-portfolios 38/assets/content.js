/* Applies whatever has been changed in the admin page.

   Every page still ships its copy in the HTML, exactly as written. This
   fetches the overrides on top and swaps in only what has actually been
   edited. Change six words in the admin and six words change here; touch
   nothing and this does nothing at all.

   That order matters. A page whose content lives entirely in a fetch is an
   empty shell to a search engine, to a reader on a bad connection, and to
   anyone with JavaScript off. This way the page is complete before the
   script runs and the script is an improvement rather than a requirement.
   If the request fails, is slow, or the endpoint is not deployed yet, the
   page is simply the page.

   Marking up a page:

     <h2 data-c="home.brief.title">The brief</h2>     text
     <img data-c-src="home.hero.photo" src="...">     an image
     <a data-c-href="home.cta.link" href="...">       a destination

   A key is page.section.thing. Nothing enforces that, but the admin page
   groups by the first two parts, so a key that does not follow it ends up
   filed somewhere surprising.

   Editing is text only by design. Values are written with textContent, never
   innerHTML, so a stray angle bracket in a sentence stays a stray angle
   bracket instead of becoming markup. */

(() => {
  const PAGE_STATE = { applied: false };

  function apply(data){
    if (!data || typeof data !== 'object') return;
    const content = data.content || {};

    for (const [key, value] of Object.entries(content)) {
      let sel;
      try { sel = CSS.escape(key); } catch { continue; }

      document.querySelectorAll(`[data-c="${sel}"]`).forEach((el) => {
        /* Empty means "leave what the page shipped with", so clearing a
           field in the admin restores the original rather than blanking the
           page. Deliberate blanks are not a thing anyone has wanted yet. */
        if (value !== '') el.textContent = value;
      });

      document.querySelectorAll(`[data-c-src="${sel}"]`).forEach((el) => {
        if (!value) return;
        el.src = value;
        el.removeAttribute('srcset');     // a stale srcset would win over src
        // and so would a <source> for another screen size
        if (el.parentElement && el.parentElement.tagName === 'PICTURE')
          el.parentElement.querySelectorAll('source').forEach((x) => x.remove());
      });

      document.querySelectorAll(`[data-c-href="${sel}"]`).forEach((el) => {
        if (value) el.href = value;
      });
    }

    /* Per page title and description, keyed by the page's id in the content
       map. Most addresses are the id itself; the two that are not are named. */
    const URL_IDS = { '': 'index', home: 'index', 'abinci-case-study': 'abinci' };
    const slug = location.pathname.split('/').pop().replace(/\.html$/, '');
    const page = URL_IDS[slug] || slug;
    const seo = (data.seo || {})[page];
    if (seo){
      if (seo.title) document.title = seo.title;
      if (seo.description){
        let m = document.querySelector('meta[name="description"]');
        if (!m){ m = document.createElement('meta'); m.name = 'description'; document.head.appendChild(m); }
        m.content = seo.description;
      }
    }

    renderWork(data);

    document.documentElement.dataset.content = 'on';
    PAGE_STATE.applied = true;
    dispatchEvent(new CustomEvent('content:applied', { detail: data }));
  }

  /* The Work page's tiles, when projects have been added in the admin. With
     none added the page keeps what is written into it, so it is never empty
     and never a list of nothing. Built with the DOM rather than a string of
     HTML: a project title is text, and text that becomes markup is a hole. */
  function renderWork(data){
    const grid = document.querySelector('[data-work-grid]');
    if (!grid) return;
    const items = Array.isArray(data.work) ? data.work.filter(w => w && !w.draft) : [];
    if (!items.length) return;

    /* Most recent first means the newest sorts to the top, so a date that is
       lower has to move down: the comparator returns +1 for it, not -1. */
    const order = (data.settings || {}).workSort === 'oldest' ? -1 : 1;
    /* Anything without a date sorts to the end either way, rather than
       pretending to be the oldest thing on the site. */
    items.sort((a, b) => {
      if (!a.date && !b.date) return 0;
      if (!a.date) return 1;
      if (!b.date) return -1;
      return a.date < b.date ? order : a.date > b.date ? -order : 0;
    });

    /* A project's picture: its desktop layout, with its phone layout swapped
       in on phones. Every project is shown this way; the breakpoint is the
       one site.js uses to stop loading live frames. */
    function stillOf(w, cls){
      const src = w.image || w.phone;
      if (!src) return null;
      const img = document.createElement('img');
      if (cls) img.className = cls;
      img.src = src;
      img.alt = w.title || '';
      img.loading = 'lazy';
      if (!w.phone || !w.image) return img;
      const pic = document.createElement('picture');
      const phone = document.createElement('source');
      phone.media = '(max-width: 820px)';
      phone.srcset = w.phone;
      pic.append(phone, img);
      return pic;
    }

    grid.textContent = '';
    for (const w of items){
      const tile = document.createElement(w.href ? 'a' : 'div');
      tile.className = 'tile' + (w.phone ? ' phone' : '');
      if (w.href) tile.href = w.href;

      const media = document.createElement('div');
      media.className = 'tile-media media' + (w.embed ? ' mini-live' : '') + (w.phone ? ' phone' : '');
      /* A tile that leads to a case study on this site carries over into it
         (see the view transition rules in site.css). The case study names its
         opening section vt-shot-<slug> to match. */
      const vt = w.href && /^\/[\w-]+$/.test(w.href) && /^[a-z0-9-]+$/.test(w.slug);
      if (vt){ media.classList.add('vt-shot'); media.style.setProperty('--vt', 'vt-shot-' + w.slug); }
      if (w.embed){
        /* The picture, when there is one, sits under the frame as its
           still: phones show only that, see site.js. */
        const still = stillOf(w, 'poster');
        if (still) media.appendChild(still);
        /* A placeholder, not the frame: site.js makes the frame when it is
           wanted (an iframe in the page stops the page transition). */
        const f = document.createElement('span');
        f.className = 'frame-slot';
        f.dataset.src = w.embed;
        f.dataset.vw = '1440'; f.dataset.vh = '900';
        f.dataset.title = w.title ? `The ${w.title} site as it stands today` : 'The live site';
        f.dataset.quiet = '';
        const veil = document.createElement('div');
        veil.className = 'live-veil';
        veil.setAttribute('aria-hidden', 'true');
        veil.dataset.stall = w.href ? 'Read the case study' : 'Open it in a tab';
        const span = document.createElement('span');
        span.textContent = 'Loading';
        veil.appendChild(span);
        media.append(f, veil);
      } else {
        const still = stillOf(w, '');
        if (still) media.appendChild(still);
      }

      const cap = document.createElement('div');
      cap.className = 'tile-cap';
      const h = document.createElement('h2');
      h.className = 'display sm';
      h.textContent = w.title || 'Untitled';
      cap.appendChild(h);
      if (w.tags){
        const tags = document.createElement('div');
        tags.className = 'tile-tags';
        w.tags.split(',').map(t => t.trim()).filter(Boolean).forEach(t => {
          const sp = document.createElement('span');
          sp.textContent = t;
          tags.appendChild(sp);
        });
        cap.appendChild(tags);
      }

      tile.append(media, cap);
      if (w.href){
        const arrow = document.createElement('span');
        arrow.className = 'tile-arrow';
        arrow.textContent = '\u2197';
        tile.appendChild(arrow);
      }
      grid.appendChild(tile);
    }

    /* site.js armed the embeds that were on the page when it loaded; these
       arrived afterwards, so it is told to look again. */
    dispatchEvent(new CustomEvent('embeds:added'));
  }

  /* Previewing. The admin page shows an unpublished draft by loading the page
     in an iframe and posting the draft in, rather than by putting a token in
     a URL that could be shared, logged or guessed. Only the window that
     framed this page can talk to it, and the message is ignored unless this
     page really is in a frame. */
  addEventListener('message', (e) => {
    if (window.parent === window) return;
    if (e.source !== window.parent) return;
    const msg = e.data;
    if (!msg || msg.kind !== '21p:preview') return;
    apply(msg.data);
  });

  /* A framed page waits to be told what to show, so the preview never
     flashes the live copy before the draft lands. */
  if (window.parent !== window) return;

  fetch('/api/content', { headers: { Accept: 'application/json' } })
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => { if (d && d.ok) apply(d); })
    .catch(() => {});
})();
