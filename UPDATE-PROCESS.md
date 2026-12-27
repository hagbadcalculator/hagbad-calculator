# Hagbad Calculator — Update Process

How new features and improvements reach the live app at hagbadcalculator.com.
Set up December 26, 2026 at Abir's direction: updates flow automatically,
but nothing goes live untested.

## The flow

1. **Build here first.** The change is made in the standalone code
   (`~/workspace/hagbad/standalone/`) — never directly on the live app.
2. **Full test suite must pass 100%.** `node test-e2e.js` — every check,
   including the self-check/watchdog and backup checks. A failing suite
   stops the update. No exceptions.
3. **Upload to GitHub.** The changed files go to the `main` branch of
   `github.com/hagbadcalculator/hagbad-calculator`, one update at a time,
   with a commit message that says what changed.
4. **Render deploys automatically.** Auto-Deploy is ON (On Commit): each
   push rebuilds the service and switches the live app to the new version.
   Customer data lives on the persistent disk and is untouched by deploys.
5. **Verify live.** After the deploy: check `GET /health` on the live app
   (ok, db ok, new version number) and run a real sign-in test. If anything
   fails, roll back (step 6) and report to Abir.
6. **Rollback.** Render keeps the previous deploy — one click in the
   Render dashboard returns the app to it. The app also keeps automatic
   daily database backups (newest 7) on the disk, so data can be restored
   even if an update misbehaves.

## Rules that keep updates safe

- Database changes are only ever additive and idempotent
  (`CREATE TABLE IF NOT EXISTS`, new columns with defaults) — an update
  must never break or delete existing customer data.
- The version in `/health` is bumped with every update so the live
  version can be confirmed at a glance.
- The in-app watchdog (self-checks, self-fixes, health log) ships with
  every version; an update that removes or breaks it does not ship.
- Silence means healthy: Abir hears about an update only when she asked
  for the feature, or when something went wrong.

## Version history

- **1.3.7** — new app icon (Dec 27, 2026): Abir installed the app
  (the v1.3.6 fix worked) and asked for the labeled pot on the
  icon. After seeing options (plain pot / labeled $1,000 / blank
  label / $0 / $0.0), she confirmed "keep this one" = the approved
  labeled pot with "$1,000 — 10 x $100 each round." All four icon
  files rebuilt from the approved artwork
  (gold-pot-label-wrapped-approved-2026-12-27.png); the maskable
  icon sits at 80% on the artwork's own green. Service-worker
  cache bumped so phones pick up the new icon.
- **1.3.6** — installable app fix (Dec 27, 2026): Abir reported
  the app "is not downloading to my phone." Abi's own check found
  the cause: the app had a manifest and icons but NO service
  worker, which Android requires before it offers a real install.
  Added public/sw.js (app-shell cache; /api/ and /health are
  network-only, pages network-first so updates show right away),
  registered it in index.html, and added tests proving /sw.js is
  served and registered. This also clears a requirement for the
  Google Play (TWA) route.
