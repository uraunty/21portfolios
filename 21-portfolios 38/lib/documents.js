/* The things this site sends a client.

     agreementDoc     their signed copy of the agreement, the moment they sign
     paymentNotedDoc  an acknowledgement that they have told me they have paid
     receiptDoc       the receipt, once I have actually seen the money
     planStartedDoc   confirmation that a maintenance plan is running

   The order of those last two is the whole point. The deposit step in the
   portal is the client pressing a button to say they have sent a payment. It
   is not the payment arriving. A receipt issued on that press is a receipt
   for money nobody has checked for, and it is mine to retract if it never
   turns up. So the press earns an acknowledgement, which says only what is
   true, and the receipt is sent by hand from the admin page once the money
   is in the account.

   The agreement text below is the same text as the one on portal.html, keyed
   the same way, so an edit made in the admin page reaches this copy too. That
   matters more here than anywhere else on the site: an agreement whose
   emailed version quietly says something different from the one that was
   signed is worse than having no emailed version at all. The defaults are the
   fallback for a store that has never been written to, and they have to stay
   in step with the page by hand. tools/agreement-check.mjs compares them. */

import {
  shell, h1, h2, p, lede, small, strong, rows, panel, textRows, esc, money, INK, RED,
} from './mail.js';

/* Key, then the text as portal.html ships it. Anything the admin page has
   overridden wins; anything it has not falls back to this. */
const CLAUSE = {
  'portal.the-money.what-you-get': 'What you get',
  'portal.what-you-get.design-build-and':
    'Design, build and launch of the work described above: the layouts, the markup, the styles, the interactions, and the copy where I am writing it. Anything outside that scope is quoted separately in writing before it starts. Nothing reaches an invoice that you have not agreed to first.',
  'portal.what-you-get.not-included-unless':
    'Not included unless the quote says so: domain registration, hosting fees, stock imagery, paid fonts, and post launch maintenance. Those are third party costs and they stay yours.',

  'portal.what-you-get.timing-and-what': 'Timing, and what happens if I am late',
  'portal.timing-and-what-happens.thirty-working-days': 'Thirty working days',
  'portal.timing-and-what-happens.ten-percent-off': 'ten percent off the final price',

  'portal.timing-and-what-happens.paying': 'Paying',
  'portal.paying.fifty-percent-on':
    'Fifty percent on acceptance of this agreement, before work starts. Fifty percent on completion, before the site goes live on your domain. Invoices are due within fourteen days. Everything is in pounds sterling.',
  'portal.paying.the-deposit-goes':
    'The deposit goes straight to me and covers the work it pays for. It is not held by anyone else and it is not refundable, which is the other side of it being what starts the work.',

  'portal.paying.revisions': 'Revisions',
  'portal.revisions.three-rounds-at': 'Three rounds at the design stage and two after build',
  'portal.revisions.further-rounds-or':
    'Further rounds, or changes that alter the agreed scope rather than refine it, are one hundred pounds an hour, quoted before the work happens rather than after.',

  'portal.revisions.who-owns-it': 'Who owns it',
  'portal.who-owns-it.on-final-payment':
    'On final payment you own the finished site: the design, the markup, the styles and the content produced for you. It is yours to host, edit and move wherever you like, and you are never locked to me afterwards. Until final payment clears, the work remains mine.',
  'portal.who-owns-it.i-keep-ownership':
    'I keep ownership of tools and components I built before or outside your project and reused in it, and you get a permanent licence to use those as part of your site. Anything you supplied stays yours throughout.',
  'portal.who-owns-it.i-may-show':
    'I may show the finished work in my portfolio, with a link to your live site. Say the word and I will not. No credentials or commercially sensitive detail ever appear.',

  'portal.who-owns-it.stopping': 'Stopping',
  'portal.stopping.you-can-stop':
    'You can stop at any point. The deposit covers work already done, anything finished beyond it is invoiced at the hourly rate, and you keep everything you have paid for. If a project goes quiet on your side for more than sixty days I will treat it as paused, invoice for work completed, and requote if you want to restart later.',
  'portal.stopping.after-launch-genuine':
    'After launch, genuine faults in what I built are fixed free for thirty calendar days. That covers things not working as agreed, not new features or content changes.',
};

