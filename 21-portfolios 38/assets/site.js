/* 21 Portfolios — shared behaviour. One rAF loop drives everything. */
(() => {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---- links off the live site -------------------------------------------
     Pages link to each other without .html (/work), which Vercel resolves
     through vercel.json. A local server or a page opened from disk does not,
     so there a clicked link is pointed at the file it names before the
     browser follows it. On the live site this does nothing. */
  const LOCAL = location.protocol === 'file:' ||
    /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])$/.test(location.hostname) ||
    /\.local$/.test(location.hostname);
  if (LOCAL){
    const ALIAS = { '/': 'index', '/home': 'index', '/abinci': 'abinci-case-study' };
    const toFile = (a) => {
      const href = a.getAttribute('href') || '';
      const m = href.match(/^(\/[\w-]*)([?#].*)?$/);
      if (!m || m[1].startsWith('/api')) return;
      const name = ALIAS[m[1]] || m[1].slice(1);
      a.setAttribute('href', (location.protocol === 'file:' ? '' : '/') + name + '.html' + (m[2] || ''));
    };
    const onLink = (e) => { const a = e.target.closest && e.target.closest('a[href]'); if (a) toFile(a); };
    document.addEventListener('click', onLink, true);
    document.addEventListener('auxclick', onLink, true);
    document.addEventListener('contextmenu', onLink, true);
  }

  /* ---- motion switch ----------------------------------------------------
     One flag that every decorative thing on the site answers to. CSS
     animations stop through html.paused; the rAF loops here and in hero.js
     check MOTION.paused and stop scheduling themselves. The choice is kept,
     because somebody who turns this off on a struggling laptop should not
     have to turn it off again on the next page. */
  const MOTION = (() => {
    const root = document.documentElement;
    let off = false;
    try { off = localStorage.getItem('motion') === 'off'; } catch (e) {}
    root.classList.toggle('paused', off);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'motion-btn';
    btn.innerHTML = '<span class="motion-ico" aria-hidden="true"><i></i><i></i></span>'
                  + '<span class="motion-txt"></span>';
    const txt = btn.querySelector('.motion-txt');

    const paint = () => {
      btn.classList.toggle('is-paused', off);
      // One label, not a label plus aria-pressed: a toggle whose name also
      // changes gets read out twice and means neither thing clearly.
      const word = off ? 'Resume animations' : 'Pause animations';
      btn.setAttribute('aria-label', word);
      btn.title = word;
      txt.textContent = off ? 'Resume' : 'Pause';
    };

    const api = {
      get paused(){ return off; },
      set(v){
        off = !!v;
        root.classList.toggle('paused', off);
        try { localStorage.setItem('motion', off ? 'off' : 'on'); } catch (e) {}
        paint();
        dispatchEvent(new CustomEvent('motionchange', { detail:{ paused: off } }));
      },
    };
    btn.addEventListener('click', () => api.set(!off));
    paint();
    const add = () => document.body.appendChild(btn);
    if (document.body) add(); else addEventListener('DOMContentLoaded', add);
    return api;
  })();
  window.MOTION = MOTION;

  const lerp = (a, b, t) => a + (b - a) * t;
  const clamp = (v, a, b) => Math.min(Math.max(v, a), b);

  let lenis = null;
  /* virtualScroll: a wheel is ignored while the page is locked (the homepage
     intro locks it without stopping Lenis, which then scrolled it anyway). */
  if (!reduce && window.Lenis) lenis = new Lenis({ duration:1.15, smoothWheel:true, touchMultiplier:1.6,
    virtualScroll: () => !document.body.classList.contains('locked') });

  /* ---- menu ---- */
  const head = document.querySelector('.site-head');
  const menuBtn = document.querySelector('.menu-btn');
  const menu = document.querySelector('.menu');
  let menuOpen = false;
  let menuBusy = false;   // true while the wipe is still covering the page
  if (menuBtn && menu){
    menu.querySelectorAll('.bento-card').forEach((c, i) => c.style.setProperty('--d', 120 + i * 70 + 'ms'));
    /* Closing used to hand every field, marquee and wave back the moment the
       button was pressed, so all of it restarted underneath a nine hundred
       millisecond wipe that was still covering the screen. Nothing behind the
       panel is worth drawing until the wipe is actually out of the way. */
    let settle = 0;
    const setMenu = (open) => {
      menuOpen = open;
      clearTimeout(settle);
      if (open) menuBusy = true;
      else { menuBusy = true; settle = setTimeout(() => { menuBusy = false; }, 920); }
      menuBtn.classList.toggle('open', open);
      menu.classList.toggle('open', open);
      menuBtn.setAttribute('aria-expanded', String(open));
      document.body.classList.toggle('locked', open);
      head && head.classList.toggle('menu-open', open);
      if (lenis) open ? lenis.stop() : lenis.start();
      /* Keyboard and screen readers stay in the menu while it is open: the
         page under it is inert. Closing hands focus back to the button, not
         to a link that has just been hidden. */
      [...document.body.children].forEach(el => {
        if (el === menu || el === head || el.contains(menu) || el.tagName === 'SCRIPT') return;
        el.inert = open;
      });
      if (!open && menu.contains(document.activeElement)) menuBtn.focus({ preventScroll:true });
    };
    menuBtn.setAttribute('aria-controls', menu.id || 'menu');
    /* A short landscape phone cannot fit the menu, so it scrolls there, on its
       own: Lenis is stopped while the menu is open and would swallow it. */
    menu.setAttribute('data-lenis-prevent', '');
    menuBtn.addEventListener('click', () => setMenu(!menuOpen));

    /* Promoting the menu as the wipe starts is too late to help it, and leaving
       will-change on permanently keeps a full screen layer resident for a panel
       that is shut most of the time. Asking for it on the first hint the button
       is about to be used gets the layer in place with neither cost. */
    let drop = 0;
    const warm = () => { clearTimeout(drop); menu.style.willChange = 'clip-path'; };
    const cool = () => { clearTimeout(drop); drop = setTimeout(() => { if (!menuOpen) menu.style.willChange = ''; }, 1200); };
    menuBtn.addEventListener('pointerenter', warm);
    menuBtn.addEventListener('focus', warm);
    menuBtn.addEventListener('pointerleave', cool);

    menu.querySelectorAll('a').forEach(a => a.addEventListener('click', e => {
      /* A link out of the menu is about to replace the page, and the view
         transition snapshots the old one the instant it commits. Playing the
         nine hundred millisecond close into that froze a half wiped menu into
         the snapshot, which is the jump you see on the way out. Leave it shut
         over the screen: ink hands over to ink and the new page fades up. */
      const href = a.getAttribute('href') || '';
      /* Only a page on this site counts as leaving. A phone number or an
         email address opens another app and leaves this page where it is, so
         those just close the menu like any other in-page action. */
      const away = /^https?:$/.test(a.protocol) && a.origin === location.origin && !href.startsWith('#')
        && !a.target && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
      if (away){
        /* The button goes back to its lines at once, before the snapshot,
           so the header leaving matches the header arriving. Left as an X it
           sat on top of the next page's lines through the whole fade. */
        menuBtn.classList.add('snap');
        menuBtn.classList.remove('open');
        menuBtn.setAttribute('aria-expanded', 'false');
        document.body.classList.remove('locked'); if (lenis) lenis.start(); menuOpen = false;
        return;
      }
      setMenu(false);
    }));
    /* Back or forward can bring this page out of the browser's cache exactly
       as it was left: menu open over it, from the link above. Shut it, with
       no wipe, so the page is simply there. */
    addEventListener('pageshow', (e) => {
      if (!e.persisted) return;
      if (menu.classList.contains('open')){
        menu.classList.add('snap'); menuBtn.classList.add('snap');
        setMenu(false);
        menuBusy = false;
      }
      requestAnimationFrame(() => requestAnimationFrame(() => { menu.classList.remove('snap'); menuBtn.classList.remove('snap'); }));
    });
    addEventListener('keydown', e => { if (e.key === 'Escape' && menuOpen) setMenu(false); });
    addEventListener('pagehide', () => { clearTimeout(drop); });

    /* The headline is rebuilt letter by letter so the pulse can run as a wave
       across it, and so hovering a card can swap the word outright. */
    const menuHead = menu.querySelector('[data-menu-head]');
    if (menuHead){
      const title = menuHead.textContent.trim();
      let n = 0;
      const letter = (ch) => {
        const el = document.createElement('span');
        el.className = 'letter';
        el.textContent = ch;
        if (!reduce) el.style.animationDelay = n * 90 + 'ms';
        n++;
        return el;
      };
      const headline = (text) => {
        menuHead.textContent = '';
        n = 0;
        const words = text.split(' ');
        words.forEach((word, i) => {
          const w = document.createElement('span');
          w.className = 'word';
          [...word].forEach(ch => w.appendChild(letter(ch)));
          menuHead.appendChild(w);
          // A real space would let a word break mid glyph run, so it gets a
          // letter of its own and the words stay atomic.
          if (i < words.length - 1) menuHead.appendChild(letter('\u00A0'));
        });
      };
      headline(title);
      if (!reduce) menuHead.classList.add('pulse');
      /* Coming back from the cache, the headline still showed the card last
         touched on the way out (a tap counts as hovering it). */
      addEventListener('pageshow', (e) => { if (e.persisted) headline(title); });

      menu.querySelectorAll('.bento-card[data-headline]').forEach(card => {
        const on = () => headline(card.dataset.headline);
        const off = () => headline(title);
        card.addEventListener('mouseenter', on);
        card.addEventListener('mouseleave', off);
        card.addEventListener('focus', on);
        card.addEventListener('blur', off);
      });
    }

    /* Local time where the work happens, not where the visitor is. */
    const clock = menu.querySelector('[data-clock]');
    if (clock){
      const fmt = new Intl.DateTimeFormat('en-GB', {
        hour:'2-digit', minute:'2-digit', timeZone:'Europe/London', timeZoneName:'short'
      });
      const tick = () => { clock.textContent = fmt.format(new Date()); };
      tick();
      setInterval(tick, 15000);
    }
  }

  /* ---- a project carrying over into its case study ---------------------
     The leaving page marks the trip (case-open or case-close) and site.css
     names the picture, but only when it is a tile to case study trip, the
     picture is actually on screen and the menu is shut. Otherwise the plain
     fade runs: a picture off screen or under the menu would fly in from
     nowhere. The arriving page marks the same trip in its head snippet. */
  addEventListener('pageswap', (e) => {
    const vt = e.viewTransition;
    if (!vt || !e.activation || !e.activation.entry) return;
    const path = (u) => { try { return new URL(u, location.href).pathname; } catch (x) { return ''; } };
    const CASE = /-case-study(\.html)?$/, LIST = /^\/(index(\.html)?|home|work(\.html)?)?$/;
    const here = location.pathname, to = path(e.activation.entry.url);
    const type = LIST.test(here) && CASE.test(to) ? 'case-open'
      : CASE.test(here) && LIST.test(to) && (e.activation.navigationType === 'traverse' || /^\/work/.test(to)) ? 'case-close' : '';
    if (!type || document.querySelector('.menu.open')) return;
    const el = document.querySelector('.vt-shot');
    const r = el && el.getBoundingClientRect();
    if (r && r.width && r.bottom > 0 && r.top < innerHeight) vt.types.add(type);
  });

  /* ---- reveal ---- */
  const revealables = document.querySelectorAll('.rv,.fade');
  if (reduce){
    revealables.forEach(el => el.classList.add('in'));
  } else {
    const io = new IntersectionObserver(entries => {
      entries.forEach(e => {
        if (!e.isIntersecting) return;
        e.target.classList.add('in');
        io.unobserve(e.target);
      });
    }, { threshold:0.12, rootMargin:'0px 0px -6% 0px' });
    revealables.forEach(el => io.observe(el));

    /* Arriving from another page. The browser is already fading and lifting
       the whole new document, and the reveals then slide the same heading a
       second time, further and slower, a fraction after it has settled. Two
       overlapping entrances is what reads as the page loading itself twice.

       So on a view transition, whatever is on screen is placed rather than
       revealed, and the transition is the only motion. Everything below the
       fold still reveals on the way down, and a cold load, a refresh or a
       browser without transitions is untouched. */
    const placeOnScreen = () => revealables.forEach(el => {
      const r = el.getBoundingClientRect();
      if (r.top < innerHeight && r.bottom > 0) el.classList.add('placed', 'in');
    });
    /* The head snippet marks a transition arrival before the first frame; this
       file may run after the pagereveal event below has already fired. */
    if (document.documentElement.classList.contains('vt-arrive')) placeOnScreen();
    addEventListener('pagereveal', (e) => {
      if (!e.viewTransition) return;
      revealables.forEach(el => {
        const r = el.getBoundingClientRect();
        /* Anything showing at all, rather than what the observer would have
           reached. The last strip of the screen is still the screen, and a
           line sitting there half faded is the same stutter in miniature. */
        if (r.top < innerHeight && r.bottom > 0) el.classList.add('placed', 'in');
      });
    });
  }
  document.querySelectorAll('[data-stagger]').forEach(group => {
    const step = parseInt(group.dataset.stagger, 10) || 90;
    group.querySelectorAll('.rv,.fade').forEach((el, i) => el.style.setProperty('--d', i * step + 'ms'));
  });

  /* ---- topographic contour background ----------------------------------
     A smooth scalar field is sampled on a coarse grid and traced with
     marching squares, so the lines genuinely morph rather than scroll past.
     Only panels currently on screen are drawn. */
  const fields = [];
  if (!reduce){
    const CELL = 26;           // px between samples
    /* Three contours rather than five. The reference for this is a relief map
       with a handful of big sweeping lobes, not a dense weave of squiggles,
       and every level you add is another line crossing everything else. */
    const LEVELS = [-1.1, 0.15, 1.4];
    /* How far the pointer reaches into the field, and how hard it pushes. The
       bump is added to the field's own value, so the contours bulge around the
       cursor and the tone under it lifts, which is what makes the whole thing
       look like it is being pushed about rather than panned. */
    const PUSH_R = 340, PUSH_A = 1.5;
    /* Hairlines at a third of full strength behind everything else. Rendering
       them at one and a half device pixels per CSS pixel cost more than twice
       the fill of rendering them at one, for a difference nobody can see, and
       two or three of these panels are on screen at any moment. */
    /* Not device pixels per CSS pixel but the reverse: the field is rendered at
       three quarters size and CSS scales it back up.

       The drawing itself turned out to be almost free once the trig came out,
       and the frames measure at a tenth of a millisecond. What actually cost
       the time was handing the browser two or three canvases the size of the
       viewport to present, over and over, while you scrolled. Three quarters
       is a little over half the pixels, and on hairlines at a third strength
       behind everything else the softening is not something you can find.
       Down again to six tenths now the tone layer means a second blit of the
       same canvas on every draw. */
    const DPR = 0.6;

    /* The field is three waves sampled at x = i * 0.26, y = j * 0.26:

         sin(x*.66 + t*.32) * cos(y*.58 - t*.24)
       + sin((x+y)*.42 - t*.19) * .85
       + cos(x*.27 - y*.34 + t*.28) * .75

       Every one of them separates. The first two factors depend on the column
       and the row on their own; the third wave runs on the sum of the two, so
       it is one table indexed by i + j; and the fourth comes apart with
       cos(u - v) = cos u cos v + sin u sin v into a column part and a row part.
       Worked out at each of two thousand grid points that was twelve thousand
       trig calls per field per draw, twenty five times a second, across every
       field on screen. Worked out once per column and once per row it is under
       four hundred, for exactly the same numbers. */
    const SX = 0.26;

    document.querySelectorAll('.bg').forEach(host => {
      host.innerHTML = '';
      const cv = document.createElement('canvas');
      host.appendChild(cv);
      const ctx = cv.getContext('2d');
      /* .hero is position:fixed, so its own IntersectionObserver reports it
         visible forever and its field kept redrawing at the footer. It is
         covered by main's opaque background once you are a viewport down. */
      const f = { host, cv, ctx, cols:0, rows:0, grid:null, w:0, h:0, on:false,
                  fixed: !!host.closest('[data-zoom]'), stroke:'', rgb:[255,255,255], top:0,
                  // Pointer position in the panel's own pixels, and how much of it to apply.
                  mx:-9999, my:-9999, push:0 };

      f.resize = () => {
        const r = host.getBoundingClientRect();
        if (!r.width || !r.height) return;
        const col = getComputedStyle(host).color.match(/\d+/g) || [255,255,255];
        f.stroke = `rgb(${col[0]},${col[1]},${col[2]})`;
        f.rgb = [+col[0], +col[1], +col[2]];
        f.w = r.width; f.h = r.height;
        cv.width = Math.round(r.width * DPR);
        cv.height = Math.round(r.height * DPR);
        f.cols = Math.ceil(r.width / CELL) + 2;
        f.rows = Math.ceil(r.height / CELL) + 2;
        f.grid = new Float32Array(f.cols * f.rows);
        /* One pixel per grid point, blown up to the panel by the browser. At
           this grid that is a twenty six times enlargement, and the bilinear
           smoothing that comes with it is exactly the soft tonal falloff the
           lobes want. Cheaper than any blur, and it is one blit. */
        f.buf = document.createElement('canvas');
        f.buf.width = f.cols; f.buf.height = f.rows;
        f.bctx = f.buf.getContext('2d');
        f.img = f.bctx.createImageData(f.cols, f.rows);
        f.ca = new Float32Array(f.cols);              // sin(x*.66 + t*.32)
        f.cu = new Float32Array(f.cols);              // cos(x*.27 + t*.28)
        f.su = new Float32Array(f.cols);              // sin(x*.27 + t*.28)
        f.dg = new Float32Array(f.cols + f.rows);     // sin((x+y)*.42 - t*.19)
        f.rv = new Float32Array(f.rows);              // cos(y*.34), no t in it
        f.rw = new Float32Array(f.rows);              // sin(y*.34), no t in it
        for (let j = 0; j < f.rows; j++){
          const v = j * SX * 0.34;
          f.rv[j] = Math.cos(v); f.rw[j] = Math.sin(v);
        }
      };
      f.resize();
      fields.push(f);

      new IntersectionObserver(es => es.forEach(e => { f.on = e.isIntersecting; }),
        { rootMargin:'120px' }).observe(host);
    });

    addEventListener('resize', () => fields.forEach(f => f.resize()));

    /* The pointer only ever exists in the hero, so only the hero's field takes
       one. Every other panel keeps the cheap path with nothing to follow. */
    window.HERO_FIELD = fields.find(f => f.fixed) || null;

    /* Marching squares, one segment per crossed cell edge pair.

       Two things were being done at full size that only needed doing at the
       size you can see. A panel three viewports tall traced every one of its
       cells, five levels deep, twenty five times a second, for the one
       screenful on screen; and each cell built four closures returning a pair
       of coordinates, which on such a panel came to six figures of throwaway
       objects per draw. Now only the band in the viewport is sampled, traced
       and cleared, and the edge crossings are worked out in place. */
    function draw(f, t){
      const { ctx, cols, rows, grid } = f;
      if (!grid) return;
      // f.top is taken in the frame's read pass; reading it here would force a
      // layout in the middle of the write pass.
      const j0 = Math.max(0, Math.floor((-f.top - CELL) / CELL));
      const jN = Math.min(rows, Math.ceil((-f.top + innerHeight) / CELL) + 2);
      if (jN - j0 < 2) return;

      ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
      ctx.clearRect(0, j0 * CELL, f.w, (jN - j0) * CELL);

      const { ca, cu, su, dg, rv, rw } = f;
      for (let i = 0; i < cols; i++){
        const x = i * SX, u = x * 0.27 + t * 0.28;
        ca[i] = Math.sin(x * 0.66 + t * 0.32);
        cu[i] = Math.cos(u); su[i] = Math.sin(u);
      }
      for (let k = 0, n = dg.length; k < n; k++) dg[k] = Math.sin(k * SX * 0.42 - t * 0.19);

      /* The pointer's bump is added to the field's own value. It is a plain
         falloff rather than a coordinate warp, because warping the sample
         position would make every point unique and cost back the whole trig
         saving above; adding to the value keeps the tables and still bulges
         the contours around the cursor, which is the part you can see. */
      const push = f.push, mx = f.mx, my = f.my;
      const R2 = PUSH_R * PUSH_R;

      for (let j = j0; j < jN; j++){
        const row = j * cols;
        const rb = Math.cos(j * SX * 0.58 - t * 0.24), v = rv[j], wv = rw[j];
        const dy = j * CELL - my, dy2 = dy * dy;
        for (let i = 0; i < cols; i++){
          let g = ca[i] * rb
                + dg[i + j] * 0.85
                + (cu[i] * v + su[i] * wv) * 0.75;
          if (push > 0.002){
            const dx = i * CELL - mx;
            const q = 1 - (dx * dx + dy2) / R2;
            if (q > 0) g += PUSH_A * push * q * q;
          }
          grid[row + i] = g;
        }
      }

      /* ---- the tone under the lines ----
         One byte of alpha per grid point, mapped from the field's own value,
         then blown up over the panel. The lines alone read as a wire drawing;
         what the reference actually looks like is soft ground with the
         contours drawn on top of it. */
      const px = f.img.data, rgb = f.rgb;
      for (let j = j0; j < jN; j++){
        const row = j * cols;
        for (let i = 0; i < cols; i++){
          const k = (row + i) * 4;
          px[k] = rgb[0]; px[k+1] = rgb[1]; px[k+2] = rgb[2];
          // Only the raised half of the field takes tone, so the lobes read as
          // ground rising out of the page rather than an even wash.
          /* Kept to a whisper. The lines are what carry this, and tone at
             any real strength turns a black page maroon rather than reading
             as ground. */
          const a = (grid[row + i] - 0.15) / 2.1;
          px[k+3] = a <= 0 ? 0 : (a >= 1 ? 72 : (a * a * 72) | 0);
        }
      }
      f.bctx.putImageData(f.img, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.globalAlpha = 0.9;
      /* Half a cell back on each axis: grid point i sits at i * CELL, but the
         pixel that carries it covers CELL wide centred half a cell along. */
      ctx.drawImage(f.buf, 0, j0, cols, jN - j0,
                    -CELL / 2, j0 * CELL - CELL / 2, cols * CELL, (jN - j0) * CELL);
      ctx.globalAlpha = 1;

      // Strokes go down opaque and the host's opacity sets the strength, so a
      // theme can tune both from CSS and crossings do not double darken.
      // Resolved when the field is sized rather than every draw: a
      // getComputedStyle here forces a style recalc inside the frame.
      ctx.strokeStyle = f.stroke;
      ctx.lineWidth = 1.4;
      ctx.beginPath();

      for (const lv of LEVELS){
        for (let j = j0; j < jN - 1; j++){
          const row = j * cols, nxt = row + cols, y = j * CELL, y2 = y + CELL;
          for (let i = 0; i < cols - 1; i++){
            const a = grid[row + i],     b = grid[row + i + 1],
                  c = grid[nxt + i + 1], d = grid[nxt + i];
            let m = 0;
            if (a > lv) m |= 8;
            if (b > lv) m |= 4;
            if (c > lv) m |= 2;
            if (d > lv) m |= 1;
            if (m === 0 || m === 15) continue;

            const x = i * CELL, x2 = x + CELL;
            switch (m){
              case 1: case 14:
                ctx.moveTo(x, y + CELL * (lv - a) / (d - a));
                ctx.lineTo(x + CELL * (lv - d) / (c - d), y2); break;
              case 2: case 13:
                ctx.moveTo(x + CELL * (lv - d) / (c - d), y2);
                ctx.lineTo(x2, y + CELL * (lv - b) / (c - b)); break;
              case 3: case 12:
                ctx.moveTo(x, y + CELL * (lv - a) / (d - a));
                ctx.lineTo(x2, y + CELL * (lv - b) / (c - b)); break;
              case 4: case 11:
                ctx.moveTo(x + CELL * (lv - a) / (b - a), y);
                ctx.lineTo(x2, y + CELL * (lv - b) / (c - b)); break;
              case 6: case 9:
                ctx.moveTo(x + CELL * (lv - a) / (b - a), y);
                ctx.lineTo(x + CELL * (lv - d) / (c - d), y2); break;
              case 7: case 8:
                ctx.moveTo(x, y + CELL * (lv - a) / (d - a));
                ctx.lineTo(x + CELL * (lv - a) / (b - a), y); break;
              case 5:
                ctx.moveTo(x, y + CELL * (lv - a) / (d - a));
                ctx.lineTo(x + CELL * (lv - a) / (b - a), y);
                ctx.moveTo(x + CELL * (lv - d) / (c - d), y2);
                ctx.lineTo(x2, y + CELL * (lv - b) / (c - b)); break;
              case 10:
                ctx.moveTo(x + CELL * (lv - a) / (b - a), y);
                ctx.lineTo(x2, y + CELL * (lv - b) / (c - b));
                ctx.moveTo(x, y + CELL * (lv - a) / (d - a));
                ctx.lineTo(x + CELL * (lv - d) / (c - d), y2); break;
            }
          }
        }
      }
      ctx.stroke();
    }
    fields.draw = draw;
  }

  /* ---- header colour, read from whatever section is under it ---- */
  const lightSections = [...document.querySelectorAll('.s-light,.s-red')];
  /* Reads are taken in the frame's read pass and handed in, so this cannot
     force a second layout after the frame has already written styles. */
  function updateHead(onLight){
    if (!head || menuOpen) return;
    head.classList.toggle('on-light', onLight);
    /* On a phone the header gets a backing once the page moves, so copy
       scrolling up under the name and the button does not show through
       them (site.css). The colour comes from the section under it. */
    const sy = lenis ? lenis.scroll : scrollY;
    head.classList.toggle('scrolled', sy > 24);
    let red = false;
    if (sy > 24) for (const sec of redSections){ const r = sec.getBoundingClientRect(); if (r.top <= 30 && r.bottom > 30){ red = true; break; } }
    head.classList.toggle('on-red', red);
  }
  const redSections = [...document.querySelectorAll('.s-red')];

  /* ---- scroll-driven pieces ---- */
  const marquees = [...document.querySelectorAll('[data-marquee]')].map(el => ({
    el, base:parseFloat(el.dataset.marquee) || 0.5, offset:0, width:0
  }));
  const measure = () => marquees.forEach(m => {
    const first = m.el.firstElementChild;
    m.width = first ? first.getBoundingClientRect().width : 0;
  });
  measure();
  addEventListener('resize', measure);

  /* ---- who you get: a pinned deck ---------------------------------------
     Driven entirely by where the wrap sits, so it is a pure function of
     scroll: no state to get stuck, and dragging the bar backwards runs it
     backwards. The last viewport of the wrap is the exit, where the section
     falls back and the one after it climbs over the top. */
  const who = (() => {
    const wrap = document.querySelector('[data-who]');
    if (!wrap) return null;
    const pin = wrap.querySelector('.who-pin');
    const cards = [...wrap.querySelectorAll('[data-who-card]')];
    const steps = [...wrap.querySelectorAll('[data-who-step]')];
    const ticks = [...wrap.querySelectorAll('.who-tick i')];
    if (!pin || cards.length < 2) return null;

    /* A slot whose photograph is not there yet falls back to the one that is,
       cropped differently per card so the sequence still reads. Drop the real
       files in and this never runs. */
    wrap.querySelectorAll('[data-who-img]').forEach(im => {
      const swap = () => {
        const fb = im.dataset.fallback;
        if (fb && !im.src.endsWith(fb)) im.src = fb;
      };
      /* This file runs at the end of the body, by which time a missing image
         has already failed and dispatched its error. Listening alone catches
         nothing; a decoded image reports a natural width, so a complete one
         with none is one that has already given up. */
      if (im.complete && im.naturalWidth === 0) swap();
      else im.addEventListener('error', swap, { once:true });
    });

    // Top of the deck paints over the ones beneath it.
    cards.forEach((c, i) => { c.style.zIndex = String(cards.length - i); });
    return { wrap, pin, cards, steps, ticks, n: cards.length, top: 0, h: 0, last: -1 };
  })();

  const parallax = [...document.querySelectorAll('[data-parallax]')].map(el => ({
    el, amount:parseFloat(el.dataset.parallax) || 0.12, y:0
  }));

  /* The width axis genuinely changes a glyph's advance, so an element whose
     box is sized by its own content re-lays the page out on every scroll
     frame. Locked at the resting width, which is the widest the stretch ever
     is, the glyphs move inside a box that does not. */
  const stretch = [...document.querySelectorAll('[data-stretch]')];
  function lockStretch(){
    for (const el of stretch){
      el.style.width = '';
      el.style.fontVariationSettings = '';
      const w = el.getBoundingClientRect().width;
      if (w > 0) el.style.width = w.toFixed(2) + 'px';
    }
  }
  if (stretch.length){
    if (document.fonts && document.fonts.status !== 'loaded') document.fonts.ready.then(lockStretch);
    else lockStretch();
    let st = 0;
    addEventListener('resize', () => { clearTimeout(st); st = setTimeout(lockStretch, 160); }, { passive:true });
  }

  /* ---- letter wave ------------------------------------------------------
     A weight and width swell travels through the name and settles behind
     itself. Both axes genuinely change a glyph's advance width, so animating
     them on running text would reflow the line every frame and the letters
     would jitter against each other. Each letter therefore gets a box locked
     to the width it has at rest, measured once after the font is ready; the
     glyph varies inside a box that never moves, so the line never relays out.
     The same lock removes the reflow the scroll driven width change used to
     cause on the whole h1. */
  const waves = [];
  /* Oscillates around the 800 the design already sets rather than dipping well
     under it, and the swell is kept small: every box is locked at the widest
     the wave reaches, so a big amplitude buys air around every letter at rest
     and loosens tracking that is meant to be tight. */
  const WAVE_W0 = 745, WAVE_W1 = 875, WAVE_D = 3.4;   // weight floor, weight peak, width swell
  const WAVE_PEAK = `'wght' ${WAVE_W1},'wdth' ${112 + WAVE_D}`;
  /* Re-run whenever the type can have changed size. The boxes are absolute
     pixel values taken at one font-size, and .huge is clamp(...,16.5vw,...):
     a phone rotated from 390 to 844 more than doubles the size while every
     box keeps its portrait width, and the name collapses into a pile of
     overlapping glyphs until the next full load. Measuring is cheap and only
     happens on a settled resize. */
  function measureWave(w, force){
    const { host, letters } = w;
    /* Setting the boxes changes the h1's own layout width, which is what the
       ResizeObserver below watches, so without this it would re-measure
       forever. The font size is what actually matters and it is what is
       compared: a run that would change nothing does nothing. */
    const fs = parseFloat(getComputedStyle(host).fontSize) || 0;
    if (!force && Math.abs(fs - (w.fs || 0)) < 0.5) return;
    w.fs = fs;
    letters.forEach(sp => { sp.style.width = ''; sp.style.fontVariationSettings = WAVE_PEAK; });
    const k = host.offsetWidth > 0
      ? host.getBoundingClientRect().width / host.offsetWidth
      : 1;
    const widest = letters.map(sp => sp.getBoundingClientRect().width / k);
    letters.forEach((sp, i) => {
      sp.style.width = widest[i].toFixed(2) + 'px';
      sp.style.fontVariationSettings = '';
    });
  }

  function buildWave(){
    document.querySelectorAll('[data-wave]').forEach(host => {
      if (host.dataset.waveBuilt) return;
      host.dataset.waveBuilt = '1';
      // The visible text becomes decoration; the real name lives on the label.
      if (!host.getAttribute('aria-label')) host.setAttribute('aria-label', host.textContent.replace(/\s+/g, ' ').trim());

      const letters = [];
      host.querySelectorAll('.rv > *').forEach(line => {
        const text = line.textContent;
        const red = !!line.querySelector('em');
        line.textContent = '';
        line.setAttribute('aria-hidden', 'true');
        [...text].forEach(ch => {
          const sp = document.createElement('span');
          sp.className = 'wv' + (red ? ' wv-red' : '');
          sp.textContent = ch === ' ' ? '\u00A0' : ch;
          line.appendChild(sp);
          letters.push(sp);
        });
      });
      /* Locked at the WIDEST the wave will ever push a letter, not at rest.
         Locking at rest looks right until the swell arrives, at which point
         the glyph overflows its box and collides with its neighbour, which is
         very visible at this tracking.

         getBoundingClientRect reports painted pixels, so any transform on an
         ancestor scales what it returns. The intro has this very h1 scaled to
         0.30 while it runs, which locked every box to a third of its glyph and
         piled the letters on top of each other. offsetWidth is layout width
         and ignores transforms, so the ratio of the two is whatever scale is
         in force right now, whoever applied it. */
      const w = { host, letters };
      measureWave(w, true);
      waves.push(w);
    });
  }
  if (!reduce){
    /* Built once the admin's saved text is in: splitting the name into
       letters first meant a saved edit to it wrote over the letters (that
       line stopped waving) or was lost (the red line's own element was gone).
       The content usually lands in a few milliseconds; if it never does, the
       wave starts anyway. */
    let waveStarted = false;
    const startWave = () => {
      if (waveStarted) return;
      waveStarted = true;
      if (document.fonts && document.fonts.status !== 'loaded') document.fonts.ready.then(buildWave);
      else buildWave();
    };
    if (document.documentElement.dataset.content === 'on') startWave();
    else { addEventListener('content:applied', startWave, { once:true }); setTimeout(startWave, 1200); }

    /* A resize is the obvious trigger. Firefox's "zoom text only" is the one
       that is not: it changes the rendered size without firing resize at all,
       so the h1's own layout width is watched instead, which moves either way. */
    let wt = 0;
    const remeasure = () => { clearTimeout(wt); wt = setTimeout(() => waves.forEach(w => measureWave(w)), 160); };
    addEventListener('resize', remeasure, { passive:true });
    if (window.ResizeObserver){
      const ro = new ResizeObserver(remeasure);
      document.querySelectorAll('[data-wave]').forEach(h => ro.observe(h));
    }
  }

  /* Hero recedes as you leave it, rather than just scrolling away */
  const zoomer = document.querySelector('[data-zoom]');

  let last = scrollY, vel = 0, smoothVel = 0, lastField = 0, lastPush = 0;

  function frame(time){
    if (lenis) lenis.raf(time);
    const sy = lenis ? lenis.scroll : scrollY;
    const vh = innerHeight;
    let onLight = false;
    // The open menu covers the lot, and the wipe is still covering it for most
    // of a second after you press close. That is why opening and closing it
    // used to stutter: a full screen wipe, a staggered grid of cards and every
    // contour field on the page, all going at once.
    const hidden = menuOpen || menuBusy || MOTION.paused;

    /* ---- read pass -------------------------------------------------------
       Every layout read the frame needs happens here, before a single style
       is written. Interleaving them forced a synchronous layout on each
       switch, several times a frame, which is what made scrolling stutter.
       While the menu is open there is nothing on screen to measure. */
    if (!hidden){
      for (const p of parallax) p.box = p.el.parentElement.getBoundingClientRect();
      for (const f of fields) if (f.on) f.top = f.host.getBoundingClientRect().top;
      if (who){ const r = who.wrap.getBoundingClientRect(); who.top = r.top; who.h = r.height; }
      for (const sec of lightSections){
        const r = sec.getBoundingClientRect();
        if (r.top <= 30 && r.bottom > 30){ onLight = true; break; }
      }
    }

    /* ---- compute ---- */
    vel = sy - last;
    last = sy;
    smoothVel = lerp(smoothVel, vel, 0.12);
    const cv = clamp(smoothVel, -90, 90);
    // Once you are a viewport down, main's opaque background covers the hero
    // completely, so nothing inside it is worth drawing either.
    const heroGone = sy >= vh || hidden;

    /* ---- write pass ---- */
    if (zoomer){
      const p = clamp(sy / vh, 0, 1);
      const eased = p * p;
      zoomer.style.transform = `scale(${(1 - eased * 0.14).toFixed(4)})`;
      zoomer.style.opacity = (1 - eased * 0.85).toFixed(3);
      zoomer.style.borderRadius = (eased * 28).toFixed(1) + 'px';
    }

    for (const m of marquees){
      if (!m.width || hidden) continue;
      m.offset = (m.offset + m.base + cv * 0.35) % m.width;
      if (m.offset < 0) m.offset += m.width;
      m.el.style.transform = `translate3d(${-m.offset}px,0,0)`;
    }

    for (const p of parallax){
      const box = p.box;
      if (!box || box.bottom < -200 || box.top > vh + 200) continue;
      const prog = (box.top + box.height / 2 - vh / 2) / vh;
      p.y = lerp(p.y, -prog * box.height * p.amount, 0.12);
      p.el.style.transform = `translate3d(0,${p.y.toFixed(2)}px,0) scale(1.18)`;
    }

    const wdth = 112 - Math.min(Math.abs(cv), 60) * 0.42;
    for (const el of stretch) el.style.fontVariationSettings = `'wght' 800,'wdth' ${wdth.toFixed(1)}`;

    if (who && !hidden){
      const run = who.h - vh;                       // scroll available while pinned
      const p = run > 0 ? clamp(-who.top / run, 0, 1) : 0;
      /* The swipes take all but the last viewport of the wrap; that one is
         the way out. With four cards that is three swipes, one per screen. */
      const SW = (who.n - 1) / who.n;
      const f = clamp(p / SW, 0, 1) * (who.n - 1);  // 0 .. n-1, fractional

      /* Nine style writes a frame for a section that has not moved is nine
         style writes a frame wasted, and the pointer effects in the hero pay
         for it: the deck is two viewports below and still nothing changed. */
      if (who.pp === undefined || Math.abs(p - who.pp) > 0.0004){
      who.pp = p;

      for (let i = 0; i < who.n; i++){
        // How far this card is through being dealt off the top of the deck.
        const d = clamp(f - i, 0, 1);
        const e = d * d * (3 - 2 * d);
        who.cards[i].style.transform = d > 0
          ? `translate3d(0,${(e * 118).toFixed(2)}%,0) rotate(${(e * 3.5).toFixed(2)}deg)`
          : 'translate3d(0,0,0)';
        who.cards[i].style.opacity = (1 - e * 0.15).toFixed(3);
      }

      for (let i = 0; i < who.steps.length; i++){
        const d = f - i;                            // negative before, positive after
        /* Steeper than the distance between steps, so one paragraph is gone
           before the next arrives. Overlapping them at half opacity put two
           different paragraphs on top of each other and neither could be
           read. */
        const a = clamp(1 - Math.abs(d) * 1.85, 0, 1);
        who.steps[i].style.opacity = (a * a).toFixed(3);
        who.steps[i].style.transform = `translate3d(0,${(-d * 34).toFixed(1)}px,0)`;
        who.steps[i].style.pointerEvents = a > 0.5 ? 'auto' : 'none';
        // and out of the tab order while it cannot be seen: a link in a faded
        // step (the pricing page, in step three) took focus invisibly
        // (read back, not assumed: unpinned layouts show every step whatever is written here)
        const live = parseFloat(getComputedStyle(who.steps[i]).opacity) > 0.5;
        if (who.steps[i].inert === live) who.steps[i].inert = !live;
      }

      const at = Math.round(f);
      if (at !== who.last){
        who.last = at;
        who.ticks.forEach((t, i) => t.classList.toggle('on', i <= at));
      }

      // The exit. Same language as the hero's, because it is the same move.
      const o = clamp((p - SW) / (1 - SW), 0, 1);
      const oe = o * o;
      who.pin.style.transform = `scale(${(1 - oe * 0.13).toFixed(4)})`;
      who.pin.style.opacity = (1 - oe * 0.8).toFixed(3);
      who.pin.style.borderRadius = (oe * 26).toFixed(1) + 'px';
      }
    }

    /* The wave rides on the same width, so the two are one value per letter
       rather than two systems overwriting each other. It flattens while the
       page is moving, and stops entirely once the hero is covered. */
    if (waves.length && !heroGone){
      const t = time * 0.0009;
      const calm = 1 - Math.min(Math.abs(cv), 40) / 40;
      for (const w of waves){
        for (let i = 0; i < w.letters.length; i++){
          const sn = (Math.sin(t - i * 0.42) + 1) / 2;
          const e = sn * sn * (3 - 2 * sn);
          const wg = WAVE_W0 + e * (WAVE_W1 - WAVE_W0) * calm;
          const wd = wdth + e * WAVE_D * calm;
          w.letters[i].style.fontVariationSettings = `'wght' ${wg.toFixed(0)},'wdth' ${wd.toFixed(1)}`;
        }
      }
    }

    /* Contours run slower than the scroll work, which is plenty for a field
       this slow. The hero's is skipped once it is covered. */
    /* The hero's field follows the pointer, so it cannot wait on the slow
       clock the others share: while the push is live it redraws with the rest
       of the frame. */
    const hf = window.HERO_FIELD;
    /* Sixteen a second while the pointer pushes it, not sixty. The push eases
       in over about a third of a second, so it still arrives smoothly, and
       this is a viewport sized canvas being presented every time it is drawn:
       at the denser field the tracing alone is four times the work. */
    const pushing = hf && hf.push > 0.02 && !heroGone && !hidden && time - lastPush > 64;
    if (fields.draw && !hidden && (pushing || time - lastField > 62)){
      const slow = time - lastField > 62;
      if (slow) lastField = time;
      if (pushing) lastPush = time;
      /* Deliberately slow. A faster clock was tried against the reference and
         it reads as restless rather than alive: the field is meant to be
         something you notice on the second look, not something competing with
         the name in front of it. */
      const t = time * 0.00035;
      for (const f of fields){
        if (!f.on) continue;
        if (f.fixed && heroGone) continue;
        // On a pointer frame only the hero's field is redrawn; the rest have
        // not changed and are not worth re-presenting.
        if (!slow && f !== hf) continue;
        fields.draw(f, t);
      }
    }

    updateHead(onLight);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  /* A cross origin iframe fires load even when the fetch failed and the
     browser painted its own error page, so the load event cannot be trusted
     on its own. Probe the host first: a no-cors request resolves opaque when
     the server answers and rejects when it is unreachable. That catches a
     dead host. A host that answers but refuses to be framed is not
     detectable from this side at all, which is why the link out is always
     rendered next to the frame. */
  function reachable(url){
    return fetch(url, { mode:'no-cors', cache:'no-store' }).then(() => true).catch(() => false);
  }
  function stalled(box){
    box.classList.add('stalled');
    box.classList.remove('loading');
    const veil = box.querySelector('.live-veil');
    const label = veil && veil.querySelector('span');
    /* A panel that cannot embed should not read as an error to somebody who
       never knew it was going to be an embed. Where the card already leads
       somewhere sensible it says so instead. */
    if (label) label.textContent = (veil && veil.dataset.stall) || 'Could not embed, open it in a tab';
  }

  /* One arming routine for both kinds of embed. There used to be two, which
     is how the scaled panels ended up permanently reading Loading: the class
     that lifts the veil was added to a wrapper the stylesheet only looked for
     on the other kind. Everything an embed needs to do now happens here once.

     The load event cannot be trusted alone across origins, so there are two
     ways out of the loading state besides a clean load: the reachability
     probe above, and a timer, because a host that accepts the connection and
     then never finishes leaves the load event pending indefinitely. */
  const EMBED_WAIT = 12000;

  /* The frame itself is not in the page. An iframe written into the HTML,
     even an empty one waiting for its address, makes Chrome drop the page
     transition into that page, so the homepage, Work and the case study
     arrived with a cut on desktop. The markup carries a placeholder with the
     frame's details instead, and the frame is made here, already pointed at
     its site, when it is wanted. */
  function makeFrame(slot){
    const f = document.createElement('iframe');
    for (const [k, v] of Object.entries(slot.dataset)) if (k !== 'title' && k !== 'quiet') f.dataset[k] = v;
    f.title = slot.dataset.title || 'The live site';
    if ('quiet' in slot.dataset){ f.tabIndex = -1; f.setAttribute('aria-hidden', 'true'); }
    return f;
  }

  function armEmbed(box, slot, done){
    if (box.dataset.started) return;
    box.dataset.started = '1';
    box.classList.add('loading');

    let settled = false, iframe = null;
    const finish = ok => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      box.classList.remove('loading');
      if (!ok) return stalled(box);
      box.classList.add('loaded');
      iframe.classList.add('on');
      if (done) done();
    };
    const timer = setTimeout(() => finish(false), EMBED_WAIT);

    reachable(slot.dataset.src).then(ok => {
      if (!ok) return finish(false);
      iframe = makeFrame(slot);
      iframe.addEventListener('load', () => finish(true), { once:true });
      iframe.addEventListener('error', () => finish(false), { once:true });
      iframe.src = slot.dataset.src;
      slot.replaceWith(iframe);
      if (done) done();                 // sized before it lays out, not after
    });
  }

  /* Phones and tablets get the still instead of the running site. The
     Abinci homepage runs a 3D scene, and on an iPhone every frame on the
     page shares one memory allowance with the page itself: one desktop sized
     copy of that scene in a frame was enough for Safari to kill the whole
     tab. Android copes, iOS does not, and there is no way to ask a phone how
     much room it has left, so touch screens and narrow windows never load
     the frame at all. The still is a real screenshot of the same page, and
     the link out is there for anyone who wants the real thing. */
  const STILL = matchMedia('(hover: none), (pointer: coarse), (max-width: 820px)').matches;

  function still(box, slot){
    if (box.dataset.started) return;
    box.dataset.started = '1';
    slot.remove();
    if (box.querySelector('img')) box.classList.add('loaded');
    else stalled(box);
  }

  function arm(box, slot, done){
    if (STILL) return still(box, slot);
    onApproach(box, () => armEmbed(box, slot, done));
  }

  function onApproach(box, run){
    new IntersectionObserver((entries, obs) => {
      for (const e of entries){
        if (!e.isIntersecting) continue;
        obs.disconnect();
        run();
        return;
      }
    }, { rootMargin:'200px' }).observe(box);
  }

  /* Live embeds load themselves once they scroll into view, so the real site
     is simply there. The veil covers the load, and the open-in-a-tab link
     stays put in case the host refuses to be framed, which is not detectable
     from here across origins. */
  document.querySelectorAll('.live-frame').forEach(frame => {
    const slot = frame.querySelector('.frame-slot[data-live]');
    if (!slot || !slot.dataset.src) return;
    arm(frame, slot);
  });

  /* Scaled live frames render at desktop width then shrink to fit their box,
     so the embed shows the real desktop layout rather than a squashed one. */
  let minis = [...document.querySelectorAll('.mini-live')];
  function fitMinis(){
    for (const box of minis){
      const iframe = box.querySelector('iframe');
      if (!iframe) continue;
      const vw = parseInt(iframe.dataset.vw, 10) || 1440;
      const vh = parseInt(iframe.dataset.vh, 10) || 900;
      const r = box.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const scale = Math.max(r.width / vw, r.height / vh);
      iframe.style.width = vw + 'px';
      iframe.style.height = vh + 'px';
      iframe.style.transform = `scale(${scale})`;
      tellScale(iframe, scale);
    }
  }
  /* A wheel turned over a scaled frame scrolls the site inside by the turn
     divided by the scale, so at 0.45 a notch races through 2.2 times the
     page. The site inside cannot be scrolled from here (another origin), so
     it is told its scale and, where it listens, scrolls at its own pace.
     Abinci listens in js/portfolio-frame.js; a site that does not simply
     ignores the message. */
  function tellScale(iframe, scale){
    if (!iframe.classList.contains('on') || !iframe.contentWindow) return;
    try {
      iframe.contentWindow.postMessage({ type:'21p:frame', scale }, new URL(iframe.src).origin);
    } catch (e) {}
  }
  function armMinis(){
    minis = [...document.querySelectorAll('.mini-live')];
    fitMinis();
    minis.forEach(box => {
      const slot = box.querySelector('.frame-slot');
      if (!slot || !slot.dataset.src || box.dataset.armed) return;
      box.dataset.armed = '1';
      arm(box, slot, fitMinis);
    });
  }
  armMinis();
  addEventListener('resize', fitMinis);

  /* ---- full screen stills -------------------------------------------------
     On a phone a project's frames are pictures you scroll past: a frame that
     scrolled on its own caught the swipe meant for the page. Any frame marked
     data-expand gets a Full screen button there instead, which opens the
     still at the phone's own width, 1:1, to scroll through, with a way out to
     the real site. The back gesture closes it, as it would any page. */
  const expandable = [...document.querySelectorAll('[data-expand]')];
  if (expandable.length){
    const narrowView = matchMedia('(hover: none), (pointer: coarse), (max-width: 820px)');   // the same screens STILL serves
    let viewer = null, vImg, vOpen, vClose, vScroll, lastFocus = null, isOpen = false;

    const build = () => {
      viewer = document.createElement('div');
      viewer.className = 'viewer';
      viewer.hidden = true;
      viewer.setAttribute('role', 'dialog');
      viewer.setAttribute('aria-modal', 'true');
      viewer.setAttribute('data-lenis-prevent', '');
      viewer.innerHTML =
        '<div class="viewer-bar">' +
          '<a class="viewer-open" target="_blank" rel="noopener">Open the real site</a>' +
          '<button class="viewer-close" type="button">Close</button>' +
        '</div>' +
        '<div class="viewer-scroll"><img alt=""></div>';
      document.body.appendChild(viewer);
      vImg = viewer.querySelector('img');
      vOpen = viewer.querySelector('.viewer-open');
      vClose = viewer.querySelector('.viewer-close');
      vScroll = viewer.querySelector('.viewer-scroll');
      vClose.addEventListener('click', () => hide(false));
      viewer.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') hide(false);
        if (e.key === 'Tab'){                      // keep focus inside
          const f = [vOpen, vClose].filter(x => !x.hidden);
          const i = f.indexOf(document.activeElement);
          e.preventDefault();
          f[(i + (e.shiftKey ? f.length - 1 : 1)) % f.length].focus();
        }
      });
    };

    const show = (box) => {
      const img = box.querySelector('img');
      if (!img) return;
      if (!viewer) build();
      vImg.src = img.currentSrc || img.src;
      /* A phone still is shown at the phone's own width; a desktop still (a
         tablet gets those) at desktop width, never blown up past either. */
      vImg.style.maxWidth = (img.naturalWidth || 0) > 1600 ? '1440px' : '390px';
      vImg.alt = img.alt || '';
      viewer.setAttribute('aria-label', img.alt || 'Full screen');
      const href = box.dataset.expandHref;
      vOpen.hidden = !href;
      if (href) vOpen.href = href;
      vScroll.scrollTop = 0;
      viewer.hidden = false;
      document.body.classList.add('locked');
      if (lenis) lenis.stop();
      lastFocus = document.activeElement;
      vClose.focus({ preventScroll:true });
      isOpen = true;
      try { history.pushState({ viewer:true }, ''); } catch (e) {}
    };

    const hide = (fromHistory) => {
      if (!isOpen) return;
      isOpen = false;
      viewer.hidden = true;
      document.body.classList.remove('locked');
      if (lenis) lenis.start();
      if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll:true });
      if (!fromHistory) history.back();
    };
    addEventListener('popstate', () => hide(true));

    expandable.forEach(box => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'expand-btn';
      btn.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 6V1.5H6M10 1.5h4.5V6M14.5 10v4.5H10M6 14.5H1.5V10"/></svg><span>Full screen</span>';
      btn.addEventListener('click', () => show(box));
      box.after(btn);                     // under the frame, never over the site in it
      box.addEventListener('click', (e) => {
        if (!narrowView.matches) return;
        e.preventDefault();
        show(box);
      });
    });
  }
  /* The Work page can build its tiles after this ran, from content saved in
     the admin, so anything that arrives later says so and gets armed too. */
  addEventListener('embeds:added', armMinis);


  /* ---- the client marks, one at a time ----------------------------------
     A window one mark tall with the marks stacked inside it. Each turn the one
     showing rides up and out while the next comes up from underneath, then the
     one that left is put back below without animating, ready for its turn
     again. Two marks or fewer than two and there is nothing to cycle. */
  document.querySelectorAll('[data-mark-swap]').forEach(win => {
    const marks = [...win.querySelectorAll('.brandmark')];
    if (marks.length < 2){ win.classList.add('no-cycle'); return; }
    const HOLD = 3400, SLIDE = 620;
    let at = 0, timer = 0;

    const step = () => {
      const going = marks[at];
      at = (at + 1) % marks.length;
      const coming = marks[at];
      going.dataset.at = 'out';
      coming.dataset.at = 'in';
      /* Put the one that left back underneath without it tweening the whole
         way round the window. The reflow is what stops the restored
         transition picking the change up. */
      setTimeout(() => {
        going.style.transition = 'none';
        going.dataset.at = 'next';
        void going.offsetWidth;
        going.style.transition = '';
      }, SLIDE + 30);
    };

    const start = () => {
      stop();
      if (reduce || MOTION.paused || document.hidden) return;
      timer = setInterval(step, HOLD);
    };
    const stop = () => { clearInterval(timer); timer = 0; };

    start();
    addEventListener('motionchange', start);
    document.addEventListener('visibilitychange', start);
  });

  /* Numbers count up the first time they are scrolled to, once each. A figure
     that lands rather than simply being there is the difference between a
     claim and a result. */
  document.querySelectorAll('[data-count]').forEach(el => {
    const to = parseFloat(el.dataset.count);
    if (!isFinite(to)) return;
    const pre = el.dataset.prefix || '', suf = el.dataset.suffix || '';
    if (reduce){ el.textContent = pre + to + suf; return; }
    new IntersectionObserver((entries, obs) => {
      entries.forEach(e => {
        if (!e.isIntersecting) return;
        obs.disconnect();
        if (MOTION.paused){ el.textContent = pre + to + suf; return; }
        const t0 = performance.now(), MS = 1100;
        (function step(now){
          const p = Math.min((now - t0) / MS, 1);
          // Out cubic: quick off the mark, settles onto the figure.
          const e2 = 1 - Math.pow(1 - p, 3);
          el.textContent = pre + Math.round(to * e2) + suf;
          if (p < 1) requestAnimationFrame(step);
        })(t0);
      });
    }, { threshold:0.6 }).observe(el);
  });

  /* ---- the question drawers ---------------------------------------------
     details opens and closes by putting its content in and out of the layout
     outright, so there is nothing in between for a transition to hold on to.
     Opening is left to the browser, because the grid row grows from nothing
     on its own. Closing is intercepted: the element is kept open, marked as
     closing so the open rules can be undone, and only actually closed once
     the row has finished collapsing. */
  document.querySelectorAll('details.qa').forEach(d => {
    const sum = d.querySelector('summary');
    const body = d.querySelector('.qa-body');
    if (!sum || !body) return;
    let closing = false, guard = 0;

    const finish = () => {
      clearTimeout(guard);
      closing = false;
      d.open = false;
      d.classList.remove('closing');
    };

    sum.addEventListener('click', e => {
      if (!d.open){
        /* A shut details does not render its content at all, so there is no
           nought-height state for the row to grow from and it arrives at full
           height in one frame. Opening it while a class pins the row shut,
           reading a layout value to flush that, then releasing the class
           gives the transition the two ends it needs. */
        if (reduce || MOTION.paused) return;
        e.preventDefault();
        d.classList.add('opening');
        d.open = true;
        void body.offsetHeight;
        d.classList.remove('opening');
        return;
      }
      e.preventDefault();
      if (closing) return finish();     // pressed again mid close, just go
      if (reduce || MOTION.paused){ d.open = false; return; }
      closing = true;
      d.classList.add('closing');
      body.addEventListener('transitionend', function te(ev){
        if (ev.propertyName !== 'grid-template-rows' || ev.target !== body) return;
        body.removeEventListener('transitionend', te);
        /* Clicked again mid close: finish() already ran and the row may be
           opening again. A late end must not shut it. */
        if (closing) finish();
      });
      // transitionend is not guaranteed to arrive, so this is the backstop.
      guard = setTimeout(finish, 700);
    });
  });

  /* The headline price pulses through red the way the menu headline does.
     Split per character so the colour travels across it rather than the whole
     number blinking at once, and the text is rebuilt from what is already
     there so the markup stays one readable string. */
  document.querySelectorAll('.price-num').forEach(num => {
    if (reduce) return;
    const walk = [...num.childNodes];
    num.textContent = '';
    let i = 0;
    for (const node of walk){
      const isSup = node.nodeType === 1 && node.tagName === 'SUP';
      for (const ch of (node.textContent || '')){
        const sp = document.createElement('span');
        sp.className = 'pd';
        sp.textContent = ch;
        sp.style.setProperty('--d', (i++ * 110) + 'ms');
        if (isSup){
          const sup = document.createElement('sup');
          sup.appendChild(sp);
          num.appendChild(sup);
        } else {
          num.appendChild(sp);
        }
      }
    }
  });

  document.querySelectorAll('[data-year]').forEach(el => el.textContent = new Date().getFullYear());
})();