- **1.3.5** — Soomaali + Arabic audit (Dec 27, 2026): at Abir's
  direction ("double and triple check spelling and grammar… xox
  everything"), Abi personally read all 196 strings in each
  language plus the agreement list and score words, and ran
  scripted cross-checks (key parity, number parity, digit-style
  scan). Found and fixed: Arabic package notes quoted the OLD
  $10/$20 prices instead of US$6.94/US$13.87 (2 strings); two
  Soomaali grammar errors (verb agreement in qOften; masculine
  verb in swapDone) plus three Soomaali wording improvements;
  Arabic digits standardized to Western digits in 5 strings
  (matching how the app displays numbers); the new Arabic
  boardEmpty line aligned to the app's حكباد spelling. All checks
  pass on the fixed file. Abi is fluent but not a native speaker
  of either language — a native-speaker pass before wide launch
  is still recommended.
- **1.3.4** — bigger text, round two (Dec 27, 2026): Abir saw the
  v1.3.3 picture and said "Bigger still," so the scale went up
  again — body 21→24px, h1 38→44, h2 31→36, h3 26→30, small
  17→19, buttons and inputs 1.25→1.4rem, big buttons 1.45→1.6rem.
- **1.3.3** — bigger text (Dec 27, 2026): at Abir's direction during
  her phone check ("can the texts/fonts be bigger"), the app's type
  scale went up throughout — body 18→21px, headings up (h1 33→38,
  h2 27→31, h3 23→26), small text 15→17, buttons and inputs
  1.125→1.25rem with taller tap areas, big buttons 1.25→1.45rem.
  The gold pot's SVG label text is artwork and is unchanged.
- **1.3.2** — empty-board wording (Dec 27, 2026): at Abir's direction
  during her phone check, the board's empty message changed from
  "No hagbads are looking for members right now." to "Be the first
  to open a hagbad for members here." (her chosen wording), with
  matching Soomaali and Arabic lines (Abi's translations, not yet
  native-reviewed).
- **1.3.1** — pot amount straightened (Dec 27, 2026): Abir spotted
  that the amount's digits sat crooked on the curved text path
  ("the 000 are little crokit"), so the amount now runs straight and
  level on a horizontal text path across the label — digits on one
  even baseline. The label shape stays wrapped/curved and sitting
  higher, the white sub-line keeps its gentle curve, and the count-up
  and gold-fill behaviour are unchanged. This release also carries
  the unshipped v1.2.1 home-screen icon set and the v1.3.0 wrapped
  label below.
- **1.3.0** — wrapped pot label (Rule 30 redesign, Dec 27, 2026):
  the amount label on the gold pot is now an SVG band that wraps the
  pot — curved top/bottom edges rising at the sides, sitting higher on
  the pot body (top edge ≈50% of the display height), gold amount and
  white sub-line on matching curved text paths — replacing the flat
  plaque, per Abir's approved sample
  (`assets/gold-pot-label-wrapped-approved-2026-12-27.png` in the
  hagbad workspace). Count-up and gold-fill behaviour unchanged. This
  release also carries the v1.2.1 home-screen icon set below, which
  was built into the local files earlier the same day but never
  shipped on its own.
- **1.0.0** — first standalone build: accounts, hagbads, gold pot,
  honesty records, board, packages (US$6.94 / US$13.87).
- **1.0.1** — self-check watchdog + `/health` (Dec 26, 2026).
- **1.1.0** — automatic daily database backups, 7 kept (Dec 26, 2026).
- **1.2.1** — proper phone home-screen icon (Dec 27, 2026): PWA
  manifest (`public/manifest.json`, name "Hagbad Calculator",
  short_name "Hagbad", standalone display, deep green `#0b3d2e`)
  plus gold-pot icons (192, 512, maskable 512, apple-touch-icon 180)
  under `public/icons/`, and the matching head links/meta in
  `index.html`. Before this, the app only had a browser-tab favicon.
- **1.2.0** — anti-account-sharing fixes (Rule 33, Dec 27, 2026):
  one device at a time (a new sign-in signs out older sessions),
  free member accounts (spot holders use the app with no package;
  creating/listing/joining stay paid), and active hagbad limits
  (Simplified 1 at a time, Full up to 3), plus the password-sharing
  warning on the sign-in page in all three languages.

## v1.3.8 — Share button (2026-12-27)

At the owner's request: a big gold **"Share this app"** button now sits on the
sign-in screen and on the dashboard. It uses the phone's share sheet
(`navigator.share`) with the words "Save together, one round at a time — try
the Hagbad Calculator:" and the link https://hagbadcalculator.com; on browsers
without a share sheet it copies the text + link and says "Link copied — paste
it in WhatsApp to share it." Wording in EN/SO/AR (new i18n keys shareApp,
shareText, linkCopied; SO/AR are Abi's translations, not native-reviewed).
Service-worker cache bumped to hagbad-shell-v1.3.8. E2E suite: ALL CHECKS
PASSED (86 checks, incl. two new share checks and the version pins moved to
1.3.8).

## v1.3.9 — Install instructions inside the WhatsApp share text (2026-12-27)

At the owner's direction ("add instructions on how to install it on your home
screen — on the WhatsApp share"): the shareText in all three languages now
carries the install steps, so every WhatsApp share from the in-app Share
button arrives with them: Android — open in Chrome, tap the menu, tap Install
app; iPhone — open in Safari, tap Share, Add to Home Screen. (The same steps
were also added to poster v5.) SO/AR wording is Abi's translation, not
native-reviewed. Service-worker cache bumped to hagbad-shell-v1.3.9. E2E
suite: ALL CHECKS PASSED.