export const CLAUSE_KEYS = Object.keys(CLAUSE);
export const CLAUSE_TEXT = CLAUSE;

/* The sentences that carry emphasis mid way through. The editable fragment is
   the bold part, which is the part worth being able to change; the rest of
   the sentence is fixed here and on the page alike. */
const JOINED = {
  'portal.timing-and-what-happens.thirty-working-days':
    ', roughly six weeks, from ready to launch. The clock starts at the later of the deposit clearing or the day I have everything I need from you. It pauses while I am waiting on you and never pauses for my own delays.',
  'portal.revisions.three-rounds-at':
    ', which is more than most projects use. A round means one consolidated set of feedback from you, not a stream of individual messages.',
};

function reader(content) {
  const over = content && typeof content === 'object' ? content : {};
  return (key) => {
    const v = over[key];
    return (typeof v === 'string' && v.trim()) ? v.trim() : (CLAUSE[key] || '');
  };
}

const LATE = 'If I miss it through my own fault you take ';

/* ---- the agreement ------------------------------------------------------ */

export function agreementDoc({ view, signer, when, content }) {
  const c = reader(content);
  const signerLine = [signer.name, signer.company && signer.company !== signer.name ? `for ${signer.company}` : '']
    .filter(Boolean).join(' ');
  const figures = [
    ['Client', view.client],
    ['Signed by', signerLine || view.client],
    ['Work', view.project],
    ['Total, fixed', money(view.fee), true],
    ['On acceptance, before work starts', money(view.deposit)],
    ['On completion, before launch', money(view.balance)],
    ['Start', view.start],
    ['Ready to launch by', view.launch],
    ['Signed', when],
  ];

  const clause = (heading, ...paras) => h2(c(heading)) + paras.join('');

  const body = [
    h1('Your signed agreement'),
    lede(`This is your copy of what you signed just now, ${esc(signer.name || view.client)}. Keep it. It is the same agreement as the one on the terms page of the site, with your project's figures in it, and your signature is attached to this email as a picture.`),
    rows(figures),

    clause('portal.the-money.what-you-get',
      p(esc(c('portal.what-you-get.design-build-and'))),
      p(esc(c('portal.what-you-get.not-included-unless')))),

    clause('portal.what-you-get.timing-and-what',
      p(strong(c('portal.timing-and-what-happens.thirty-working-days')) + esc(JOINED['portal.timing-and-what-happens.thirty-working-days'])),
      p(esc(LATE) + strong(c('portal.timing-and-what-happens.ten-percent-off')) + esc('. Once per project, off the closing invoice.'))),

    clause('portal.timing-and-what-happens.paying',
      p(esc(c('portal.paying.fifty-percent-on'))),
      p(esc(c('portal.paying.the-deposit-goes')))),

    clause('portal.paying.revisions',
      p(strong(c('portal.revisions.three-rounds-at')) + esc(JOINED['portal.revisions.three-rounds-at'])),
      p(esc(c('portal.revisions.further-rounds-or')))),

    clause('portal.revisions.who-owns-it',
      p(esc(c('portal.who-owns-it.on-final-payment'))),
      p(esc(c('portal.who-owns-it.i-keep-ownership'))),
      p(esc(c('portal.who-owns-it.i-may-show')))),

    clause('portal.who-owns-it.stopping',
      p(esc(c('portal.stopping.you-can-stop'))),
      p(esc(c('portal.stopping.after-launch-genuine')))),

    panel(`<strong style="color:${INK};">Next:</strong> I will send your invoice for the ${esc(money(view.deposit))} deposit. `
        + `Pay against that invoice, not against anything in a web page. `
        + `If an email ever tells you my bank details have changed, it is not from me. Call ${esc('+44 7341 106344')} first.`),

    small(`Signed by ${esc(signer.name || view.client)}${signer.company ? ' of ' + esc(signer.company) : ''} on ${esc(when)}, and by Yahya Deeni for 21 Portfolios. `
        + `An agreement between the two of us, not a document registered or witnessed anywhere else. `
        + `If anything here ever contradicts <a href="https://21portfolios.uk/terms" style="color:${RED};">the terms on the site</a>, the site wins and you should tell me.`),
  ].join('');

  const text = [
    'YOUR SIGNED AGREEMENT',
    '',
    `This is your copy of what you signed just now, ${signer.name || view.client}. Keep it.`,
    'It is the same agreement as the one on the terms page of the site, with your',
    "project's figures in it. Your signature is attached as a picture.",
    '',
    textRows(figures.map(([l, v]) => [l, v])),
    '',
    c('portal.the-money.what-you-get').toUpperCase(),
    c('portal.what-you-get.design-build-and'),
    '',
    c('portal.what-you-get.not-included-unless'),
    '',
    c('portal.what-you-get.timing-and-what').toUpperCase(),
    c('portal.timing-and-what-happens.thirty-working-days') + JOINED['portal.timing-and-what-happens.thirty-working-days'],
    '',
    LATE + c('portal.timing-and-what-happens.ten-percent-off') + '. Once per project, off the closing invoice.',
    '',
    c('portal.timing-and-what-happens.paying').toUpperCase(),
    c('portal.paying.fifty-percent-on'),
    '',
    c('portal.paying.the-deposit-goes'),
    '',
    c('portal.paying.revisions').toUpperCase(),
    c('portal.revisions.three-rounds-at') + JOINED['portal.revisions.three-rounds-at'],
    '',
    c('portal.revisions.further-rounds-or'),
    '',
    c('portal.revisions.who-owns-it').toUpperCase(),
    c('portal.who-owns-it.on-final-payment'),
    '',
    c('portal.who-owns-it.i-keep-ownership'),
    '',
    c('portal.who-owns-it.i-may-show'),
    '',
    c('portal.who-owns-it.stopping').toUpperCase(),
    c('portal.stopping.you-can-stop'),
    '',
    c('portal.stopping.after-launch-genuine'),
    '',
    'NEXT',
    `I will send your invoice for the ${money(view.deposit)} deposit. Pay against that`,
    'invoice, not against anything in a web page. If an email ever tells you my bank',
    'details have changed, it is not from me. Call +44 7341 106344 first.',
    '',
    '--',
    '21 Portfolios, Scotland',
    'https://21portfolios.uk',
  ].join('\n');

  return {
    subject: `Your signed agreement for ${view.project}`,
    text,
    html: shell({
      title: 'Your signed agreement',
      preview: `Your copy of the agreement for ${view.project}, with your signature attached.`,
      body,
      footNote: 'You are getting this because you signed the agreement in your client portal.',
    }),
  };
}

