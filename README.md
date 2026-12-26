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
data/              Created at runtime — holds hagbad.db (not in git).
```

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
  many hagbads at once, no time limit.
- First month free. Choosing a package stores the plan and starts the
  free month; card details are collected before the second month — there
  is deliberately **no** payment screen in the app, and the app never
  takes a cut of the pool money.
