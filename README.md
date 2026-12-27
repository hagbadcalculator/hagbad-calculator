# Hagbad Calculator — standalone build

A standalone, deployable version of the Hagbad Calculator App, built to run
on normal hosting under **hagbadcalculator.com** (the Muse public copy could
not confirm account actions, so the app needs a normal server).

The app holds and moves **NO money**. It only organizes and calculates —
members pay each other directly, outside the app.

## Run it

```sh
npm install   # no dependencies — this only checks package.json
npm start     # = node server.js
```

Then open `http://localhost:3000`.

- Requires **Node.js 22 or newer** (uses the built-in `node:sqlite`,
  `node:http` and `node:crypto` — there are no npm packages to install).
- The server listens on `process.env.PORT` (default `3000`).
- Data lives in a single SQLite file created at runtime:
  `data/hagbad.db` next to `server.js`. Set `HAGBAD_DB` to use another
  path. Back up that one file and you have backed up the whole app.
- Works on a small Linux VPS (`node server.js`, e.g. behind nginx or
  Caddy for HTTPS) or on a platform like Render (start command:
  `node server.js`; set the `PORT` env var — Render does this itself).

## Layout

```
server.js          The whole backend: HTTP server, JSON API (/api/<action>),
                   accounts, hagbad rules, honesty records, SQLite storage.
public/
  index.html       App shell.
  app.js           The web client (screens, setup wizard, round screen).
  i18n.js          All wording in English / Soomaali / Arabic (Arabic RTL).
  styles.css       Deep green + gold theme, big tap buttons.
  assets/          The approved gold pot artwork (full pot + empty pot).
                   The pot's amount label is an SVG band in app.js /
                   styles.css that wraps the pot (v1.3.0, Rule 30):
                   curved edges, sitting higher on the body, sub-line on
                   a curved text path; the amount itself runs straight
                   and level (v1.3.1) so its digits sit evenly.
  manifest.json    PWA manifest (v1.2.1) — "Add to Home Screen" installs
                   the app as "Hagbad" with the gold-pot icon.
  icons/           Home-screen icons from the gold pot artwork: 192 and
                   512 PNGs, a maskable 512 (extra padding for Android's
                   circle mask), and a 180 apple-touch-icon.
data/              Created at runtime — holds hagbad.db (not in git).
```

## Self-checks and alerts

The app watches itself so small problems are fixed before anyone
notices:

- **`GET /health`** (no sign-in needed, no sensitive data) returns JSON:
  `ok`, `time`, `uptimeSeconds`, `db` (`"ok"`/`"error"`), `lastCheck`,
  `lastFix`, `incidents24h`, `lastBackup`, `backups` and `version`.
  `ok` is true only when the
  database answers a `SELECT 1` **and** the data directory is writable.
  Point any uptime monitor at this address.
- **Watchdog:** every 60 seconds the server checks its database and its
  data directory, prunes expired sessions, and asks itself for
  `/health`. Every hour it also runs a database integrity check (plus a
  WAL checkpoint when WAL is in use).
- **What it fixes itself:** a missing data directory is recreated and
  the database re-opened and re-initialized; a database handle that
  stops answering is closed and re-opened; a failed integrity check
  gets one repair attempt (checkpoint + re-open) and is marked critical
  if it still fails. The watchdog **never deletes data**. Every fix and
  incident is recorded in the `health_log` table (newest 500 rows
  kept).
- **Last resort:** if the server fails to answer its own `/health`
  three checks in a row, it logs a critical incident and exits, so the
  hosting platform (e.g. Render) restarts it clean. A single transient
  failure never triggers this.
- **Automatic backups:** once every 24 hours the watchdog writes a
  consistent snapshot of the database (via `VACUUM INTO`, safe while
  the app is running) into a `backups` folder inside the data
  directory, named `hagbad-YYYYMMDD-HHmmss.db`. The first watchdog run
  after startup makes one if no fresh backup exists, so a new deploy
  is protected right away; the newest backup's time is read from disk,
  so a restart neither skips a due backup nor makes a duplicate. Only
  the newest **7** backups are kept. `/health` reports `lastBackup`
  (when the newest backup was written) and `backups` (how many are
  kept), and every backup is recorded in `health_log` — a failed
  backup is logged as an incident and never blocks the app.
- **Alerts:** set the `ALERT_WEBHOOK_URL` environment variable and the
  app POSTs `{level, kind, detail, time}` JSON to it on every incident
  and critical event, and once more when everything is healthy again
  (recovery). If the variable is unset, alerting is left to an external
  monitor reading `/health`.

## Security notes

- Passwords: PBKDF2-HMAC-SHA-256, per-user random salt, 600,000
  iterations, stored self-describing (`pbkdf2$iterations$salt$hash`).
  Plain-text passwords are never stored or logged.
- Session tokens are random; only their SHA-256 hash is stored.
- Honesty records are enforced on the server: a member only ever receives
  their own record; a hagbad's member honesty list goes only to its
  organizers, and only on the Full package.
- When a hagbad ends, its circle details (names, emails, payment records)
  are deleted; only the honesty records and the hagbad's final score stay
  (Rule 0b).

## Packages (pricing locked)

- **Simplified — US$6.94/month** (the USD equivalent of CAD $10). One private hagbad at a time, cycle of
  at most 12 months, no cap on spots, one currency, view-only dashboard.
- **Full — US$13.87/month** (the USD equivalent of CAD $20). Everything: honesty records, hagbad record
  score, board listing and joining, stacked hagbad (a spot held by a
  group), swaps with organizer approval, date requests, covered-by marks,
  second organizer + hand-over, final report card, currency converter,
  up to 3 hagbads running at once, no time limit.
- First month free. Choosing a package stores the plan and starts the
  free month; card details are collected before the second month — there
  is deliberately **no** payment screen in the app, and the app never
  takes a cut of the pool money.

## Account-sharing protections (Rule 33, v1.2.0)

- **One device at a time:** a successful sign-in (or sign-up) deletes
  every older session for that user. Only the newest sign-in stays
  signed in; older devices are signed out on their next request, so a
  shared password cannot keep several people signed in at once.
- **Free member accounts:** a person who is a spot holder in someone
  else's hagbad never needs the organizer's password. They create a
  free account (no package) with the email the organizer put on their
  spot, and they can see the hagbads they are in, whose turn it is,
  what they have paid, and their own honesty record. Creating a
  hagbad, listing one on the board, and joining one from the board
  stay paid-package actions and are refused on the server for free
  accounts. The organizers-only honesty boundary is unchanged.
- **Active hagbad limits (server-enforced at creation):** Simplified
  runs at most **1** active hagbad at a time; Full runs at most **3**.
  Ended hagbads do not count. The refusal message names the limit and
  the way forward (end a hagbad, or upgrade from Simplified).
- The sign-in page warns, in all three languages, that sharing a
  password puts the owner's hagbads and honesty records at risk and
  that members get their own free account.