/* ---- payment noted ------------------------------------------------------ */

/* Deliberately not a receipt, and deliberately says so. The client has told
   me they have paid; I have not seen it yet. Claiming otherwise in writing
   would be a small lie that gets expensive the one time the money does not
   arrive. */
export function paymentNotedDoc({ view, when }) {
  const body = [
    h1('Payment noted'),
    lede(`Thanks. You have told me the ${esc(money(view.deposit))} deposit for ${esc(view.project)} is on its way, and I have it written down.`),
    rows([
      ['Project', view.project],
      ['Deposit', money(view.deposit), true],
      ['You told me', when],
      ['Still to pay, on completion', money(view.balance)],
    ]),
    p('Bank transfers usually land the same day, sometimes the next working morning. Once it is actually in the account I will send you a proper receipt, and that is the document to keep.'),
    p('The thirty working day clock starts at the later of the deposit clearing or the day I have everything I need from you, so if your answers and files are already in, this is the thing that starts it.'),
    panel(`This is an acknowledgement, not a receipt. It says you told me, not that the money has arrived. The receipt follows when I have seen it.`),
  ].join('');

  const text = [
    'PAYMENT NOTED',
    '',
    `Thanks. You have told me the ${money(view.deposit)} deposit for ${view.project} is on`,
    'its way, and I have it written down.',
    '',
    textRows([
      ['Project', view.project],
      ['Deposit', money(view.deposit)],
      ['You told me', when],
      ['Still to pay, on completion', money(view.balance)],
    ]),
    '',
    'Bank transfers usually land the same day, sometimes the next working morning.',
    'Once it is actually in the account I will send you a proper receipt, and that',
    'is the document to keep.',
    '',
    'This is an acknowledgement, not a receipt. It says you told me, not that the',
    'money has arrived. The receipt follows when I have seen it.',
    '',
    '--',
    '21 Portfolios, Scotland',
    'https://21portfolios.uk',
  ].join('\n');

  return {
    subject: `Payment noted for ${view.project}`,
    text,
    html: shell({
      title: 'Payment noted',
      preview: `I have your note that the ${money(view.deposit)} deposit is on its way. Receipt to follow once it lands.`,
      body,
      footNote: 'You are getting this because you marked the deposit as paid in your client portal.',
    }),
  };
}

