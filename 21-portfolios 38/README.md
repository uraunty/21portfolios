# 21 Portfolios

Personal portfolio for Yahya Deeni. Static HTML, no build step.

## Previewing

Run a local server rather than opening the files directly:

```sh
python3 -m http.server 8000
```

Then open http://localhost:8000. On macOS you can double click `preview.command`
instead.

Pages link to each other without `.html` (`/work`, `/abinci-case-study`),
which Vercel resolves. Off the live site (any localhost server, or a file
opened from disk) `assets/site.js` points each clicked link at its `.html`
file, so any local server works. `preview.command` also serves the clean
addresses directly, the way Vercel does.

## Layout

| Path | What it is |
| --- | --- |
| `*.html` | One file per page. Page specific CSS sits in a `<style>` block in the head. Served without `.html`. |
| `vercel.json` | Clean URLs: `work.html` is served at `/work`, and old `.html` links redirect there. `/home` goes to `/`, and the old `/abinci.html` to `/abinci-case-study`. |
| `assets/site.css` | Shared design system. Three colours: ink, paper, red. |
| `assets/site.js` | Shared behaviour. One rAF loop drives every scroll linked effect. |
| `assets/fonts/` | Archivo and Inter, variable, latin and latin-ext only. |
| `assets/lenis.min.js` | Smooth scroll, vendored. |
| `404.html` | Point your host's not-found handler at this. Its paths are root absolute. |
| `sitemap.html` | Every page in one list. |
| `portal.html` | The client portal. Not in the navigation, not in either sitemap, `noindex`. See below. |
| `admin.html` | Your side of the portal. Add clients, change stages. Not linked, `noindex`. |
| `lib/store.js` | Where the client list and the site's content are read from and written to. |
| `assets/content.js` | Applies whatever you have changed in the admin, on top of the copy in the HTML. |
| `assets/content-map.json` | Every editable field and its original wording. Rebuilt by `tools/content-map.py`. |
| `tools/content-map.py` | Run after editing any page's markup by hand. Not needed for admin edits. |

## Showing projects

Desktops see each project's desktop layout and phones its phone layout, for
Abinci and for any project added later. Phones get an iPhone size screenshot
in a phone shaped frame and never load a live frame. In the admin, a project
takes a Desktop picture and a Phone picture; the problems panel flags a
project without a phone picture. CLAUDE.md has the full rule.

## The project form

`api/send.js` runs on Vercel, signs in to the Gmail account the brief is going
to, and sends it. Only the host and the mailbox are involved, both already
yours. Nothing is registered with any other service.

A browser cannot send mail itself, so this has to run server side. That is also
where the password belongs: in Vercel's environment variables, encrypted, out
of the repository, and never sent to anyone's browser.

### Setting it up, once

1. Turn on 2 Step Verification on the Google account, if it is not already on.
   Google Account, Security.
2. Same page, App passwords. Create one for Mail. Google gives you 16
   characters. It is not the account password and can be revoked by itself
   without touching anything else.
3. In Vercel: the project, Settings, Environment Variables. Add:

   | Name | Value |
   | --- | --- |
   | `GMAIL_USER` | `yahyadeeni1@gmail.com` |
   | `GMAIL_APP_PASSWORD` | the 16 characters from step 2 |

4. Redeploy. Environment variables are read at deploy time, so an existing
   deployment will not pick them up.

Briefs then arrive from the same address they are sent to, with the visitor in
Reply-To, so replying goes to them. Deliverability is Gmail's own, so there is
no domain alignment to get wrong.

If the variables are missing the form fails cleanly: the visitor is offered the
hand off to their own mail app instead, so no brief is lost.

## The client portal

`portal.html` is the working space for one live project: the agreement with
that client's figures in it, what is still needed from them, and where the
build has got to. It is not linked from anywhere on the site and it is
`noindex`. The way in is a link and a code, emailed to the client.

The page itself ships empty. No client name, no fee, no dates and no bank
details are in the file, because it is a static file on a public host and
anything in it is readable by anyone who guesses the URL. The client's code
goes to `/api/portal`, which looks it up and returns that project and only
that project.

That matters most for the payment details. A page carrying a sort code and an
account number in its source is worth cloning: change two numbers, forward it
to the client, and the money goes elsewhere. Behind a code there is nothing
to clone.

### Where the client list lives

Postgres, through Supabase. One row per client in `projects`, plus a `site`
table holding the published copy and the draft, and `site_history` for the
last ten publishes.

