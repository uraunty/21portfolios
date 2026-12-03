# 21 Portfolios

Yahya Deeni's studio site, 21portfolios.uk. Static pages, Vercel functions in
`api/`, Supabase and Stripe through plain fetch. README.md has the detail.

## Portfolio projects

Every project on the site, Abinci and any added later, is shown in the layout
that matches the visitor's device:

- Desktops see the project's desktop layout. Where the project has a live
  site, that is the running site in a frame, scrollable on case study pages,
  with a desktop screenshot underneath while it loads.
- Phones (820px wide or less) see the project's phone layout: a screenshot
  taken at iPhone size, shown in a phone shaped frame. Phones never load a
  live frame; see `STILL` in `assets/site.js`.
- Scale is the same everywhere, never shrunk to fit. Every phone frame is one
  phone screen, `aspect-ratio:390/664`, `width:min(100%,390px)`, radius 28px:
  as wide as the column allows up to true size (about 90% on an iPhone 13).
  Phone frames never scroll on their own; they are pictures you scroll past.
  On case study pages each one carries `data-expand` (and
  `data-expand-href`, the real page), which puts a Full screen button under
  it: that opens the still at 1:1 to scroll through, with Close and Open the
  real site, and the back gesture closes it. So stills of long pages or
  sections are taken full length. Every desktop box is the 1440 by 900
  screen, `aspect-ratio:16/10`, or the picture's own proportions for a
  section shot.
- On a desktop case study every frame is one column wide (half the shell),
  a little bigger than the homepage one. A live frame always renders the site
  at 1440 and scales it down (`mini-live`, `data-vw`/`data-vh`), never at the
  frame's own width, so it is the real desktop layout, and it scrolls.
  Scaled, a wheel would race through the page (2.2 times at 0.45), so
  `assets/site.js` posts `{type:'21p:frame', scale}` to the frame, and the
  project's own site needs a small listener that takes the wheel over and
  scrolls by its real distance: Abinci's is `js/portfolio-frame.js`. Give
  any new project with a live frame the same file.
  Pictures that are not the project's current site (an old version) keep
  their own proportions so they show whole, with no bars.
- So a new project needs both screenshots for every place it appears: the
  homepage Selected work row, the Work page tile, and every panel in its case
  study. Desktop at 1440 by 900, taken at 2x; phone at 390 by 664 (iPhone 13),
  taken at 3x, saved as WebP (quality 80). Use `<picture>` with a `(max-width: 820px)` source for the
  phone shot. In the admin these are the Desktop picture and Phone picture
  fields.
- Never write an `<iframe>` into a page: Chrome then drops the page
  transition into that page. A live frame is a placeholder,
  `<span class="frame-slot" data-src data-vw data-vh data-title>` (plus
  `data-quiet` where it is decoration), and `assets/site.js` makes the frame
  when it is wanted.
- A project carries over into its case study: its tile picture (on the
  homepage and the Work page) and the case study's opening section share
  `view-transition-name: vt-shot-<page>` with the class `vt-shot`, so the
  picture grows into the section and back. Give every new case study the
  same, and an address ending `-case-study`, which the head snippet uses to
  mark the trip (`case-open`/`case-close`) so the page behind does not wash.
- Screenshots hide the project's own cookie banner, floating buttons, fixed
  header and skip link, wait for fonts, and show a whole section rather than
  cutting one off. Long pages shown on a phone scroll inside the frame.

## House rules

- No em dashes, anywhere: copy, emails, subjects.
- Palette: ink #0A0807, paper #F2EBE1, red #FF2244. No purple or blue. Pure
  white only inside client brand marks.
- No numbered labels (01, 02), pill shaped headers or eyebrow headers.
- Say "Scotland", never the city.
- Secrets live only in Vercel environment variables, never in the repo or chat.
- Deploys are a zip of every tracked file, made only when Yahya asks.