/* ---- the receipt -------------------------------------------------------- */

export function receiptDoc({ view, number, paidOn, amount, method, forWhat, outstanding }) {
  const paidText = money(amount);
  const figures = [
    ['Receipt number', number],
    ['Received', paidOn],
    ['From', view.client],
    ['For', forWhat],
    method ? ['How', method] : null,
    ['Amount received', paidText, 'red'],
    outstanding > 0 ? ['Still to pay, on completion', money(outstanding)] : ['Balance outstanding', 'Nothing'],
  ];

  const body = [
    h1('Receipt'),
    lede(`Received with thanks. ${esc(paidText)} for ${esc(view.project)}, cleared into the account.`),
    rows(figures),
    p(outstanding > 0
      ? `That leaves ${strong(money(outstanding))}, due on completion and before the site goes live on your domain. I will invoice for it then, and nothing goes out before you have seen it.`
      : `That settles the project in full. Nothing further is owed.`),
    p('No VAT is charged. 21 Portfolios is not VAT registered, so there is no VAT element to reclaim on this.'),
    panel(`Keep this for your records. If you need it in another format, or with anything added for your accountant, reply to this email and I will send it over the same day.`),
    small(`Issued by Yahya Deeni, trading as 21 Portfolios, Scotland. Receipt ${esc(number)}.`),
  ].join('');

  const text = [
    'RECEIPT',
    '',
    `Received with thanks. ${paidText} for ${view.project}, cleared into the account.`,
    '',
    textRows(figures.filter(Boolean).map(([l, v]) => [l, v])),
    '',
    outstanding > 0
      ? `That leaves ${money(outstanding)}, due on completion and before the site goes live\non your domain. I will invoice for it then, and nothing goes out before you\nhave seen it.`
      : 'That settles the project in full. Nothing further is owed.',
    '',
    'No VAT is charged. 21 Portfolios is not VAT registered, so there is no VAT',
    'element to reclaim on this.',
    '',
    'Keep this for your records. If you need it in another format, or with anything',
    'added for your accountant, reply to this email and I will send it over the',
    'same day.',
    '',
    `Issued by Yahya Deeni, trading as 21 Portfolios, Scotland. Receipt ${number}.`,
    '',
    '--',
    '21 Portfolios, Scotland',
    'https://21portfolios.uk',
  ].join('\n');

  return {
    subject: `Receipt ${number}, ${paidText} for ${view.project}`,
    text,
    html: shell({
      title: `Receipt ${number}`,
      preview: `${paidText} received for ${view.project}. Receipt ${number}.`,
      body,
      footNote: 'You are getting this because you have paid for work by 21 Portfolios.',
    }),
  };
}

