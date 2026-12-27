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

- **1.0.0** — first standalone build: accounts, hagbads, gold pot,
  honesty records, board, packages (US$6.94 / US$13.87).
- **1.0.1** — self-check watchdog + `/health` (Dec 26, 2026).
- **1.1.0** — automatic daily database backups, 7 kept (Dec 26, 2026).
- **1.2.0** — anti-account-sharing fixes (Rule 33, Dec 27, 2026):
  one device at a time (a new sign-in signs out older sessions),
  free member accounts (spot holders use the app with no package;
  creating/listing/joining stay paid), and active hagbad limits
  (Simplified 1 at a time, Full up to 3), plus the password-sharing
  warning on the sign-in page in all three languages.
