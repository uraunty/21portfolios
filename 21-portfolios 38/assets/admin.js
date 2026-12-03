/* The admin page.

   Two jobs behind one password: the client portal's project list, and the
   site's own copy, pictures and settings.

   The site side edits a draft. Save draft puts it away without touching
   anything the public sees; Publish copies the draft over the live version
   and keeps what was there on a ten deep history. The preview frames the real
   page and posts the draft into it rather than putting a token in a URL, so
   an unpublished draft is never reachable by anybody who has not already got
   through the gate.

   Content is stored as overrides, not as the whole site. Clearing a field
   removes the override and the page goes back to the copy written into it,
   which is why every box shows the original as its placeholder.

   The password lives in memory for the session and is never written to
   storage. A password in localStorage outlives the tab, the person at the
   keyboard, and any sense in which it was ever private. Close the tab and
   you are out. */

(() => {
  const ENDPOINT = '/api/admin';
  const UPLOAD   = '/api/upload';
  const MAP_URL  = 'assets/content-map.json';

  const $  = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  let PW = '';
  let MAP = { pages: [] };
  let projects = [];
  let draft = { content: {}, seo: {}, settings: {}, work: [] };
  let live  = { content: {}, seo: {}, settings: {}, work: [] };
  let history = [];
  let stages = ['waiting', 'design', 'build', 'review', 'ready', 'live'];
  let settingSpec = {};
  let suggestion = '';
  let canSave = false, canUpload = false, canMail = false;
  let published = true;
  let dirty = { clients: false, site: false };
  let view = 'clients';
  let page = 'site';

  const money = (n) => '£' + Number(n || 0).toLocaleString('en-GB');
  const titleCase = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const pretty = (s) => titleCase(String(s).replace(/-/g, ' '));

  function say(el, text, good) {
    el.textContent = text;
    el.classList.toggle('good', !!good);
    el.classList.toggle('bad', !good);
    el.classList.toggle('show', !!text);
    if (text) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  async function post(payload) {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ password: PW, ...payload }),
    });
    let data = null;
    try { data = await res.json(); } catch {}
    if (!res.ok || !data || data.ok !== true) {
      throw new Error((data && data.error) || 'That did not go through.');
    }
    return data;
  }

  /* ---- state ------------------------------------------------------------ */
  /* Every receipt row on the page. They all refuse to send while anything is
     unsaved, and unsaved is a state of the whole page rather than of one
     card: typing in one client's note has to grey out every other client's
     send button, or the guard only covers the card you happen to be in. */
  let repaints = [];

  function markDirty(which, on) {
    dirty[which] = on;
    repaints.forEach((fn) => fn());
    const el = $('#state');
    if (dirty.clients || dirty.site) {
      el.textContent = 'Unsaved changes';
      el.className = 'state dirty';
    } else if (!published) {
      el.textContent = 'Saved, not published';
      el.className = 'state dirty';
    } else {
      el.textContent = 'Everything published';
      el.className = 'state ok';
    }
  }

  /* An override only exists where it differs from what the page shipped
     with. Typing the original back in is the same as never having touched
     it, which keeps the store small and the Changed count honest. */
  function setContent(key, value, def) {
    if (value === def || value === '') delete draft.content[key];
    else draft.content[key] = value;
    markDirty('site', true);
    published = false;
  }

  const changedIn = (fields) => fields.filter((f) => f.key in draft.content).length;

  /* ---- coming in -------------------------------------------------------- */
  async function open() {
    const pw = $('#pw').value;
    if (!pw) return say($('#gateMsg'), 'Put the password in first.');
    PW = pw;
    const btn = $('#inBtn');
    const label = btn.textContent;
    btn.disabled = true; btn.textContent = 'Opening';
    say($('#gateMsg'), '');
    try {
      const [data, map] = await Promise.all([
        post({ action: 'list' }),
        fetch(MAP_URL).then((r) => (r.ok ? r.json() : { pages: [] })).catch(() => ({ pages: [] })),
      ]);
      projects  = data.projects || [];
      draft     = data.draft || draft;
      live      = data.live || live;
      history   = data.history || [];
      stages    = data.stages || stages;
      settingSpec = data.settings || {};
      suggestion  = data.suggestion || '';
      canSave     = data.canSave === true;
      canUpload   = data.canUpload === true;
      canMail     = data.canMail === true;
      published   = data.published !== false;
      MAP = map && map.pages ? map : { pages: [] };
      page = (MAP.pages[0] || {}).id || 'site';

      $('#pw').value = '';
      $('#app').hidden = false;
      $('#gate').classList.add('gone');
      setTimeout(() => { $('#gate').hidden = true; }, 420);

      if (!canSave) {
        const w = $('#warn');
        w.hidden = false;
        w.textContent = '';
        const b = document.createElement('strong');
        b.textContent = 'Read only. ';
        w.append(b, document.createTextNode(
          'Saving needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY set in Vercel. ' +
          'Until they are, edits here go nowhere.'));
        ['saveBtn', 'publishBtn', 'draftBtn'].forEach((id) => { $('#' + id).disabled = true; });
      }

      drawAll();
      showActionsFor(view);
      markDirty('site', false);
    } catch (e) {
      PW = '';
      say($('#gateMsg'), e.message || 'That did not work.');
      btn.disabled = false; btn.textContent = label;
    }
  }
  $('#inBtn').addEventListener('click', open);
  $('#pw').addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });

  /* ---- tabs ------------------------------------------------------------- */
  $('#tabs').addEventListener('click', (e) => {
    const t = e.target.closest('.tab');
    if (!t) return;
    view = t.dataset.view;
    $$('.tab').forEach((x) => x.classList.toggle('on', x === t));
    $$('.view').forEach((v) => v.classList.toggle('on', v.dataset.view === view));
    showActionsFor(view);
    scrollTo({ top: 0, behavior: 'smooth' });
  });

  /* Only the buttons that do something on the tab you are looking at. Save
     belongs to the client list; preview, draft and publish belong to the
     site. Showing both at once invites saving the wrong half. */
  function showActionsFor(v) {
    $('#clientActions').hidden = v !== 'clients';
    $('#siteActions').hidden   = v === 'clients';
  }

  function drawAll() {
    drawClients();
    drawPageBar();
    drawFields();
    drawWork();
    drawSeo();
    drawSettings();
    drawProblems();
    drawHistory();
  }

  /* ---- clients ---------------------------------------------------------- */
  function clientCard(p, i) {
    const el = document.createElement('div');
    el.className = 'card';

    const top = document.createElement('div');
    top.className = 'card-top';
    const who = document.createElement('div');
    const name = document.createElement('div');
    name.className = 'card-name';
    name.textContent = p.client || 'Client';
    const sub = document.createElement('div');
    sub.className = 'card-sub';
    const resub = () => {
      sub.textContent = `${p.project || 'Website'} · ${money(p.fee)} · ${money(Math.round(p.fee / 2))} up front`;
    };
    resub();
    who.append(name, sub);

    const drop = document.createElement('button');
    drop.type = 'button'; drop.className = 'drop'; drop.textContent = 'Remove';
    drop.addEventListener('click', () => {
      if (!confirm(`Remove ${p.client}? Their code stops working as soon as you save.`)) return;
      projects.splice(i, 1); markDirty('clients', true); drawClients();
    });
    top.append(who, drop);

    const grab = async (btn, text, node) => {
      try {
        await navigator.clipboard.writeText(text);
        const was = btn.textContent;
        btn.textContent = 'Copied';
        setTimeout(() => { btn.textContent = was; }, 1600);
      } catch {
        if (node) {
          const r = document.createRange(); r.selectNodeContents(node);
          getSelection().removeAllRanges(); getSelection().addRange(r);
        }
        btn.textContent = 'Copy it yourself';
      }
    };

    const line = document.createElement('div');
    line.className = 'code-line';
    const lab = document.createElement('span'); lab.textContent = 'Their code';
    const code = document.createElement('code'); code.textContent = p.code;
    const copy = document.createElement('button'); copy.type = 'button'; copy.textContent = 'Copy code';
    copy.addEventListener('click', () => grab(copy, p.code, code));
    const mail = document.createElement('button'); mail.type = 'button'; mail.textContent = 'Copy the email';
    mail.addEventListener('click', () => grab(mail, [
      'Hi,', '',
      `Here is the portal for ${p.project || 'your project'}. It has the agreement,`,
      'what I need from you, and where the build is up to.', '',
      '  https://21portfolios.uk/portal',
      `  Code: ${p.code}`, '',
      `Total is ${money(p.fee)}, with ${money(Math.round(p.fee / 2))} due before work starts.`, '',
      'Any questions, just call.', '', 'Yahya',
    ].join('\n')));
    line.append(lab, code, copy, mail);

    const mk = (label, value, opts, onInput, multiline, hint) => {
      const wrap = document.createElement('div');
      wrap.className = 'field';
      const id = 'f' + Math.random().toString(36).slice(2, 9);
      const l = document.createElement('label'); l.textContent = label; l.htmlFor = id;
      let input;
      if (opts) {
        input = document.createElement('select');
        opts.forEach((o) => {
          const op = document.createElement('option');
          op.value = o; op.textContent = titleCase(o);
          if (o === value) op.selected = true;
          input.appendChild(op);
        });
      } else if (multiline) {
        input = document.createElement('textarea'); input.value = value || '';
        input.placeholder = 'Layouts signed off, building the pre order flow this week.';
      } else {
        input = document.createElement('input'); input.type = 'text'; input.value = value || '';
        if (hint) input.placeholder = hint;
      }
      input.id = id;
      /* The flag first, then the handler: the receipt row reads it to decide
         whether it is safe to send, and a handler that repaints must not see
         the state from before the keystroke that called it. */
      const fire = () => { markDirty('clients', true); onInput(input.value); };
      input.addEventListener('input', fire);
      input.addEventListener('change', fire);
      wrap.append(l, input);
      return wrap;
    };

    const g1 = document.createElement('div'); g1.className = 'grid3';
    g1.append(
      mk('Client', p.client, null, (v) => { p.client = v; name.textContent = v || 'Client'; }),
      mk('What the work is', p.project, null, (v) => { p.project = v; resub(); }),
      mk('Fee in pounds', p.fee, null, (v) => {
        p.fee = Math.max(0, Math.round(Number(String(v).replace(/[^0-9]/g, '')) || 0));
        resub(); redraw();
      }),
    );
    const g0 = document.createElement('div'); g0.className = 'grid3';
    g0.append(mk('Their email', p.email, null, (v) => { p.email = v.trim(); redraw(); },
      false, 'Where their receipt goes'));
    const g2 = document.createElement('div'); g2.className = 'grid3';
    g2.append(
      mk('Start', p.start, null, (v) => { p.start = v; }),
      mk('Ready to launch by', p.launch, null, (v) => { p.launch = v; }),
      mk('Stage', p.stage, stages, (v) => { p.stage = v; }),
    );
    const g3 = document.createElement('div'); g3.className = 'grid3 wide';
    g3.append(
      mk('Note to the client', p.note, null, (v) => { p.note = v; }, true),
      mk('Last updated', p.updated, null, (v) => { p.updated = v; }),
    );

    /* What the client has actually sent, which until now left no trace here
       at all: the only sign a step had happened was an email. */
    const track = document.createElement('div');
    track.className = 'code-line track-line';
    const tlab = document.createElement('span'); tlab.textContent = 'They have sent';
    track.appendChild(tlab);
    const STEP_NAMES = [
      ['agreement', 'Agreement'], ['assets', 'Material'],
      ['deposit', 'Deposit'], ['feedback', 'Feedback'],
    ];
    const sent = p.steps || {};
    STEP_NAMES.forEach(([k, label]) => {
      const el = document.createElement('code');
      el.className = sent[k] ? 'step-yes' : 'step-no';
      el.textContent = label;
      if (sent[k]) {
        const d = new Date(sent[k]);
        if (!isNaN(d)) el.title = d.toLocaleString('en-GB', { timeZone: 'Europe/London' });
      }
      track.appendChild(el);
    });
    if (!STEP_NAMES.some(([k]) => sent[k])) {
      const none = document.createElement('span');
      none.className = 'step-none';
      none.textContent = 'Nothing yet';
      track.appendChild(none);
    }

    const receipts = receiptBlock(p, () => redraw());
    function redraw(){ receipts.paint(); }

    el.append(top, line, track, planLine(p), g0, g1, g2, g3, receipts.el);
    return el;
  }

  /* Their maintenance plan, as Stripe last reported it. Read only: a plan is
     changed by the client from their portal, or by you in Stripe, and this
     page's Save never writes it. The link opens the subscription in Stripe. */
  function planLine(p) {
    const m = p.maintenance || {};
    const row = document.createElement('div');
    row.className = 'code-line track-line';
    const lab = document.createElement('span'); lab.textContent = 'Plan';
    row.appendChild(lab);

    if (!m.subscription) {
      const none = document.createElement('span');
      none.className = 'step-none';
      none.textContent = 'None';
      row.appendChild(none);
      return row;
    }

    const day = (iso) => {
      const d = new Date(iso || '');
      return isNaN(d) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    };
    const NAME = { partner: 'Partner' };
    const STATUS = {
      active: 'running', trialing: 'running', past_due: 'PAYMENT FAILED, Stripe is retrying',
      unpaid: 'UNPAID', canceled: 'ended', incomplete: 'waiting on the first payment',
      incomplete_expired: 'never started', paused: 'paused',
    };
    const plan = document.createElement('code');
    const bad = ['past_due', 'unpaid'].includes(m.status);
    plan.className = m.status === 'canceled' || m.status === 'incomplete_expired' ? 'step-no' : 'step-yes';
    plan.textContent = `${NAME[m.plan] || 'Plan'}, ${money(Math.round((m.amount || 0) / 100))} a month`;
    const state = document.createElement('span');
    state.className = 'step-none' + (bad ? ' warn' : '');
    state.textContent = [
      STATUS[m.status] || m.status,
      m.ends && m.status !== 'canceled' ? `ends ${day(m.ends)}` : '',
      m.status === 'canceled' && m.ends ? day(m.ends) : '',
      m.renews && !m.ends ? `next payment ${day(m.renews)}` : '',
      m.minimum && new Date(m.minimum) > new Date() && m.status !== 'canceled' ? `minimum term to ${day(m.minimum)}` : '',
      m.live ? '' : 'TEST MODE',
    ].filter(Boolean).join(', ');

    const link = document.createElement('a');
    link.href = `https://dashboard.stripe.com/${m.live ? '' : 'test/'}subscriptions/${encodeURIComponent(m.subscription)}`;
    link.target = '_blank'; link.rel = 'noopener';
    link.textContent = 'Open in Stripe';
    link.className = 'plan-link';

    row.append(plan, state, link);
    return row;
  }

  /* Issuing a receipt. Deliberately its own row rather than another field:
     everything above it is a note to myself that saving writes down, and this
     is the one control on the page that sends a stranger a document. It goes
     through the server on its own, not through Save, so a half typed note
     somewhere else on the page cannot ride along with it. */
  function receiptBlock(p, onChange) {
    const el = document.createElement('div');
    el.className = 'receipts';

    const head = document.createElement('div');
    head.className = 'code-line';
    const lab = document.createElement('span'); lab.textContent = 'Receipts';
    const state = document.createElement('code');
    head.append(lab, state);

    const row = document.createElement('div');
    row.className = 'row receipt-row';

    const what = document.createElement('select');
    [['deposit', 'The deposit'], ['balance', 'The balance'], ['full', 'The full amount']]
      .forEach(([v, t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; what.appendChild(o); });

    const how = document.createElement('input');
    how.type = 'text'; how.placeholder = 'How they paid, optional';

    const go = document.createElement('button');
    go.type = 'button'; go.className = 'btn';

    const note = document.createElement('p');
    note.className = 'r-note';

    const wrap = (labelText, node) => {
      const f = document.createElement('div'); f.className = 'field';
      const l = document.createElement('label'); l.textContent = labelText;
      f.append(l, node); return f;
    };
    row.append(wrap('What for', what), wrap('How they paid', how), go);

    const fee = () => Number(p.fee) || 0;
    const sumOf = () => (p.receipts || []).reduce((n, r) => n + (Number(r.amount) || 0), 0);
    const amountFor = (k) => {
      const f = fee(), d = Math.round(f / 2);
      return k === 'deposit' ? d : k === 'balance' ? f - d : f;
    };

    function paint() {
      const list = p.receipts || [];
      state.textContent = list.length
        ? list.map((r) => r.no).join(', ')
        : 'None yet';
      const settled = fee() > 0 && sumOf() >= fee();

      go.textContent = `Send receipt for ${money(amountFor(what.value))}`;
      /* Every reason it cannot be pressed, said in the order they have to be
         fixed, so pressing a dead button is never the way you find out. */
      const blocked =
        !canMail  ? 'Set GMAIL_USER and GMAIL_APP_PASSWORD in Vercel to send anything.' :
        !canSave  ? 'A receipt has to be recorded as well as sent, and the database is not set up yet.' :
        !p.email  ? 'Put their email in above, then save, before sending a receipt.' :
        dirty.clients ? 'Save your changes first. A receipt is sent from what is stored, not from what is on screen.' :
        fee() <= 0 ? 'Set the fee first.' :
        '';
      go.disabled = Boolean(blocked);
      note.textContent = blocked || (settled
        ? `${money(sumOf())} receipted, which settles it. Sending another will ask you to confirm.`
        : list.length
          ? `${money(sumOf())} of ${money(fee())} receipted so far.`
          : 'Only press this once the money is actually in the account. It says you received it.');
      note.classList.toggle('warn', Boolean(blocked) || settled);
    }

    what.addEventListener('change', paint);

    go.addEventListener('click', async () => {
      const amount = amountFor(what.value);
      if (!confirm(
        `Send ${p.client} a receipt for ${money(amount)}?\n\n`
        + `It goes to ${p.email} and says the money has arrived. `
        + `Only press OK if you have checked the account.`
      )) return;

      const was = go.textContent;
      go.disabled = true; go.textContent = 'Sending';
      try {
        let data;
        try {
          data = await post({ action: 'receipt', code: p.code, what: what.value, method: how.value.trim() });
        } catch (err) {
          /* The server refuses an overpayment rather than deciding for me,
             and this is where I get to say yes to it on purpose. */
          if (!/already been receipted/.test(err.message)) throw err;
          if (!confirm(err.message + '\n\nSend it anyway?')) throw new Error('Nothing was sent.');
          data = await post({ action: 'receipt', code: p.code, what: what.value, method: how.value.trim(), force: true });
        }
        projects = data.projects || projects;
        const mine = (data.projects || []).find((x) => x.code === p.code);
        if (mine) p.receipts = mine.receipts;
        how.value = '';
        say($('#msg'), `Receipt ${data.receipt.no} sent to ${data.receipt.to}.`
          + (data.receipt.advanced ? ' The stage moved to Design and the client can see it.' : ''), true);
        onChange();
      } catch (err) {
        say($('#msg'), err.message, false);
      } finally {
        go.textContent = was;
        paint();
      }
    });

    el.append(head, row, note);
    paint();
    repaints.push(paint);
    return { el, paint };
  }

  function drawClients() {
    const list = $('#clientList');
    list.textContent = '';
    repaints = [];
    projects.forEach((p, i) => list.appendChild(clientCard(p, i)));
    $('#clientEmpty').hidden = projects.length > 0;
  }

  $('#addBtn').addEventListener('click', () => {
    projects.push({
      code: suggestion || '', client: '', project: '', email: '', fee: 2999,
      start: '', launch: '', stage: 'waiting', note: '', updated: '', receipts: [],
    });
    suggestion = '';
    markDirty('clients', true);
    drawClients();
    const last = $('#clientList').lastElementChild;
    if (last) {
      last.scrollIntoView({ block: 'center', behavior: 'smooth' });
      const first = last.querySelector('input');
      if (first) first.focus();
    }
  });

  /* Reading and writing use different credentials, so this page can list
     every client perfectly and still not be able to store a word of it. Until
     you press save there is nothing to tell you which, and what came back
     when saving failed used to be a shrug. This asks the question on its own,
     against a scratch key rather than against the client list. */
  $('#checkBtn').addEventListener('click', async () => {
    const btn = $('#checkBtn');
    const was = btn.textContent;
    btn.disabled = true; btn.textContent = 'Checking';
    try {
      const { report: r } = await post({ action: 'check' });
      const line = [];

      line.push('Database    ' + r.store);
      line.push('Key         ' + (r.hasKey ? 'set' : 'NOT SET'));

      const rd = r.read || {};
      line.push('Reading     ' + (rd.ok
        ? (rd.keys && rd.keys.length ? `works, ${rd.keys.length} client(s): ` + rd.keys.join(', ') : 'works, no clients yet')
        : `FAILED, ${rd.status}${rd.detail ? ' ' + rd.detail : ''}`));

      const label = { create: 'adding', update: 'changing', remove: 'removing' };
      for (const op of ['create', 'update', 'remove']) {
        const o = r.ops && r.ops[op];
        if (!o) continue;
        line.push(`Writing ${label[op].padEnd(9)} ` + (o.ok ? 'works' : `FAILED, ${o.status} ${o.detail}`));
      }

      /* The variable that used to hide a broken store behind a client list
         that looked fine. Worth saying out loud until it is gone. */
      if (r.shadowed) {
        line.push('');
        line.push('PORTAL_PROJECTS is still set in Vercel. Once your clients show above,');
        line.push('delete it: it is no longer read for anything except the one time');
        line.push('migration, and it can only confuse things from here.');
      }

      line.push('');
      line.push('Mail        ' + (r.mail ? 'set up' : 'NOT SET UP, nothing can be emailed'));
      line.push('Uploads     ' + (r.uploads ? 'set up' : 'not set up'));

      /* Plans. Each line says what is wrong in the words of the fix, so this
         is the list of what to do rather than a riddle about it. */
      const pay = r.payments || {};
      line.push('');
      line.push('Stripe key  ' + (pay.key === 'live' ? 'set, LIVE mode'
        : pay.key === 'test' ? 'set, TEST mode, no real money moves'
        : 'NOT SET, add STRIPE_SECRET_KEY'));
      if (pay.key && pay.key !== 'missing') {
        const pr = (pay.prices || {}).partner || {};
        line.push('Partner     ' + (pr.ok
          ? `works, ${money(Math.round((pr.amount || 0) / 100))} a month`
          : `NOT READY, ${pr.why || 'unknown'}`));
        line.push('Webhook     ' + (pay.webhook ? 'secret set' : 'NOT SET, add STRIPE_WEBHOOK_SECRET'));
        const bp = pay.billingPages || {};
        const pageLine = (label, key) => {
          const b = bp[key] || {};
          line.push(label + (b.ok ? 'right' : `NOT RIGHT, ${b.why || 'unknown'}`));
        };
        pageLine('Billing page, first 3 months  ', 'STRIPE_PORTAL_MINIMUM');
        pageLine('Billing page, after           ', 'STRIPE_PORTAL_STANDARD');
      }
      if (!r.ok && r.why) { line.push(''); line.push(r.why); }

      say($('#msg'), line.join('\n'), r.ok);
    } catch (e) {
      say($('#msg'), e.message || 'That check did not run.');
    }
    btn.disabled = false; btn.textContent = was;
  });

  $('#saveBtn').addEventListener('click', async () => {
    if (projects.find((p) => !p.code || !p.client.trim())) {
      return say($('#msg'), 'Every client needs a name and a code. Nothing saved.');
    }
    const btn = $('#saveBtn');
    btn.disabled = true; btn.textContent = 'Saving';
    say($('#msg'), '');
    try {
      const data = await post({ action: 'save', projects });
      projects = data.projects || projects;
      if (data.suggestion) suggestion = data.suggestion;
      markDirty('clients', false);
      drawClients();
      say($('#msg'), 'Saved. Live now, no redeploy needed.', true);
    } catch (e) {
      say($('#msg'), e.message || 'That did not save.');
    }
    btn.disabled = false; btn.textContent = 'Save';
  });

  /* ---- the site's copy --------------------------------------------------- */
  function drawPageBar() {
    const bar = $('#pagebar');
    bar.textContent = '';
    MAP.pages.forEach((pg) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pagepick' + (pg.id === page ? ' on' : '');
      b.textContent = pg.title;
      const n = pg.sections.reduce((a, s) => a + changedIn(s.fields), 0);
      if (n) { const i = document.createElement('i'); i.textContent = n; b.appendChild(i); }
      b.addEventListener('click', () => { page = pg.id; drawPageBar(); drawFields(); });
      bar.appendChild(b);
    });
  }

  function imageField(f) {
    const row = document.createElement('div');
    row.className = 'img-row';
    const img = document.createElement('img');
    img.className = 'img-prev';
    img.alt = '';
    img.src = draft.content[f.key] || f.default || '';
    img.addEventListener('error', () => { img.removeAttribute('src'); });

    const acts = document.createElement('div');
    acts.className = 'img-acts';

    const pick = document.createElement('label');
    pick.textContent = canUpload ? 'Upload a picture' : 'Uploads need Vercel Blob';
    const file = document.createElement('input');
    file.type = 'file';
    file.accept = 'image/webp,image/jpeg,image/png,image/svg+xml';
    file.disabled = !canUpload;
    pick.appendChild(file);

    const status = document.createElement('span');
    status.style.fontSize = '0.8rem';
    status.style.color = 'var(--dim)';

    file.addEventListener('change', async () => {
      const chosen = file.files && file.files[0];
      if (!chosen) return;
      if (chosen.size > 8 * 1024 * 1024) { status.textContent = 'Over 8MB.'; return; }
      status.textContent = 'Uploading';
      try {
        const res = await fetch(UPLOAD, {
          method: 'POST',
          headers: {
            'Content-Type': chosen.type,
            'x-admin-password': PW,
            'x-name': f.key.replace(/\./g, '-'),
          },
          body: chosen,
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data || !data.ok) throw new Error((data && data.error) || 'Upload refused.');
        setContent(f.key, data.url, f.default);
        img.src = data.url;
        status.textContent = 'Uploaded';
        drawPageBar(); drawProblems();
      } catch (err) {
        status.textContent = err.message || 'That did not upload.';
      }
      file.value = '';
    });

    acts.append(pick, status);
    row.append(img, acts);
    return row;
  }

  function fieldRow(f) {
    const wrap = document.createElement('div');
    wrap.className = 'f';

    const head = document.createElement('div');
    head.className = 'f-head';
    const key = document.createElement('span');
    key.className = 'f-key' + (f.key in draft.content ? ' changed' : '');
    key.textContent = f.key.split('.').slice(2).join('.') || f.key;
    head.appendChild(key);

    if (f.key in draft.content) {
      const reset = document.createElement('button');
      reset.type = 'button'; reset.className = 'f-reset'; reset.textContent = 'Put the original back';
      reset.addEventListener('click', () => {
        delete draft.content[f.key];
        markDirty('site', true); published = false;
        drawFields(); drawPageBar(); drawProblems();
      });
      head.appendChild(reset);
    }
    wrap.appendChild(head);

    if (f.kind === 'image') {
      wrap.appendChild(imageField(f));
      return wrap;
    }

    const long = (f.default || '').length > 90;
    const input = document.createElement(long ? 'textarea' : 'input');
    if (!long) input.type = 'text';
    input.value = draft.content[f.key] ?? '';
    input.placeholder = f.default || '';
    if (long) input.rows = Math.min(8, Math.ceil((f.default || '').length / 78) + 1);
    input.addEventListener('input', () => {
      setContent(f.key, input.value, f.default);
      key.classList.toggle('changed', f.key in draft.content);
    });
    input.addEventListener('change', () => { drawPageBar(); drawProblems(); drawFields(); });
    wrap.appendChild(input);
    return wrap;
  }

  function drawFields() {
    const host = $('#fields');
    host.textContent = '';
    const pg = MAP.pages.find((p) => p.id === page);
    if (!pg) { $('#fieldsEmpty').hidden = false; return; }

    const q = $('#find').value.trim().toLowerCase();
    const only = $('#showOnly').value;
    let shown = 0;

    pg.sections.forEach((sec) => {
      const fields = sec.fields.filter((f) => {
        if (only === 'changed' && !(f.key in draft.content)) return false;
        if (only === 'images' && f.kind !== 'image') return false;
        if (!q) return true;
        const cur = draft.content[f.key] || '';
        return (f.key + ' ' + f.default + ' ' + cur).toLowerCase().includes(q);
      });
      if (!fields.length) return;
      shown += fields.length;

      const d = document.createElement('details');
      d.className = 'sec';
      d.open = Boolean(q) || only !== 'all' || pg.sections.length <= 3;
      const sum = document.createElement('summary');
      const nm = document.createElement('span');
      nm.className = 'sec-name'; nm.textContent = pretty(sec.id);
      const meta = document.createElement('span');
      meta.className = 'sec-meta';
      const n = changedIn(sec.fields);
      meta.textContent = `${fields.length} field${fields.length === 1 ? '' : 's'}`;
      if (n) {
        meta.append(document.createTextNode(' · '));
        const b = document.createElement('b'); b.textContent = `${n} changed`;
        meta.appendChild(b);
      }
      sum.append(nm, meta);
      d.appendChild(sum);

      const body = document.createElement('div');
      body.className = 'sec-body';
      fields.forEach((f) => body.appendChild(fieldRow(f)));
      d.appendChild(body);
      host.appendChild(d);
    });

    $('#fieldsEmpty').hidden = shown > 0;
  }

  $('#find').addEventListener('input', drawFields);
  $('#showOnly').addEventListener('change', drawFields);

  /* ---- work projects ---------------------------------------------------- */
  function workCard(w, i) {
    const el = document.createElement('div');
    el.className = 'card';
    const top = document.createElement('div');
    top.className = 'card-top';
    const who = document.createElement('div');
    const nm = document.createElement('div');
    nm.className = 'card-name'; nm.textContent = w.title || 'Untitled';
    const sub = document.createElement('div');
    sub.className = 'card-sub';
    const resub = () => { sub.textContent = (w.date || 'No date') + (w.draft ? ' · Hidden' : ' · Showing'); };
    resub();
    who.append(nm, sub);
    const drop = document.createElement('button');
    drop.type = 'button'; drop.className = 'drop'; drop.textContent = 'Remove';
    drop.addEventListener('click', () => {
      if (!confirm(`Remove ${w.title || 'this project'} from the Work page?`)) return;
      draft.work.splice(i, 1); markDirty('site', true); published = false; drawWork();
    });
    top.append(who, drop);
    el.appendChild(top);

    const mk = (label, val, on, placeholder) => {
      const wrap = document.createElement('div'); wrap.className = 'field';
      const id = 'w' + Math.random().toString(36).slice(2, 9);
      const l = document.createElement('label'); l.textContent = label; l.htmlFor = id;
      const inp = document.createElement('input');
      inp.type = 'text'; inp.id = id; inp.value = val || '';
      if (placeholder) inp.placeholder = placeholder;
      inp.addEventListener('input', () => { on(inp.value); markDirty('site', true); published = false; resub(); });
      wrap.append(l, inp); return wrap;
    };

    const g1 = document.createElement('div'); g1.className = 'grid3';
    g1.append(
      mk('Title', w.title, (v) => { w.title = v; nm.textContent = v || 'Untitled'; }),
      mk('What you did', w.tags, (v) => { w.tags = v; }, 'Web design, Front end build, Copywriting'),
      mk('Date', w.date, (v) => { w.date = v; }, '2026-09'),
    );
    const g2 = document.createElement('div'); g2.className = 'grid3';
    g2.append(
      mk('Case study link', w.href, (v) => { w.href = v; }, '/abinci-case-study'),
      mk('Live site to embed', w.embed, (v) => { w.embed = v; }, 'https://example.co.uk'),
    );
    /* Every project shows desktops its desktop layout and phones its phone
       layout, so it takes a picture of each. */
    const g3 = document.createElement('div'); g3.className = 'grid3';
    g3.append(
      mk('Desktop picture', w.image, (v) => { w.image = v; }, 'A URL. The site at desktop width, 1440 by 900'),
      mk('Phone picture', w.phone, (v) => { w.phone = v; }, 'A URL. The site on a phone, 390 by 664'),
    );

    const hide = document.createElement('div');
    hide.className = 'field';
    const hl = document.createElement('label'); hl.textContent = 'Showing on the site';
    const hs = document.createElement('select');
    [['no', 'Yes, it is public'], ['yes', 'No, keep it hidden']].forEach(([v, t]) => {
      const o = document.createElement('option'); o.value = v; o.textContent = t;
      if ((v === 'yes') === Boolean(w.draft)) o.selected = true;
      hs.appendChild(o);
    });
    hs.addEventListener('change', () => {
      w.draft = hs.value === 'yes'; markDirty('site', true); published = false; resub();
    });
    hide.append(hl, hs);

    el.append(g1, g2, g3, hide);
    return el;
  }

  function drawWork() {
    const host = $('#workList');
    host.textContent = '';
    (draft.work || []).forEach((w, i) => host.appendChild(workCard(w, i)));
    $('#workEmpty').hidden = (draft.work || []).length > 0;
  }

  $('#addWork').addEventListener('click', () => {
    draft.work = draft.work || [];
    draft.work.push({
      slug: 'p' + Math.random().toString(36).slice(2, 8),
      title: '', tags: '', href: '', image: '', phone: '', embed: '',
      date: new Date().toISOString().slice(0, 7), draft: true,
    });
    markDirty('site', true); published = false; drawWork();
    const last = $('#workList').lastElementChild;
    if (last) { last.scrollIntoView({ block: 'center', behavior: 'smooth' }); last.querySelector('input').focus(); }
  });

  /* ---- seo -------------------------------------------------------------- */
  function drawSeo() {
    const host = $('#seoList');
    host.textContent = '';
    MAP.pages.filter((p) => p.file).forEach((pg) => {
      const card = document.createElement('div');
      card.className = 'card';
      const nm = document.createElement('div');
      nm.className = 'card-name'; nm.textContent = pg.title;
      card.appendChild(nm);
      const cur = draft.seo[pg.id] || {};
      const g = document.createElement('div'); g.className = 'grid2';
      [['title', 'Title', 60], ['description', 'Description', 160]].forEach(([k, label, hint]) => {
        const wrap = document.createElement('div'); wrap.className = 'field';
        const id = 's' + pg.id + k;
        const l = document.createElement('label');
        l.htmlFor = id; l.textContent = `${label}, about ${hint} characters`;
        const inp = document.createElement('input');
        inp.type = 'text'; inp.id = id; inp.value = cur[k] || '';
        inp.placeholder = 'As written into the page';
        inp.addEventListener('input', () => {
          const entry = draft.seo[pg.id] || { title: '', description: '' };
          entry[k] = inp.value;
          if (!entry.title && !entry.description) delete draft.seo[pg.id];
          else draft.seo[pg.id] = entry;
          markDirty('site', true); published = false;
        });
        wrap.append(l, inp); g.appendChild(wrap);
      });
      card.appendChild(g);
      host.appendChild(card);
    });
  }

  /* ---- settings --------------------------------------------------------- */
  const SETTING_LABELS = {
    workSort: {
      label: 'Order of projects on the Work page',
      options: { recent: 'Most recent first', oldest: 'Least recent first' },
    },
  };

  function drawSettings() {
    const host = $('#settingsList');
    host.textContent = '';
    const card = document.createElement('div');
    card.className = 'card';
    Object.entries(settingSpec).forEach(([name, spec]) => {
      const meta = SETTING_LABELS[name] || { label: name, options: {} };
      const wrap = document.createElement('div'); wrap.className = 'field';
      const id = 'set-' + name;
      const l = document.createElement('label'); l.htmlFor = id; l.textContent = meta.label;
      const sel = document.createElement('select'); sel.id = id;
      (spec.values || []).forEach((v) => {
        const o = document.createElement('option');
        o.value = v; o.textContent = meta.options[v] || titleCase(v);
        if ((draft.settings[name] || spec.fallback) === v) o.selected = true;
        sel.appendChild(o);
      });
      sel.addEventListener('change', () => {
        draft.settings[name] = sel.value; markDirty('site', true); published = false;
      });
      wrap.append(l, sel); card.appendChild(wrap);
    });
    host.appendChild(card);
  }

  /* ---- problems ---------------------------------------------------------
     Things that are wrong on the site right now and would otherwise sit
     there unnoticed. Pictures are checked by actually loading them, because
     a path that looks fine and 404s looks exactly like one that does not. */
  async function drawProblems() {
    const host = $('#probList');
    const found = [];

    const images = [];
    MAP.pages.forEach((pg) => pg.sections.forEach((sec) => sec.fields.forEach((f) => {
      const value = draft.content[f.key] ?? f.default;
      if (f.kind === 'image' && value) images.push({ key: f.key, page: pg.title, url: value });
      if (f.kind === 'text' && f.key in draft.content && !draft.content[f.key].trim()) {
        found.push({ what: 'Empty on purpose?', where: `${pg.title} · ${f.key}`,
                     note: 'Cleared fields fall back to the original copy.' });
      }
    })));

    const checks = await Promise.all(images.map((im) => new Promise((done) => {
      const t = new Image();
      t.onload = () => done(null);
      t.onerror = () => done(im);
      t.src = im.url;
      setTimeout(() => done(null), 6000);
    })));
    checks.filter(Boolean).forEach((im) => found.push({
      what: 'Picture will not load', where: `${im.page} · ${im.key}`, note: im.url,
    }));

    (draft.work || []).forEach((w) => {
      if (!w.title) found.push({ what: 'Project with no title', where: 'Projects', note: w.slug });
      if (!w.embed && !w.image) found.push({ what: 'Project with nothing to show', where: `Projects · ${w.title || w.slug}`, note: 'Needs a live site to embed or a picture.' });
      if (!w.phone) found.push({ what: 'Project with no phone picture', where: `Projects · ${w.title || w.slug}`, note: 'Phones will be shown the desktop layout, cropped.' });
    });

    host.textContent = '';
    $('#probCount').textContent = found.length ? String(found.length) : '';
    $('#probNote').textContent = found.length
      ? 'Worth a look. None of this stops the site working.'
      : 'Nothing wrong that I can see. Pictures were loaded to check, not just counted.';

    found.forEach((p) => {
      const row = document.createElement('div');
      row.className = 'list-row';
      const left = document.createElement('div');
      const b = document.createElement('b'); b.textContent = p.what;
      const sm = document.createElement('p'); sm.textContent = p.where + (p.note ? ' — ' + p.note : '');
      left.append(b, sm);
      row.appendChild(left);
      host.appendChild(row);
    });
  }

  /* ---- history ---------------------------------------------------------- */
  function drawHistory() {
    const host = $('#histList');
    host.textContent = '';
    history.forEach((h) => {
      const row = document.createElement('div');
      row.className = 'list-row';
      const left = document.createElement('div');
      const b = document.createElement('b');
      b.textContent = h.note || 'Published version';
      const when = document.createElement('p');
      when.textContent = new Date(h.at).toLocaleString('en-GB');
      left.append(b, when);
      const btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'drop'; btn.textContent = 'Put this back';
      btn.disabled = !canSave;
      btn.addEventListener('click', async () => {
        if (!confirm('Put this version back? What is live now is kept, so you can undo it.')) return;
        btn.disabled = true; btn.textContent = 'Restoring';
        try {
          const data = await post({ action: 'restore', at: h.at });
          draft = data.site; live = data.site; published = true;
          const fresh = await post({ action: 'list' });
          history = fresh.history || history;
          markDirty('site', false);
          drawAll();
          say($('#msg'), 'Put back and published.', true);
        } catch (e) {
          say($('#msg'), e.message || 'Could not restore that.');
          btn.disabled = false; btn.textContent = 'Put this back';
        }
      });
      row.append(left, btn);
      host.appendChild(row);
    });
    $('#histEmpty').hidden = history.length > 0;
  }

  /* ---- saving and publishing -------------------------------------------- */
  async function sendSite(action, note) {
    const btn = action === 'publish' ? $('#publishBtn') : $('#draftBtn');
    const label = btn.textContent;
    btn.disabled = true; btn.textContent = action === 'publish' ? 'Publishing' : 'Saving';
    say($('#msg'), '');
    try {
      const data = await post({ action, site: draft, note });
      draft = data.site || draft;
      if (action === 'publish') {
        live = data.site;
        published = true;
        const fresh = await post({ action: 'list' });
        history = fresh.history || history;
        drawHistory();
      }
      markDirty('site', false);
      say($('#msg'), action === 'publish'
        ? 'Published. Live within about a minute.'
        : 'Draft saved. Nothing public has changed yet.', true);
    } catch (e) {
      say($('#msg'), e.message || 'That did not save.');
    }
    btn.disabled = false; btn.textContent = label;
  }

  $('#draftBtn').addEventListener('click', () => sendSite('save-draft'));
  $('#publishBtn').addEventListener('click', () => {
    const n = Object.keys(draft.content).length;
    if (!confirm(`Publish ${n} change${n === 1 ? '' : 's'} to the live site?`)) return;
    sendSite('publish');
  });

  /* ---- preview ----------------------------------------------------------
     The real page in a frame, with the draft posted into it. Nothing
     unpublished is reachable by URL, so there is no token to leak and no
     preview link to forward by accident. */
  const prev = $('#prev'), frame = $('#prevFrame');

  function openPreview() {
    const pg = MAP.pages.find((p) => p.id === page);
    const file = (pg && pg.file) || '/';
    $('#prevName').textContent = 'Preview: ' + ((pg && pg.title) || 'Home');
    prev.classList.add('on');
    frame.src = file + '?t=' + Date.now();
  }
  frame.addEventListener('load', () => {
    frame.contentWindow.postMessage({ kind: '21p:preview', data: {
      content: draft.content, seo: draft.seo, settings: draft.settings,
      work: (draft.work || []).filter((w) => !w.draft),
    } }, location.origin);
  });
  $('#previewBtn').addEventListener('click', openPreview);
  $('#prevClose').addEventListener('click', () => { prev.classList.remove('on'); frame.src = 'about:blank'; });
  $$('.prev-sizes button').forEach((b) => b.addEventListener('click', () => {
    $$('.prev-sizes button').forEach((x) => x.classList.toggle('on', x === b));
    $('#prevStage').classList.toggle('phone', b.dataset.size === 'phone');
  }));
  addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && prev.classList.contains('on')) $('#prevClose').click();
  });

  addEventListener('beforeunload', (e) => {
    if (!dirty.clients && !dirty.site) return;
    e.preventDefault(); e.returnValue = '';
  });
})();