It used to be Vercel Global Config, which is a config store and not a
database. Every change rewrote the whole client list through a management
API, two tabs could overwrite each other, it needed a full account Vercel
token to write at all, and nothing about it could be inspected from outside
the running site. A client finishing a step now updates their row and touches
nobody else's.

Set these in Vercel, Project, Settings, Environment Variables:

| Variable | What |
| --- | --- |
| `SUPABASE_URL` | `https://<ref>.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | the secret key, `sb_secret_...`, from Supabase under Project Settings, API keys. The older `service_role` JWT works too |

Every table has row level security on with no policies at all. The secret
key bypasses it, so the site reads and writes everything; the publishable
key, which is the one that can end up in a browser, reads nothing. Client codes, fees and signatures are not public and there is no
case where they should be reachable from a front end. That key belongs in
Vercel and nowhere else.

`lib/store.js` is the only file that knows any of this. `api/portal.js`,
`api/admin.js` and `api/content.js` import named functions from it, which is
what made moving the store a change to one file rather than to the site.

**Carrying an old list across.** On the first read against an empty database,
`GLOBAL_CONFIG` and then `PORTAL_PROJECTS` are checked, and anything found is
written in. It happens once, upserts on the code so two instances doing it at
the same time is harmless, and is quiet about failing: an old store that
cannot be reached is the same position as never having had one. Once the
admin page shows your clients, both of those variables can be deleted, along
with `GLOBAL_CONFIG_ID`, `VERCEL_API_TOKEN` and `VERCEL_TEAM_ID`.
`node tools/migrate-check.mjs` covers it.

### Setting it up, once

1. At **supabase.com**, create a project. Any region near you; `eu-west-2`
   (London) is the closest to Scotland. Keep the database password it asks
   you to set, though nothing here uses it.
2. Open **SQL Editor** and run `tools/schema.sql` from this repository. That
   creates the three tables, turns row level security on, and adds the
   trigger that stamps `updated_at`.
3. **Project Settings, API keys.** Copy the project URL, and the key named
   **secret** (`sb_secret_...`). Not the publishable one: row level security
   blocks that on purpose. The older `service_role` key, a long string
   starting `eyJ`, works too and lives under Legacy API keys.
4. In Vercel, **Settings, Environment Variables**, add, ticking Production,
   Preview and Development on each:

   | Name | Value |
   | --- | --- |
   | `SUPABASE_URL` | the URL from step 3 |
   | `SUPABASE_SERVICE_ROLE_KEY` | the service role key from step 3 |
   | `PORTAL_ADMIN_PASSWORD` | a long random password. See below |
   | `PORTAL_PAYMENT` | optional. Payment details, as plain text |

5. Redeploy once. After this you never need to again to change a client.

Miss either Supabase variable and the admin page says plainly that it cannot
save, rather than accepting an edit and dropping it. **Check saving**, at the
bottom of the Client portal tab, reads the database, writes a scratch row,
changes it, removes it again, and tells you which of those four failed.

### The admin page

`/admin`, linked from the footer and `noindex`. Seven tabs:

| Tab | What it does |
| --- | --- |
| Client portal | Add a client, change a stage, copy their code or the introduction email. |
| Main site | Every word on the site, by page and section, with search. |
| Projects | What shows on the Work page, with dates and a hidden flag. |
| SEO | Page title and description, which is what a search result shows. |
| Settings | Order of the Work page, most recent or least recent first. |
| Problems | Pictures that will not load, projects with nothing to show. |
| History | The last ten published versions, restorable in a click. |

**Save draft** puts changes away where only you can see them. **Publish** makes
them live and keeps what was there on the history. **Preview** frames the real
page and posts the draft into it, so nothing unpublished is reachable by URL
and there is no preview link to forward by accident.

Copy is stored as overrides, not as the whole site. Every page keeps its own
words in the HTML and the store holds only what you have changed, which is
why each box shows the original as its placeholder and clearing one puts the
original back. A search engine still reads real copy, and a page whose
overrides never arrive is the page as written rather than a blank one.

A form cannot produce broken JSON, which is half the reason this exists.

`PORTAL_ADMIN_PASSWORD` is the whole of the protection: no username, no
reset, no second factor. Generate it, do not think of one. Twenty characters
or more:

```sh
LC_ALL=C tr -dc 'A-Za-z0-9' < /dev/urandom | head -c 28; echo
```

Payment details deliberately are not editable there. They stay in
`PORTAL_PAYMENT`, so that password cannot be used to change where a client
sends money.

### Pictures

Photographs go to Vercel Blob rather than into the database, which is for
words and numbers. In Vercel: **Storage**, Create Database, **Blob**, Connect
Project. That sets `BLOB_READ_WRITE_TOKEN` itself, so unlike Supabase there
is nothing to copy across.

Until it is connected the image fields say so rather than taking a file and
losing it. Uploads are behind the admin password, capped at 8MB, and checked
against the file's own bytes rather than its name. An SVG carrying script is
refused, because served from this domain it would run with the site's own
origin.

### What it sends

Each step the client completes emails you through the same Gmail account as
the project form, with the signature attached as a PNG. The client's progress
is kept in their own browser as a convenience and can be cleared without
losing anything else.

Two of those steps also send the client something of their own.

**Signing** sends them their copy of the agreement within the minute: the
full terms with their project's figures in them, and their signature
attached. That copy and yours are the record between you. The clauses live in
`lib/documents.js`, keyed the same way as `portal.html`, so editing the
agreement in the admin page changes both. Run `node tools/agreement-check.mjs`
after touching either file; it fails if the two have drifted apart, which is
not a difference you would otherwise ever notice.

**Marking the deposit paid** sends them an acknowledgement, and it is careful
to be exactly that. The client pressing that button means they say they have
paid, not that the money has arrived, so what goes out says so in as many
words. Nothing calls itself a receipt on the strength of a button press.

### The two tracks

The build section of the portal shows two columns and they work differently.

**Your side** is what the client has sent. It used to live in their browser,
which meant signing on a laptop and opening the portal on a phone showed four
steps all saying Waiting to somebody who had done all four, with the next step
still locked. Each step is recorded on their project now, so the track reads
the same on every device, and their progress shows on their card in the admin
page. It still says "With Yahya" rather than "approved", because the portal has
no way of knowing what you did with it.

A browser that remembers more than the store hands the difference over the
first time it opens the portal. Anything finished before steps were being
recorded lived in one browser and nowhere else, and the store cannot invent
it; this is the only chance to rescue it. It only ever adds, so a cleared
phone can never undo what a laptop did, and only the four real step names are
accepted. The date kept is when the step was learned of rather than when it
happened, which is the only honest thing available.

Recording happens after the email has gone and is never allowed to fail the
request. The email is the record; this is a convenience on top of it, so a
store that refuses a write still leaves the client told their step was sent.

**My side** is the stage, and only you move it: the dropdown on their card,
one of waiting, design, build, review, ready or live. Save it and their portal
shows it the next time they open or reload. The endpoint sends no-store, so
there is no cache to wait out. The note and the date underneath come from the
same card.

Two things move themselves, because they are the ones most likely to be
forgotten:

- Changing the stage stamps today's date into **Last updated**, unless you
  edited that field in the same save, in which case what you typed wins.
- Sending a **deposit** receipt moves a project that is still at waiting on to
  design, and stamps the date with it. That is the moment the money is real
  and the thirty working day clock starts. A project already further along is
  never moved: past waiting, the stage is something you set deliberately.

### Half finished forms

Anything typed into the portal's forms and not yet sent is kept on the same
project record, so a form started on a laptop can be finished on a phone. It
saves about two seconds after typing stops rather than on every keystroke, and
once more as the page is hidden or closed, which is exactly when an unsaved
draft would otherwise be lost. Sending a step clears the fields that belonged
to it and leaves the rest.

A page sends only the boxes somebody has touched since it loaded, and the
server merges rather than replaces. Sending the whole form back meant an empty
box on a tab that had been open a while saved its emptiness over work done
elsewhere, which costs the same whether it is two people sharing a code or one
person with a laptop and a phone. A field that arrives empty was cleared on
purpose and is removed; a field that does not arrive was not touched and is
left alone. Two people can fill different boxes without ever colliding, and
only the same box at the same moment is last-one-wins.

Only the fields named in `DRAFT_FIELDS` are stored, and each is capped at four
thousand characters. A form that grows a field cannot quietly start keeping
something nobody decided to keep, and nothing that knows the code can push
anything else onto the record through this path: the draft action cannot touch
a stage, a fee, a step or a receipt.

The signature is deliberately not kept. A half restored signature is worse than
an empty pad, and an unsigned one has no business sitting on a server.

`node tools/track-check.mjs` covers all of this and both tracks, including the
second device and a step whose recording fails.
`node tools/draft-ui-check.mjs` covers the browser half, across three separate
profiles; it needs `npm i -D playwright` and skips itself without it.

### Receipts

A receipt goes out from the admin page, by hand, once you have actually seen
the money. Put the client's email on their card, save, then pick what the
payment was for and press send. It goes to them and to you, and the record is
written against the project before either is sent.

Numbers run in one sequence across every client, `21P-0001` upward. There is
no counter kept anywhere: the next number is one past the highest already
issued, so it cannot drift out of step with the receipts themselves and a
failed send burns no number. Receipts are stored on the project, so a client
who has been part paid says so on their card.

It refuses to send when there is no email on the card, when the page has
unsaved changes, when saving is not configured, and when the total receipted
would come to more than the agreed fee. That last one can be overridden, on
purpose and with a confirmation, because a project settled at a figure you
agreed later is a real thing.

`node tools/flow-check.mjs` runs the whole of this against a throwaway SMTP
server and an in memory store. Nothing leaves the machine.

### Maintenance plans

The last tab in the portal. One plan, Partner, at £249 a month by card through
Stripe, started by the client from there. The client gets their own admin
panel, an enquiries inbox and a dashboard, fixes, hosting, and an hour a month
of your time. It opens with the build tab, and on its own for a site already at
Ready to launch or Live, so a client whose site predates the portal can reach it
without signing a build agreement first. A plan can only be started at those two
stages: before them there is nothing to look after.

The first three months are the minimum, kept by which of Stripe's two billing
pages a client is sent to. Until the minimum is up, Manage billing opens the one
with no cancel button; after it, the one that cancels at the end of the month
paid for. The date is worked out from the day the plan started and stored with
it. When a plan ends, the panel switches off and every change made through it
has to be written into the client's site files by hand, so the site stays as it
was. That is a promise in the terms, not something this code does for you.

The checkout is coded the way the Abinci shop's is, not a Stripe payment link.
The portal asks `/api/portal` for a checkout; the server builds it from its own
price setting, names the client to Stripe by the row's id rather than by the
portal code, and hands back Stripe's page to go to. The client pays there and
comes back to the portal, which reads the result from Stripe and shows the plan.
Card details never touch this site.

Stripe's webhook at `/api/stripe` is the backup and the long term record. It
catches a client who paid and closed the tab, and it is how a renewal, a failed
payment or a cancellation reaches the project at all. Every event is signature
checked, and nothing in it is believed: the session or subscription it names is
fetched from Stripe again and the plan written from that.

The confirmation email goes exactly once per subscription, although the return
and the webhook arrive together: `billing_mailed` is moved on in one
conditional update, and only one of them can win it. Stripe sends the receipt
for each payment itself; the confirmation says it is not one.

The admin page shows each client's plan on their card, read only, with a link
into Stripe. Its Save never writes a plan, a draft or a step: it writes only the
fields it owns, so a tab opened before a plan started cannot roll it back.

**What is set up.** In Stripe, live mode: the Partner product with its £249
monthly price, a webhook to `https://21portfolios.uk/api/stripe`, and the two
billing page configurations. In Vercel, Production only:

