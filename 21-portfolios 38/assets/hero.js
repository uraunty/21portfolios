/* The homepage hero.

   One photograph and six things the cursor does to it: three parallax
   layers at different rates, a tilt with a specular sheen chasing the
   pointer, a spotlight that brings the colour back into a picture that is
   otherwise grey, a lit segment running round the frame at the cursor's
   angle, and a channel split that opens with how fast you are moving and
   closes again when you stop.

   The split, the grey and the spotlight are one fragment shader rather than
   three stacked CSS filters. They all want the same texture read, and a
   filter over a canvas costs a full screen composite every frame.

   On the palette: a literal RGB split fringes cyan and magenta, which this
   site does not have. The separation here is a red ghost leading and a dark
   ghost trailing, which reads the same and stays on ink, paper and red.

   On a touch screen there is no cursor to follow, so a light drifts over the
   photograph on its own and every effect but the cursor follows it instead.
   A finger does not move it: on a phone the hero animates by itself and a
   touch is only ever a scroll.

   Nothing in here runs when the motion switch is off, when reduced motion is
   asked for, or when the hero has scrolled out from under the page. */
(() => {
  'use strict';

  const hero = document.querySelector('[data-hero]');
  if (!hero) return;

  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const fine = matchMedia('(hover: hover) and (pointer: fine)').matches;
  // Everything but the cursor, driven by a drifting light and the finger.
  const touch = !fine && !reduce;
  const paused = () => !!(window.MOTION && window.MOTION.paused);

  const stage = hero.querySelector('[data-tilt]');
  const frame = hero.querySelector('.h-frame');
  const ring = hero.querySelector('.h-ring');
  const sheen = hero.querySelector('.h-sheen');
  const cv = hero.querySelector('[data-figure]');
  const sparks = hero.querySelector('[data-sparks]');
  const layers = [...hero.querySelectorAll('[data-depth]')].map(el => ({
    el, depth: parseFloat(el.dataset.depth) || 0, last: '',
  }));

  /* ---- pointer -----------------------------------------------------------
     One source of truth. Everything else reads from here and nothing else
     touches the DOM for a measurement, so a frame never reads after a write. */
  const P = {
    // -1..1 across the hero, for parallax and tilt
    nx: 0, ny: 0, tnx: 0, tny: 0,
    // 0..1 inside the stage, for the spotlight and the sheen
    sx: 0.5, sy: 0.5, tsx: 0.5, tsy: 0.5,
    // page pixels, for the cursor
    px: 0, py: 0,
    speed: 0, tspeed: 0,
    dirx: 1, diry: 0,
    over: false, inside: false,
  };
  let heroBox = null, stageBox = null;

  const measure = () => {
    heroBox = hero.getBoundingClientRect();
    stageBox = stage ? stage.getBoundingClientRect() : heroBox;
  };
  measure();

  let sizeT = 0;
  addEventListener('resize', () => {
    clearTimeout(sizeT);
    sizeT = setTimeout(() => { measure(); layoutFigure(); placeSparks(); }, 140);
  }, { passive: true });

  /* ---- 7. channel split, 3. spotlight, and the grey: one shader ---------- */
  const VERT = `
    attribute vec2 p;
    varying vec2 vUv;
    void main(){
      /* y flipped here so vUv.y = 0 is the top of the canvas, which is also
         the top of the texture once UNPACK_FLIP_Y is on. */
      vUv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
      gl_Position = vec4(p, 0.0, 1.0);
    }`;

  const FRAG = `
    precision mediump float;
    varying vec2 vUv;
    uniform sampler2D uTex;
    uniform vec2  uRes;     // canvas size, css px
    uniform vec2  uImg;     // image natural size
    uniform vec2  uPoint;   // pointer, 0..1 in canvas space
    uniform vec2  uDir;     // unit direction the pointer is travelling
    uniform float uAmt;     // 0..1 how hard the channels are separated
    uniform float uSpot;    // spotlight radius, css px
    uniform float uOpen;    // 0..1 floor under the spotlight, for touch
    uniform float uFocus;   // which band of a tall photo survives the crop
    uniform float uZoom;    // >1 pushes in on the figure
    uniform float uTime;

    const vec3 RED  = vec3(1.0, 0.133, 0.267);
    const vec3 LUMA = vec3(0.299, 0.587, 0.114);
    const float MAX_SHIFT = 0.013;   // uv units at full separation

    /* Cover fit: the photo fills the frame and overflows on the long axis,
       and uFocus picks which band of it survives on a tall one. */
    vec2 cover(vec2 uv){
      float ca = uRes.x / uRes.y, ia = uImg.x / uImg.y;
      vec2 f = ca > ia ? vec2(1.0, ia / ca) : vec2(ca / ia, 1.0);
      f /= uZoom;
      vec2 o = (1.0 - f) * vec2(0.5, uFocus);
      return o + uv * f;
    }

    void main(){
      vec2 uv = vUv;

      vec2 base = cover(uv);
      vec3 col = texture2D(uTex, base).rgb;
      float l0 = dot(col, LUMA);

      /* 7. The separation. Two extra reads along the direction of travel:
         whatever is brighter ahead comes back as a red ghost, whatever is
         darker behind comes back as a shadow. Same read as a channel split,
         without the cyan. */
      if (uAmt > 0.001){
        vec2 off = uDir * MAX_SHIFT * uAmt;
        float lead  = dot(texture2D(uTex, cover(uv + off)).rgb, LUMA);
        float trail = dot(texture2D(uTex, cover(uv - off)).rgb, LUMA);
        col += RED * max(lead - l0, 0.0) * 2.8 * uAmt;
        col -= vec3(max(l0 - trail, 0.0)) * 1.15 * uAmt;
      }

      /* 3. The spotlight. Grey and down everywhere, full colour under the
         cursor. uOpen lifts the floor so a touch device sees the picture. */
      float d = distance(vUv * uRes, uPoint * uRes);
      float lit = 1.0 - smoothstep(uSpot * 0.30, uSpot, d);
      lit = clamp(max(lit, uOpen), 0.0, 1.0);
      vec3 grey = vec3(dot(col, LUMA)) * 0.58;
      col = mix(grey, col, lit);

      /* A breath of red around the rim of the light, so it reads as something
         shining on him rather than a hole cut in a grey card. */
      float rim = smoothstep(uSpot, uSpot * 0.66, d) - smoothstep(uSpot * 0.66, uSpot * 0.26, d);
      col += RED * rim * 0.09 * (1.0 - uOpen);

      gl_FragColor = vec4(col, 1.0);
    }`;

  let gl = null, prog = null, tex = null, U = {}, img = null;
  let cw = 0, ch = 0, cdpr = 1;
  const FOCUS = parseFloat(cv && cv.dataset.focus) || 0.15;
  const ZOOM = parseFloat(cv && cv.dataset.zoom) || 1;

  function compile(type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      console.warn('hero shader:', gl.getShaderInfoLog(s));
      return null;
    }
    return s;
  }

  function initGL() {
    if (!cv) return false;
    try {
      gl = cv.getContext('webgl', { alpha: false, antialias: false, depth: false,
                                    powerPreference: 'low-power', preserveDrawingBuffer: false });
    } catch (e) { gl = null; }
    if (!gl) return false;

    const vs = compile(gl.VERTEX_SHADER, VERT), fs = compile(gl.FRAGMENT_SHADER, FRAG);
    if (!vs || !fs) return false;
    prog = gl.createProgram();
    gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.warn('hero program:', gl.getProgramInfoLog(prog));
      return false;
    }
    gl.useProgram(prog);

    // One triangle that covers the clip cube. Two fewer vertices than a quad
    // and no shared edge for the rasteriser to seam on.
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    for (const n of ['uTex','uRes','uImg','uPoint','uDir','uAmt','uSpot','uOpen','uFocus','uZoom','uTime']) {
      U[n] = gl.getUniformLocation(prog, n);
    }
    return true;
  }

  /* Reading an image into a texture is a cross origin read, and over file://
     every local image counts as cross origin, so this throws a SecurityError
     and nothing draws. It was throwing inside an onload handler where nobody
     was listening, which is why the hero was simply empty rather than
     visibly broken. Returns false and the CSS photograph stays up. */
  function upload() {
    try {
      uploadUnsafe();
      return true;
    } catch (e) {
      console.warn('hero: texture upload refused, falling back to the plain photo —', e.name);
      return false;
    }
  }

  function uploadUnsafe() {
    tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    /* The vertex shader already puts vUv.y = 0 at the top of the canvas, and
       an unflipped upload puts t = 0 at the top of the image. Doing both
       lands the photo the right way up; doing either one alone turns it
       over, which is exactly what the first render did. */
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    // The photo is not a power of two, so no mipmaps and no repeat.
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, img);
    gl.uniform1i(U.uTex, 0);
    gl.uniform2f(U.uImg, img.naturalWidth, img.naturalHeight);
    gl.uniform1f(U.uFocus, FOCUS);
    gl.uniform1f(U.uZoom, ZOOM);
  }

  function layoutFigure() {
    if (!gl || !frame) return;
    const r = frame.getBoundingClientRect();
    const w = Math.round(r.width), h = Math.round(r.height);
    if (!w || !h) return;
    /* A photo blown up to fill a frame this size is already past its own
       resolution, and the shader reads the texture three times a pixel. Two
       device pixels per css pixel buys nothing here and costs four times the
       fragment work. */
    const dpr = Math.min(devicePixelRatio || 1, 1.5);
    if (w === cw && h === ch && dpr === cdpr) return;
    cw = w; ch = h; cdpr = dpr;
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
    gl.viewport(0, 0, cv.width, cv.height);
    gl.uniform2f(U.uRes, w, h);
  }

  /* ---- 4. custom cursor -------------------------------------------------- */
  const cur = document.querySelector('[data-cursor]');
  const curDot = cur && cur.querySelector('.cur-dot');
  // A spring, not a lerp: it overshoots a little and settles, which is the
  // difference between something alive and something being dragged.
  const C = { x: 0, y: 0, vx: 0, vy: 0, seen: false, was: null };
  const K = 0.34, DAMP = 0.62;

  /* ---- stars ------------------------------------------------------------
     Reworked from the set that sat over his head. They live around the frame
     now, and instead of the whole group switching on when you get close to
     him, each one lights as the cursor passes it and fades again behind. The
     cursor draws them rather than tripping them. */
  const SHAPES = {
    shine: 'M0,-15 C1.6,-5.4 3.4,-3.2 13.6,-1.3 C3.8,0.4 1.5,2.8 -0.3,12.9 '
         + 'C-2,3.4 -3.7,1 -12.9,-0.5 C-3.3,-2.3 -1.2,-4.8 0,-15 Z',
    star:  'M0.4,-12.6 L3.1,-3.6 L11.8,-4 L4.3,1.7 L7.4,10.1 L-0.3,5.1 '
         + 'L-7.5,9.3 L-4.8,1.3 L-11.2,-3.9 L-3,-4.2 Z',
    cross: 'M0.2,-8.4 C0.9,-2.9 0.6,3.1 -0.1,8.6 M-7.6,0.5 C-2.8,0.1 2.9,-0.2 7.4,-0.8',
    // New: the little asterisk you scribble when one mark is not enough.
    burst: 'M0,-9.4 C0.6,-3.1 0.4,3.2 -0.3,9.1 M-8.2,-4.4 C-2.9,-1.6 2.8,1.5 7.9,4.2 '
         + 'M-8.0,4.6 C-2.7,1.7 2.9,-1.4 8.1,-4.2',
  };
  /* x and y are fractions of the frame, so they hold their place around it at
     any size. Negative and past one on purpose: they sit outside the edge. */
  const AT = [
    { x: -0.16, y: 0.08, s: 1.9, r: -10, k: 'shine', f: 1 },
    { x:  0.42, y: -0.10, s: 1.2, r: 16, k: 'star' },
    { x:  1.14, y: 0.17, s: 1.5, r: -22, k: 'burst' },
    { x:  1.20, y: 0.58, s: 1.7, r: 8, k: 'shine', f: 1, red: 1 },
    { x: -0.20, y: 0.46, s: 1.1, r: 24, k: 'cross' },
    { x:  0.08, y: 1.08, s: 1.4, r: -14, k: 'star' },
    { x:  0.80, y: 1.11, s: 1.6, r: 30, k: 'star', f: 1, red: 1 },
    { x: -0.12, y: 0.80, s: 1.0, r: -6, k: 'burst' },
    { x:  1.08, y: -0.06, s: 0.9, r: 12, k: 'cross' },
    { x:  0.52, y: 1.16, s: 1.15, r: -20, k: 'shine', f: 1 },
  ];
  /* px from a star that counts as lighting it. On a phone the stage is about
     half the size, and at the full radius every star was lit at once. */
  let LIT = 210;
  let starEls = [];

  function buildSparks() {
    if (!sparks || sparks.childElementCount) return;
    const NS = 'http://www.w3.org/2000/svg';
    starEls = AT.map(a => {
      const g = document.createElementNS(NS, 'g');
      g.setAttribute('class', 'spark');
      const path = document.createElementNS(NS, 'path');
      path.setAttribute('d', SHAPES[a.k]);
      const cls = (a.f ? 'fill ' : '') + (a.red ? 'red' : '');
      if (cls.trim()) path.setAttribute('class', cls.trim());
      g.appendChild(path);
      sparks.appendChild(g);
      return { g, a, lit: 0 };
    });
  }

  function placeSparks() {
    if (!sparks || !frame) return;
    const r = frame.getBoundingClientRect();
    const w = Math.round(r.width), h = Math.round(r.height);
    if (!w || !h) return;
    sparks.setAttribute('viewBox', `0 0 ${w} ${h}`);
    // The CSS spotlight takes its radius from the frame, same as the shader's.
    frame.style.setProperty('--spot', Math.round(Math.min(w, h) * 0.46) + 'px');
    const k = Math.min(1.35, Math.max(0.75, w / 420));
    LIT = 210 * Math.min(1, w / 330);
    for (const s of starEls) {
      s.px = s.a.x * w; s.py = s.a.y * h;
      s.g.setAttribute('transform',
        `translate(${s.px.toFixed(1)} ${s.py.toFixed(1)}) rotate(${s.a.r}) scale(${(s.a.s * k).toFixed(3)})`);
    }
  }

  /* ---- state driven by the pointer -------------------------------------- */
  let amt = 0, tamt = 0;        // channel separation
  let open = reduce ? 1 : 0;   // spotlight floor
  let lastMove = 0;
  let raf = 0, t0 = performance.now();
  // Last value written for each of the styles above, so none is written twice.
  const W = {};

  /* ---- touch: a light that drifts on its own -----------------------------
     Two slow sines at rates that do not divide into each other, so the light
     wanders over the figure without visibly going round in a loop. About
     fifteen seconds to cross him, which is calm enough to sit behind the
     name rather than compete with it. */
  const root = document.documentElement;
  let driftFrom = 0;
  const smooth = v => { v = Math.max(0, Math.min(1, v)); return v * v * (3 - 2 * v); };
  const clamp1 = v => Math.max(-1, Math.min(1, v));
  const introOn = () => root.classList.contains('intro') && !root.classList.contains('intro-done');

  function aimTouch(now) {
    if (!heroBox || !stageBox) measure();
    const t = now / 1000;
    const cx = stageBox.left + stageBox.width * 0.5;
    const cy = stageBox.top + stageBox.height * 0.42;

    /* Held in the middle while the intro runs, then widening into its path
       over a couple of seconds, so it never starts with a jump. */
    if (!driftFrom || introOn()) driftFrom = now;
    const grow = smooth((now - driftFrom) / 2400);
    let x = cx + stageBox.width  * 0.30 * Math.sin(t * 0.37) * grow;
    let y = cy + stageBox.height * 0.26 * Math.sin(t * 0.23 + 0.9) * grow;


    P.px = x; P.py = y;
    P.inside = !introOn() && !document.body.classList.contains('locked') && scrollY < innerHeight * 0.92;
    P.tnx = clamp1(((x - heroBox.left) / heroBox.width) * 2 - 1);
    P.tny = clamp1(((y - heroBox.top) / heroBox.height) * 2 - 1);
    P.tsx = (x - stageBox.left) / stageBox.width;
    P.tsy = (y - stageBox.top) / stageBox.height;
  }

  function onMove(e) {
    if (!heroBox) measure();
    P.px = e.clientX; P.py = e.clientY;

    /* .hero is position:fixed, so its rect is the viewport and stays there
       however far you scroll. Testing the pointer against it alone said "in
       the hero" on every section of the page, which is why the custom cursor
       followed you down the whole site. Past a viewport, main's opaque
       background is what you are actually pointing at. */
    P.inside = scrollY < innerHeight * 0.92 && !document.body.classList.contains('locked')
      && e.clientY >= heroBox.top && e.clientY <= heroBox.bottom;

    const nx = ((e.clientX - heroBox.left) / heroBox.width) * 2 - 1;
    const ny = ((e.clientY - heroBox.top) / heroBox.height) * 2 - 1;
    P.tnx = Math.max(-1, Math.min(1, nx));
    P.tny = Math.max(-1, Math.min(1, ny));

    if (stageBox) {
      P.tsx = (e.clientX - stageBox.left) / stageBox.width;
      P.tsy = (e.clientY - stageBox.top) / stageBox.height;
    }

    const now = performance.now();
    const dt = Math.max(1, now - lastMove);
    lastMove = now;
    const dx = e.movementX || 0, dy = e.movementY || 0;
    const sp = Math.hypot(dx, dy) / dt;          // px per ms
    const len = Math.hypot(dx, dy);
    if (len > 0.5) { P.dirx = dx / len; P.diry = dy / len; }
    // A brisk drag is about 2px/ms. Anything past that is already full split.
    P.tspeed = Math.min(sp / 2.2, 1);

    const overStage = stageBox
      && e.clientX >= stageBox.left && e.clientX <= stageBox.right
      && e.clientY >= stageBox.top && e.clientY <= stageBox.bottom;
    if (overStage !== P.over) {
      P.over = overStage;
      hero.classList.toggle('over-fig', overStage);
      if (cur) cur.classList.toggle('fig', overStage);
    }
    if (!raf) raf = requestAnimationFrame(tick);
  }

  function resetFrameClock(){ prevFrame = 0; }

  function onLeave() {
    P.inside = false; P.over = false; P.tspeed = 0;
    P.tnx = 0; P.tny = 0; P.tsx = 0.5; P.tsy = 0.5;
    hero.classList.remove('over-fig');
    hideCursor();
    if (!raf) raf = requestAnimationFrame(tick);
  }

  const lerp = (a, b, t) => a + (b - a) * t;

  let prevFrame = 0;

  function tick(now) {
    raf = 0;
    if (paused()) { settle(); return; }

    if (touch) {
      /* Covered by the page: nothing here can be seen, so nothing runs until
         a scroll brings it back. */
      if (scrollY >= innerHeight) { prevFrame = 0; return; }
      /* The drift is slow enough that thirty frames a second and sixty look
         the same, and a phone is where the other thirty cost battery. */
      if (prevFrame && now - prevFrame < 30) { raf = requestAnimationFrame(tick); return; }
      aimTouch(now);
    }

    const t = (now - t0) / 1000;

    /* A per frame smoothing factor is only the factor you tuned at the frame
       rate you tuned it at: at 30 everything took twice as long to arrive and
       the whole hero felt like it was lagging the pointer. Scaled by the real
       interval these behave the same however fast the frames come, which
       matters most on the slow machine where sluggishness is least welcome.
       Capped so a backgrounded tab does not return and snap everything. */
    const dt = prevFrame ? Math.min(now - prevFrame, 50) : 16.7;
    prevFrame = now;
    const k = f => 1 - Math.pow(1 - f, dt / 16.67);

    /* ---- ease everything toward its target ---- */
    /* Tuned by how far behind the pointer the tilt sits: at 0.14 it took a
       third of a second to arrive, which is smooth in a still frame and reads
       as lag when you are moving. These land it in about half that and it is
       still nowhere near a hard follow. */
    const kSlow = k(0.26), kFast = k(0.34);
    P.nx = lerp(P.nx, P.tnx, kSlow); P.ny = lerp(P.ny, P.tny, kSlow);
    P.sx = lerp(P.sx, P.tsx, kFast); P.sy = lerp(P.sy, P.tsy, kFast);
    // Separation opens fast and closes slow, so it snaps on a flick and
    // drifts shut, rather than strobing with every twitch.
    P.speed = P.tspeed > P.speed ? lerp(P.speed, P.tspeed, k(0.45)) : lerp(P.speed, P.tspeed, k(0.07));
    P.tspeed *= 0.86;           // decays on its own if no move arrives
    tamt = P.speed;
    amt = lerp(amt, tamt, k(0.3));


    const wantOpen = reduce ? 1 : 0;
    open = lerp(open, wantOpen, k(0.08));

    /* Every one of these writes invalidates style for its element, and a
       gradient or a filter behind one has to be rasterised again. A pointer
       that has all but stopped still produces a stream of writes whose values
       round to what is already there, so each is quantised to the coarsest
       step nobody can see and skipped when it has not moved. */
    /* On a phone the name runs edge to edge, and thirty pixels of travel on a
       screen that narrow pushed it off one side. The travel scales with the
       width there; on a desktop this is always one. */
    const amp = touch && heroBox ? Math.min(1, heroBox.width / 900) : 1;

    /* ---- 1. parallax, three layers at three rates ---- */
    for (const L of layers) {
      const x = (-P.nx * L.depth * amp).toFixed(1), y = (-P.ny * L.depth * amp).toFixed(1);
      const v = `translate3d(${x}px,${y}px,0)`;
      if (v !== L.last){ L.last = v; L.el.style.transform = v; }
    }

    /* ---- 2. tilt, and the sheen that follows the light ---- */
    if (stage) {
      const v = `translate3d(${(-P.nx * 18 * amp).toFixed(1)}px,${(-P.ny * 18 * amp).toFixed(1)}px,0) ` +
                `rotateX(${(-P.ny * 7).toFixed(1)}deg) rotateY(${(P.nx * 9).toFixed(1)}deg)`;
      if (v !== W.stage){ W.stage = v; stage.style.transform = v; }
    }
    if (sheen) {
      // Whole percent: the gradient is 38% wide, so a tenth of one is nothing
      // but another rasterisation of it.
      const sx = Math.round(P.sx * 100), sy = Math.round(P.sy * 100);
      if (sx !== W.sx || sy !== W.sy){
        W.sx = sx; W.sy = sy;
        sheen.style.setProperty('--sx', sx + '%');
        sheen.style.setProperty('--sy', sy + '%');
      }
      const so = P.inside ? '0.85' : '0';
      if (so !== W.sheenOp){ W.sheenOp = so; sheen.style.opacity = so; }
    }
    // The same two numbers drive the CSS spotlight when there is no shader.
    if (frame && !glOK) {
      frame.style.setProperty('--sx', (P.sx * 100).toFixed(1) + '%');
      frame.style.setProperty('--sy', (P.sy * 100).toFixed(1) + '%');
    }

    /* The contour field behind everything takes the pointer in its own panel's
       pixels. It bulges where the cursor is and settles back behind it. */
    const hf = window.HERO_FIELD;
    if (hf && heroBox){
      hf.mx = P.nx * heroBox.width / 2 + heroBox.width / 2;
      hf.my = P.ny * heroBox.height / 2 + heroBox.height / 2;
      hf.push = lerp(hf.push, P.inside ? 1 : 0, k(P.inside ? 0.16 : 0.05));
    }

    /* ---- 5. the lit segment, at the cursor's angle from the frame centre ---- */
    if (ring) {
      /* This one is a conic gradient behind two masks with a drop shadow on
         top, so every change of the angle re-rasterises the lot. Two degree
         steps on a sweep that runs a hundred and eighty of them across the
         frame is invisible and is a fifth of the rasterising. */
      const ang = Math.round((Math.atan2(P.sy - 0.5, P.sx - 0.5) * 180 / Math.PI + 90) / 2) * 2;
      if (ang !== W.ang){ W.ang = ang; ring.style.setProperty('--ang', ang + 'deg'); }
      const lit = P.inside ? '1' : '0.35';
      if (lit !== W.lit){ W.lit = lit; ring.style.setProperty('--lit', lit); }
    }

    /* ---- 4. cursor, on a spring ---- */
    if (cur && fine) {
      // The spring is integrated per frame too, so it gets the same treatment.
      const sc = dt / 16.67;
      C.vx = (C.vx + (P.px - C.x) * K * sc) * Math.pow(DAMP, sc);
      C.vy = (C.vy + (P.py - C.y) * K * sc) * Math.pow(DAMP, sc);
      C.x += C.vx; C.y += C.vy;
      const cv2 = `translate3d(${C.x.toFixed(1)}px,${C.y.toFixed(1)}px,0) translate(-50%,-50%)`;
      if (curDot && cv2 !== W.cur){ W.cur = cv2; curDot.style.transform = cv2; }
      if (!C.seen && P.px) { C.seen = true; cur.classList.add('ready'); }
      // Only when it actually changes: this class is on the root element, so
      // writing it invalidates style for the whole document.
      if (P.inside !== C.was){
        C.was = P.inside;
        cur.classList.toggle('on', P.inside);
        document.documentElement.classList.toggle('cursor-on', P.inside);
      }
    }

    /* ---- stars: each lights as the cursor passes it ---- */
    if (starEls.length && stageBox) {
      const lx = P.sx * stageBox.width, ly = P.sy * stageBox.height;
      for (const s of starEls) {
        const d = Math.hypot(s.px - lx, s.py - ly);
        const want = P.inside ? Math.max(0, 1 - d / LIT) : 0;
        s.lit = lerp(s.lit, want, k(want > s.lit ? 0.3 : 0.06));
        const q = Math.round(s.lit * 40) / 40;
        if (q !== s.q){ s.q = q; s.g.style.setProperty('--lit', q.toFixed(3)); }
      }
    }

    /* ---- the shader ---- */
    if (gl && tex) {
      gl.uniform2f(U.uPoint, P.sx, P.sy);
      gl.uniform2f(U.uDir, P.dirx, P.diry);
      gl.uniform1f(U.uAmt, amt);
      gl.uniform1f(U.uSpot, Math.min(cw, ch) * 0.46);
      gl.uniform1f(U.uOpen, open);
      gl.uniform1f(U.uTime, t);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    /* Keep going only while something is still moving. A hero nobody is
       pointing at costs nothing. */
    const busy = Math.abs(P.nx - P.tnx) > 0.002 || Math.abs(P.ny - P.tny) > 0.002
      || Math.abs(P.sx - P.tsx) > 0.002 || Math.abs(P.sy - P.tsy) > 0.002
      || amt > 0.01 || P.speed > 0.01
      || (window.HERO_FIELD && window.HERO_FIELD.push > 0.004)
      || Math.abs(open - wantOpen) > 0.01
      || (fine && (Math.abs(C.x - P.px) > 0.4 || Math.abs(C.y - P.py) > 0.4))
      || starEls.some(s => s.lit > 0.005);
    // The drift never settles, so on a touch screen it runs while it can be seen.
    if (busy || touch) raf = requestAnimationFrame(tick);
  }

  // One last frame at rest, so nothing is left mid transition when we stop.
  function hideCursor() {
    if (!cur) return;
    cur.classList.remove('on', 'fig');
    document.documentElement.classList.remove('cursor-on');
    C.was = false;
  }

  function settle() {
    hideCursor();
    if (gl && tex) {
      gl.uniform1f(U.uAmt, 0);
      gl.uniform1f(U.uOpen, 1);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
  }

  /* ---- start ------------------------------------------------------------ */
  buildSparks();

  /* gl-ok is what hides the CSS photograph, and it is only set after a draw
     has actually happened. Everything that can go wrong here — no context, a
     shader that will not compile, a texture the browser refuses, an image
     that never arrives — leaves it unset, and the picture stays up. */
  let glOK = false;
  if (cv && initGL()) {
    img = new Image();
    img.onload = () => {
      if (!upload()) { fallback(); return; }
      layoutFigure();
      placeSparks();
      // Draw once, so there is a picture before anyone moves anything.
      open = (!reduce && !paused()) ? 0 : 1;
      gl.uniform1f(U.uOpen, open);
      gl.uniform1f(U.uAmt, 0);
      gl.uniform1f(U.uSpot, Math.min(cw, ch) * 0.46);
      gl.uniform2f(U.uPoint, 0.5, 0.42);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (gl.getError() !== gl.NO_ERROR) { fallback(); return; }
      glOK = true;
      hero.classList.add('gl-ok');
      if (!raf) raf = requestAnimationFrame(tick);
    };
    img.onerror = fallback;
    img.src = cv.dataset.figure;
  } else {
    fallback();
  }

  function fallback() {
    glOK = false;
    gl = null;
    hero.classList.add('no-gl');
    placeSparks();
    if (!raf) raf = requestAnimationFrame(tick);
  }

  if (fine && !reduce) {
    addEventListener('pointermove', onMove, { passive: true });
    addEventListener('pointerleave', onLeave, { passive: true });
    // The hero never leaves the viewport, so scrolling alone has to put the
    // cursor away; a pointermove is not guaranteed to follow.
    addEventListener('scroll', () => {
      if (scrollY >= innerHeight * 0.92) { P.inside = false; P.over = false; hideCursor(); hero.classList.remove('over-fig'); }
      else if (!raf) raf = requestAnimationFrame(tick);
    }, { passive: true });
    document.addEventListener('mouseleave', onLeave, { passive: true });
  }

  if (touch) {
    // No touch listeners: a finger used to take the light over, and a phone hero should not be draggable.
    // tick stops itself once the page covers the hero; this starts it again.
    addEventListener('scroll', () => {
      if (scrollY < innerHeight && !raf) raf = requestAnimationFrame(tick);
    }, { passive: true });
  }

  addEventListener('motionchange', e => {
    if (e.detail && e.detail.paused) { cancelAnimationFrame(raf); raf = 0; settle(); }
    else { open = reduce ? 1 : 0; if (!raf) raf = requestAnimationFrame(tick); }
  });

  // Losing the GL context is normal on a laptop that sleeps. Put the picture
  // back rather than leaving a black rectangle.
  if (cv) {
    cv.addEventListener('webglcontextlost', e => {
      // Normal on a laptop that sleeps. Put the photograph back rather than
      // leaving a black rectangle behind.
      e.preventDefault(); cancelAnimationFrame(raf); raf = 0;
      glOK = false; hero.classList.remove('gl-ok');
    });
    cv.addEventListener('webglcontextrestored', () => {
      if (initGL() && img && img.complete && upload()) {
        cw = ch = 0; layoutFigure();
        glOK = true; hero.classList.add('gl-ok');
        if (!raf) raf = requestAnimationFrame(tick);
      } else { fallback(); }
    });
  }
})();