/* ---- a maintenance plan has started ---------------------------------------

   Sent once per subscription, by whichever of the browser's return from
   Stripe and Stripe's own webhook gets there first. It is a confirmation, not
   a receipt: Stripe sends a receipt for each payment itself, and two
   documents both claiming to be the receipt for the same money is how an
   accountant ends up asking which one is real. */

/* Stripe counts in pence. Whole pounds read as whole pounds. */
export const pence = (n) => {
  const v = Math.max(0, Math.round(Number(n) || 0));
  return '£' + (v / 100).toLocaleString('en-GB', {
    minimumFractionDigits: v % 100 ? 2 : 0,
    maximumFractionDigits: 2,
  });
};

const longDate = (isoText) => {
  const d = new Date(isoText || '');
  return isNaN(d) ? '' : d.toLocaleDateString('en-GB', {
    day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London',
  });
};

export function planStartedDoc({ client, planName, amount, since, renews, minimum }) {
  const monthly = pence(amount);
  const figures = [
    ['Plan', planName],
    ['For', client],
    ['Each month', monthly, 'red'],
    ['Started', longDate(since) || 'Today'],
    renews ? ['Next payment', longDate(renews)] : null,
    minimum ? ['Minimum term until', longDate(minimum)] : null,
    ['Paid by', 'Card, through Stripe'],
  ].filter(Boolean);

  const body = [
    h1(`${planName} has started`),
    lede(`You are on ${esc(planName)} from today, at ${esc(monthly)} a month. Thank you.`),
    rows(figures),
    p(`Next I build your admin panel and book a short call to walk you round it. For anything the panel cannot do, reply to this email or email me whenever something comes up. If a job would go past your hour, I tell you before I start, never after.`),
    p(`Your card and your invoices are in your portal, under Maintenance. The first three months are the minimum${minimum ? `, to ${esc(longDate(minimum))}` : ''}; after that you can cancel from the same place, and the plan stops at the end of the month you have paid for.`),
    panel(`A receipt for each payment comes from Stripe. This email confirms your plan is running; it is not a receipt.`),
    small('Yahya Deeni, trading as 21 Portfolios, Scotland.'),
  ].join('');

  const text = [
    `${planName.toUpperCase()} HAS STARTED`,
    '',
    `You are on ${planName} from today, at ${monthly} a month. Thank you.`,
    '',
    textRows(figures.map(([l, v]) => [l, v])),
    '',
    'Next I build your admin panel and book a short call to walk you round it.',
    'For anything the panel cannot do, reply to this email or email me whenever',
    'something comes up. If a job would go past your hour, I tell you before I',
    'start, never after.',
    '',
    'Your card and your invoices are in your portal, under Maintenance. The first',
    `three months are the minimum${minimum ? `, to ${longDate(minimum)}` : ''}; after that you can cancel from the same`,
    'place, and the plan stops at the end of the month you have paid for.',
    '',
    'A receipt for each payment comes from Stripe. This email confirms your plan',
    'is running; it is not a receipt.',
    '',
    'Yahya Deeni, trading as 21 Portfolios, Scotland.',
    '',
    '--',
    '21 Portfolios, Scotland',
    'https://21portfolios.uk',
  ].join('\n');

  return {
    subject: `${planName} has started, ${monthly} a month`,
    text,
    html: shell({
      title: `${planName} has started`,
      preview: `You are on ${planName} at ${monthly} a month.`,
      body,
      footNote: 'You are getting this because you started a maintenance plan with 21 Portfolios.',
    }),
  };
}