| Variable | What | Kind |
| --- | --- | --- |
| `STRIPE_SECRET_KEY` | the secret key, from Developers, API keys. Only you can add this | Sensitive |
| `STRIPE_WEBHOOK_SECRET` | the webhook's signing secret | Sensitive |
| `STRIPE_PRICE_PARTNER` | Partner's price id | Plain |
| `STRIPE_PORTAL_MINIMUM` | billing page for the first three months, no cancel | Plain |
| `STRIPE_PORTAL_STANDARD` | billing page after that, cancel at month end | Plain |

In Stripe's Settings, Customer emails, turn on successful and failed payments,
so clients get Stripe's receipts and card reminders.

**Check saving** on the admin page reports the key and whether it is live, the
price as Stripe has it, the webhook secret, and both billing pages, including
whether the first one really has no cancel button.

`node tools/billing-check.mjs` runs the lot against stand-ins for Stripe, the
database and the mail server: starting, returning, the webhook, both at once,
cancelling, failing, ending, the minimum term, the billing pages.
`node tools/plan-ui-check.mjs` drives the tab in a real browser.

## Deploying

Connect the repository to Vercel and it deploys as is: static files at the
root, and functions at `/api/send`, `/api/portal`, `/api/admin`, `/api/content`,
`/api/upload` and `/api/stripe`. No
build step, no framework preset.

Set `GMAIL_USER` and `GMAIL_APP_PASSWORD` before expecting the form to work,
and `SUPABASE_URL` with `SUPABASE_SERVICE_ROLE_KEY` before expecting a code
to open the portal.

Vercel should serve `404.html` for unknown paths on its own. Worth checking
once by visiting a made up URL on the live site; if it shows Vercel's default
instead of ours, it needs a line of config.
