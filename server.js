// Hagbad Calculator — standalone server.
//
// One Node process serves the whole app (pages + JSON API) on
// process.env.PORT. Storage is a single SQLite file (Node's built-in
// node:sqlite) created at runtime — no external database, no npm packages.
//
// Real accounts (email + password, PBKDF2 hashes, hashed session tokens) so
// the organizers-only honesty records are enforced by sign-in on the
// server, not by a courtesy code. Every hagbad read checks the caller's
// role: organizer / second organizer / member / public. Members only ever
// receive their OWN honesty record; a hagbad's member honesty list goes
// only to its organizers, and only on the Full package.
//
// The app holds and moves NO money. It only organizes and calculates.

"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const PORT = Number(process.env.PORT || 3000);
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");
const DB_PATH =
  process.env.HAGBAD_DB || path.join(ROOT, "data", "hagbad.db");

// ---------- database ----------

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL,
  pkg TEXT NOT NULL DEFAULT 'none',
  plan_started_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS hagbads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organizer_id INTEGER NOT NULL,
  second_organizer_id INTEGER,
  contribution REAL NOT NULL,
  spots_count INTEGER NOT NULL,
  frequency TEXT NOT NULL,
  currency TEXT NOT NULL,
  converter_enabled INTEGER NOT NULL DEFAULT 0,
  converter_rate REAL,
  converter_to_currency TEXT,
  start_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  current_round INTEGER NOT NULL DEFAULT 1,
  score INTEGER NOT NULL DEFAULT 600,
  listed INTEGER NOT NULL DEFAULT 0,
  requires_good_standing INTEGER NOT NULL DEFAULT 0,
  agreement TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  finished_at INTEGER,
  final_score INTEGER,
  finished_clean INTEGER
);
CREATE TABLE IF NOT EXISTS spots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  hagbad_id INTEGER NOT NULL,
  position INTEGER NOT NULL,
  holder_name TEXT NOT NULL DEFAULT '',
  holder_email TEXT,
  holder_user_id INTEGER,
  is_group INTEGER NOT NULL DEFAULT 0,
  left_early INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS rounds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  hagbad_id INTEGER NOT NULL,
  round_number INTEGER NOT NULL,
  receiver_spot_id INTEGER NOT NULL,
  due_date TEXT NOT NULL,
  completed INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  hagbad_id INTEGER NOT NULL,
  round_number INTEGER NOT NULL,
  spot_id INTEGER NOT NULL,
  paid INTEGER NOT NULL DEFAULT 0,
  paid_at INTEGER,
  covered_by_spot_id INTEGER,
  late INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS swaps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  hagbad_id INTEGER NOT NULL,
  spot_a_id INTEGER NOT NULL,
  spot_b_id INTEGER NOT NULL,
  requested_by_user_id INTEGER NOT NULL,
  confirm_user_id INTEGER,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS date_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  hagbad_id INTEGER NOT NULL,
  spot_id INTEGER NOT NULL,
  requested_date TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS honesty (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  email TEXT,
  score INTEGER NOT NULL DEFAULT 600,
  finished_clean INTEGER NOT NULL DEFAULT 0,
  finished_with_issues INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS health_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  level TEXT NOT NULL,
  kind TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT ''
);
`;

function openDatabase() {
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  const handle = new DatabaseSync(DB_PATH);
  handle.exec(SCHEMA_SQL); // every statement is IF NOT EXISTS — idempotent
  return handle;
}

let db = openDatabase();

function buildQueries() {
  return {
    userByEmail: db.prepare("SELECT * FROM users WHERE email = ?"),
    userById: db.prepare("SELECT * FROM users WHERE id = ?"),
    sessionByHash: db.prepare("SELECT * FROM sessions WHERE token_hash = ?"),
    hagbadById: db.prepare("SELECT * FROM hagbads WHERE id = ?"),
    spotsOf: db.prepare("SELECT * FROM spots WHERE hagbad_id = ? ORDER BY position ASC"),
    roundsOf: db.prepare("SELECT * FROM rounds WHERE hagbad_id = ? ORDER BY round_number ASC"),
    honestyByKey: db.prepare("SELECT * FROM honesty WHERE key = ?"),
  };
}

let q = buildQueries();

// Used by the watchdog when the database handle or file needs repair:
// close the current handle, open the file again, re-run the (idempotent)
// schema, and rebuild the prepared statements against the new handle.
function reopenDatabase() {
  try {
    db.close();
  } catch {
    // Already broken or closed — reopening is the fix anyway.
  }
  db = openDatabase();
  q = buildQueries();
}

// ---------- self-checks, self-fixes and alerts (watchdog) ----------
//
// The app watches itself so small problems are fixed before anyone
// notices: a timer runs health checks every minute, repairs what it
// safely can (a missing data folder, a stuck database handle, expired
// sessions, log pruning), writes a daily database backup (newest 7
// kept), records every fix and incident in the
// health_log table, and — only if the server itself stops answering —
// exits so the hosting platform restarts it clean. GET /health exposes
// the current state to an external monitor, and if ALERT_WEBHOOK_URL is
// set, incidents and recoveries are POSTed there as they happen.

let VERSION = "unknown";
try {
  VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version || VERSION;
} catch {
  // Version is informational only; never block startup on it.
}

const watchdogState = {
  lastCheck: null,
  ok: true,
  consecutiveSelfFailures: 0,
  lastHourlyAt: 0,
  lastBackupAt: 0,
};

function sendAlert(level, kind, detail) {
  const url = process.env.ALERT_WEBHOOK_URL;
  if (!url) return; // unset: alerting is left to an external monitor
  try {
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ level, kind, detail, time: new Date().toISOString() }),
      signal: AbortSignal.timeout(5000),
    }).catch(() => {});
  } catch {
    // Alerting must never affect the app.
  }
}

function logHealth(level, kind, detail) {
  try {
    db.prepare("INSERT INTO health_log (ts, level, kind, detail) VALUES (?, ?, ?, ?)")
      .run(Date.now(), level, kind, String(detail ?? "").slice(0, 500));
  } catch {
    // Logging must never crash the app — the watchdog may be logging
    // precisely because the database is having trouble.
  }
  if (level === "incident" || level === "critical") sendAlert(level, kind, detail);
}

function dataDirWritable() {
  const dir = path.dirname(DB_PATH);
  const probe = path.join(dir, `.health-probe-${process.pid}-${crypto.randomBytes(4).toString("hex")}`);
  fs.writeFileSync(probe, "ok");
  fs.unlinkSync(probe);
  return true;
}

function dbPing() {
  db.prepare("SELECT 1").get();
  return true;
}

function healthStatus() {
  let dbOk = false;
  try {
    dbPing();
    dbOk = true;
  } catch {
    dbOk = false;
  }
  let dirOk = false;
  try {
    dirOk = dataDirWritable();
  } catch {
    dirOk = false;
  }
  let backup = { lastBackup: null, count: 0 };
  try {
    backup = backupInfo();
  } catch {
    // Backup stats are best-effort, like the health_log stats below.
  }
  let lastFix = null;
  let incidents24h = 0;
  if (dbOk) {
    try {
      const row = db
        .prepare("SELECT ts, kind FROM health_log WHERE level = 'fix' ORDER BY id DESC LIMIT 1")
        .get();
      if (row) lastFix = { time: new Date(row.ts).toISOString(), kind: row.kind };
      const since = Date.now() - 24 * 3600 * 1000;
      const counted = db
        .prepare("SELECT COUNT(*) AS n FROM health_log WHERE ts >= ? AND level IN ('incident', 'critical')")
        .get(since);
      incidents24h = counted ? counted.n : 0;
    } catch {
      // Stats are best-effort; ok/db above are the load-bearing fields.
    }
  }
  return {
    ok: dbOk && dirOk,
    time: new Date().toISOString(),
    uptimeSeconds: Math.floor(process.uptime()),
    db: dbOk ? "ok" : "error",
    lastCheck: watchdogState.lastCheck,
    lastFix,
    incidents24h,
    lastBackup: backup.lastBackup,
    backups: backup.count,
    version: VERSION,
  };
}

function checkpointIfWal() {
  try {
    const row = db.prepare("PRAGMA journal_mode").get();
    const mode = row ? String(Object.values(row)[0] || "").toLowerCase() : "";
    if (mode === "wal") db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } catch {
    // Checkpointing is housekeeping; failure is not an incident.
  }
}

function integrityOk() {
  const row = db.prepare("PRAGMA integrity_check").get();
  if (!row) return false;
  return String(Object.values(row)[0]) === "ok";
}

// ---------- automatic daily backups ----------
//
// Once every 24 hours the watchdog writes a consistent snapshot of the
// live database into a `backups` subfolder of the data directory, named
// hagbad-YYYYMMDD-HHmmss.db, and keeps only the newest 7. VACUUM INTO
// produces a complete, self-contained copy that is safe to take while
// the app is running. The "is one due?" test reads the newest backup
// file's mtime from disk (not just memory), so a restart neither skips
// a due backup nor makes a duplicate — and a fresh deploy, which has no
// backups yet, gets its first one on the watchdog's first run. A failed
// backup is logged as an incident and never crashes or blocks the app.

const BACKUP_KEEP = 7;
const BACKUP_INTERVAL_MS = 24 * 3600 * 1000;
const BACKUP_NAME_RE = /^hagbad-\d{8}-\d{6}\.db$/;

function backupsDir() {
  return path.join(path.dirname(DB_PATH), "backups");
}

function backupFileName(when) {
  const p2 = (n) => String(n).padStart(2, "0");
  const stamp =
    `${when.getFullYear()}${p2(when.getMonth() + 1)}${p2(when.getDate())}` +
    `-${p2(when.getHours())}${p2(when.getMinutes())}${p2(when.getSeconds())}`;
  return `hagbad-${stamp}.db`;
}

function listBackups() {
  try {
    const dir = backupsDir();
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((name) => BACKUP_NAME_RE.test(name))
      .map((name) => {
        const full = path.join(dir, name);
        let mtimeMs = 0;
        try {
          mtimeMs = fs.statSync(full).mtimeMs;
        } catch {
          // A file that vanished mid-scan sorts as oldest and is skipped.
        }
        return { name, path: full, mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs || (a.name < b.name ? 1 : -1));
  } catch {
    return [];
  }
}

function backupInfo() {
  const files = listBackups();
  return {
    lastBackup: files.length ? new Date(files[0].mtimeMs).toISOString() : null,
    count: files.length,
  };
}

function pruneBackups() {
  for (const file of listBackups().slice(BACKUP_KEEP)) {
    try {
      fs.unlinkSync(file.path);
    } catch {
      // A backup that cannot be deleted is retried on the next backup.
    }
  }
}

function createBackup() {
  try {
    const dir = backupsDir();
    fs.mkdirSync(dir, { recursive: true });
    // Two backups in the same second would collide on the file name;
    // step the stamp forward until it is unique (VACUUM INTO refuses
    // to overwrite an existing file).
    let when = new Date();
    let target = path.join(dir, backupFileName(when));
    while (fs.existsSync(target)) {
      when = new Date(when.getTime() + 1000);
      target = path.join(dir, backupFileName(when));
    }
    db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
    pruneBackups();
    watchdogState.lastBackupAt = Date.now();
    logHealth("fix", "backup-created", `Database backup written: ${path.basename(target)}`);
    return target;
  } catch (err) {
    logHealth("incident", "backup-failed", String((err && err.message) || err));
    return null;
  }
}

function maybeBackup() {
  const files = listBackups();
  const newestOnDisk = files.length ? files[0].mtimeMs : 0;
  const last = Math.max(watchdogState.lastBackupAt || 0, newestOnDisk);
  if (last && Date.now() - last < BACKUP_INTERVAL_MS) return null;
  return createBackup();
}

async function runChecks(opts = {}) {
  const result = { ok: true, checks: {} };
  try {
    // 1. Data directory: must exist and be writable. If it vanished,
    //    recreate it and re-open the database inside it.
    const dir = path.dirname(DB_PATH);
    try {
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
        reopenDatabase();
        logHealth("fix", "data-dir-recreated", `Data directory was missing and was recreated: ${dir}`);
      }
      dataDirWritable();
      result.checks.dataDir = true;
    } catch (err) {
      result.checks.dataDir = false;
      result.ok = false;
      logHealth("incident", "data-dir-not-writable", String((err && err.message) || err));
    }

    // 2. Database ping; a handle that errors is closed and re-opened once.
    try {
      dbPing();
      result.checks.db = true;
    } catch (err) {
      try {
        reopenDatabase();
        dbPing();
        result.checks.db = true;
        logHealth("fix", "db-reopened", `Database did not answer and was re-opened: ${String((err && err.message) || err)}`);
      } catch (err2) {
        result.checks.db = false;
        result.ok = false;
        logHealth("critical", "db-unreachable", String((err2 && err2.message) || err2));
      }
    }

    // 3. Daily backup: create one when the newest backup on disk is
    //    more than 24 hours old (or none exists yet — e.g. the first
    //    watchdog run after startup). Runs before the session prune so
    //    a "backup-created" fix never masks a later fix in lastFix.
    //    createBackup logs its own success/failure and never throws.
    try {
      maybeBackup();
      result.checks.backup = true;
    } catch {
      result.checks.backup = false;
    }

    // 4. Routine self-maintenance: prune expired sessions.
    try {
      const info = db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(Date.now());
      if (info.changes > 0) {
        logHealth("fix", "sessions-pruned", `${info.changes} expired session(s) removed.`);
      }
      result.checks.pruneSessions = true;
    } catch {
      result.checks.pruneSessions = false;
    }

    // 5. Hourly: integrity check (plus a WAL checkpoint when WAL is in
    //    use). A failed integrity check gets ONE repair attempt —
    //    checkpoint and re-open — and is critical if it still fails.
    //    Data is never deleted.
    if (opts.forceHourly || Date.now() - watchdogState.lastHourlyAt >= 3600 * 1000) {
      watchdogState.lastHourlyAt = Date.now();
      try {
        if (integrityOk()) {
          checkpointIfWal();
          result.checks.integrity = true;
        } else {
          let repaired = false;
          try {
            checkpointIfWal();
            reopenDatabase();
            repaired = integrityOk();
          } catch {
            repaired = false;
          }
          if (repaired) {
            logHealth("fix", "integrity-repaired", "Integrity check failed once, then passed after a checkpoint and re-open.");
            result.checks.integrity = true;
          } else {
            logHealth("critical", "integrity-failed", "Database integrity check failed and the repair attempt did not fix it. No data was deleted.");
            result.checks.integrity = false;
            result.ok = false;
          }
        }
      } catch (err) {
        logHealth("incident", "integrity-check-error", String((err && err.message) || err));
        result.checks.integrity = false;
      }
    }

    // 6. Self-request: the server must answer its own /health. Three
    //    failures in a row mean the process is hung — exit so the host
    //    (Render) restarts it clean. This is the ONLY watchdog exit,
    //    and a single transient failure can never trigger it.
    if (!opts.skipSelfRequest) {
      try {
        const res = await fetch(`http://127.0.0.1:${PORT}/health`, {
          signal: AbortSignal.timeout(5000),
        });
        await res.text();
        if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
        watchdogState.consecutiveSelfFailures = 0;
        result.checks.selfRequest = true;
      } catch (err) {
        watchdogState.consecutiveSelfFailures += 1;
        result.checks.selfRequest = false;
        const n = watchdogState.consecutiveSelfFailures;
        if (n >= 3) {
          logHealth(
            "critical",
            "self-check-failed",
            `Self-request failed ${n} checks in a row (${String((err && err.message) || err)}). Exiting so the hosting platform restarts the service.`,
          );
          // Give the fire-and-forget alert a moment to leave, then exit.
          await new Promise((resolve) => setTimeout(resolve, 300));
          process.exit(1);
        }
        logHealth("incident", "self-check-failed", `Self-request failed (${n} in a row): ${String((err && err.message) || err)}`);
      }
    }

    // Keep only the newest 500 health_log rows.
    try {
      db.prepare("DELETE FROM health_log WHERE id NOT IN (SELECT id FROM health_log ORDER BY id DESC LIMIT 500)").run();
    } catch {
      // Pruning the log is housekeeping only.
    }
  } catch (err) {
    // The watchdog itself must never crash the app.
    result.ok = false;
    logHealth("incident", "watchdog-error", String((err && err.message) || err));
  }

  const wasOk = watchdogState.ok;
  watchdogState.lastCheck = new Date().toISOString();
  watchdogState.ok = result.ok;
  if (!wasOk && result.ok) {
    logHealth("fix", "recovered", "All checks pass again.");
    sendAlert("recovery", "recovered", "All checks pass again.");
  }
  return result;
}

const watchdog = { runChecks, createBackup, state: watchdogState };

// ---------- auth helpers (node:crypto) ----------
//
// Passwords: PBKDF2-HMAC-SHA-256 with a per-user random salt and a high
// iteration count, stored self-describing as
// "pbkdf2$<iterations>$<salt hex>$<hash hex>". Plain-text passwords are
// never stored or logged. Session tokens are random values; only their
// SHA-256 hash is stored.

const PBKDF2_ITERATIONS = 600_000;
const PBKDF2_KEY_BYTES = 32;
const SALT_BYTES = 16;
const TOKEN_BYTES = 32;

function hashPassword(password) {
  const salt = crypto.randomBytes(SALT_BYTES);
  const hash = crypto.pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, PBKDF2_KEY_BYTES, "sha256");
  return `pbkdf2$${PBKDF2_ITERATIONS}$${salt.toString("hex")}$${hash.toString("hex")}`;
}

function verifyPassword(password, stored) {
  const parts = String(stored).split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
  const iterations = Number(parts[1]);
  const salt = Buffer.from(parts[2], "hex");
  const expected = Buffer.from(parts[3], "hex");
  if (!salt.length || !expected.length || !Number.isInteger(iterations) || iterations < 1) return false;
  const actual = crypto.pbkdf2Sync(password, salt, iterations, expected.length, "sha256");
  return crypto.timingSafeEqual(expected, actual);
}

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function startSession(userId) {
  // Rule 33: one device at a time. A new sign-in (or sign-up) signs out
  // every older session for this user, so a shared password cannot keep
  // several people signed in at once — the newest sign-in wins and the
  // older devices are signed out on their next request.
  db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
  const token = crypto.randomBytes(TOKEN_BYTES).toString("hex");
  const now = Date.now();
  db.prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
    .run(hashToken(token), userId, now, now + 90 * 24 * 3600 * 1000);
  return token;
}

function userForToken(token) {
  if (!token) return null;
  const session = q.sessionByHash.get(hashToken(String(token)));
  if (!session || session.expires_at < Date.now()) return null;
  return q.userById.get(session.user_id) || null;
}

function requireUser(token) {
  const user = userForToken(token);
  if (!user) throw new Error("Please sign in first.");
  return user;
}

function publicUser(user) {
  const freeUntil = user.plan_started_at
    ? new Date(user.plan_started_at + 30 * 24 * 3600 * 1000).toISOString()
    : null;
  return {
    id: user.id,
    email: user.email,
    displayName: user.display_name,
    pkg: user.pkg,
    planStartedAt: user.plan_started_at ? new Date(user.plan_started_at).toISOString() : null,
    freeUntil,
  };
}

// Spots are matched to accounts by the email the organizer typed
// (roleIn also matches on holder_email, case-insensitively). When a
// person creates an account AFTER being named on a spot, backfill the
// spot's holder_user_id so the link is stored, not just computed.
function linkSpotsFor(user) {
  db.prepare("UPDATE spots SET holder_user_id = ? WHERE holder_user_id IS NULL AND holder_email = ?")
    .run(user.id, user.email.toLowerCase());
}

// ---------- honesty helpers ----------

const clampScore = (n) => Math.max(300, Math.min(900, n));

function scoreWord(score) {
  if (score >= 800) return "Excellent";
  if (score >= 700) return "Good";
  if (score >= 550) return "Fair";
  if (score >= 400) return "Needs care";
  return "Poor";
}

function honestyKey(name, email) {
  return email ? `email:${email.trim().toLowerCase()}` : `name:${name.trim().toLowerCase()}`;
}

function honestyFor(name, email) {
  const row = q.honestyByKey.get(honestyKey(name, email));
  const score = row ? row.score : 600;
  const clean = row ? row.finished_clean : 0;
  return {
    name: row ? row.name : name,
    score,
    word: scoreWord(score),
    finishedClean: clean,
    finishedWithIssues: row ? row.finished_with_issues : 0,
    goodStanding: clean >= 2,
  };
}

function organizerSuccessRate(organizerId) {
  const finished = db
    .prepare("SELECT * FROM hagbads WHERE organizer_id = ? AND status = 'finished'")
    .all(organizerId);
  if (finished.length === 0) return null;
  const clean = finished.filter((h) => h.finished_clean).length;
  return Math.round((clean / finished.length) * 100);
}

// ---------- hagbad loading ----------

function loadHagbad(id) {
  const h = q.hagbadById.get(id);
  if (!h) throw new Error("That hagbad was not found.");
  return h;
}

function roleIn(h, user) {
  if (!user) return "public";
  if (h.organizer_id === user.id) return "organizer";
  if (h.second_organizer_id === user.id) return "second";
  const spots = q.spotsOf.all(h.id);
  const mine = spots.some(
    (s) =>
      s.holder_user_id === user.id ||
      (s.holder_email && s.holder_email.toLowerCase() === user.email.toLowerCase()),
  );
  return mine ? "member" : "public";
}

function summaryOf(h, role) {
  const spots = q.spotsOf.all(h.id);
  return {
    id: h.id,
    contribution: h.contribution,
    spotsCount: h.spots_count,
    frequency: h.frequency,
    currency: h.currency,
    pot: h.contribution * h.spots_count,
    status: h.status,
    currentRound: h.current_round,
    score: h.score,
    listed: !!h.listed,
    requiresGoodStanding: !!h.requires_good_standing,
    openSpots: spots.filter((s) => s.holder_name.trim() === "").length,
    startDate: h.start_date,
    role,
    organizerSuccessRate: organizerSuccessRate(h.organizer_id),
    finalScore: h.final_score,
    finishedClean: h.finished_clean === null ? null : !!h.finished_clean,
  };
}

function addInterval(dateStr, frequency, steps) {
  const [y = 1970, m = 1, d = 1] = dateStr.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  if (frequency === "weekly") date.setDate(date.getDate() + 7 * steps);
  else if (frequency === "biweekly") date.setDate(date.getDate() + 14 * steps);
  else date.setMonth(date.getMonth() + steps);
  const yy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

// After the spot order changes (organizer move, approved swap), every round
// that has not finished yet pays the spot now sitting in its position.
function syncFutureReceivers(hagbadId) {
  const rounds = q.roundsOf.all(hagbadId);
  const spotsNow = q.spotsOf.all(hagbadId);
  for (const r of rounds) {
    if (r.completed) continue;
    const receiver = spotsNow.find((s) => s.position === r.round_number - 1);
    if (receiver && receiver.id !== r.receiver_spot_id) {
      db.prepare("UPDATE rounds SET receiver_spot_id = ? WHERE id = ?").run(receiver.id, r.id);
    }
  }
}

// ---------- input checks ----------

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CURRENCIES = ["CAD", "USD", "GBP", "EUR", "SOS"];
const FREQUENCIES = ["weekly", "biweekly", "monthly"];

function str(v, max, field) {
  if (typeof v !== "string" || v.length > max) throw new Error(`Invalid ${field}.`);
  return v;
}
function num(v, field) {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`Invalid ${field}.`);
  return v;
}
function intPos(v, field) {
  if (!Number.isInteger(v) || v <= 0) throw new Error(`Invalid ${field}.`);
  return v;
}
function bool(v, field) {
  if (typeof v !== "boolean") throw new Error(`Invalid ${field}.`);
  return v;
}

// ---------- actions ----------

const Actions = {
  signUp(args) {
    const email = str(args.email, 200, "email").trim().toLowerCase();
    const password = str(args.password, 200, "password");
    const displayName = str(args.displayName, 100, "name").trim();
    if (!EMAIL_RE.test(email)) throw new Error("That email does not look right.");
    if (password.length < 8) throw new Error("Password must be at least 8 characters.");
    if (!displayName) throw new Error("Please write your name.");
    if (q.userByEmail.get(email)) {
      throw new Error("An account with this email already exists. Please sign in.");
    }
    const info = db
      .prepare("INSERT INTO users (email, password_hash, display_name, pkg, created_at) VALUES (?, ?, ?, 'none', ?)")
      .run(email, hashPassword(password), displayName, Date.now());
    const user = q.userById.get(Number(info.lastInsertRowid));
    linkSpotsFor(user);
    const token = startSession(user.id);
    return { token, user: publicUser(user) };
  },

  signIn(args) {
    const email = str(args.email, 200, "email").trim().toLowerCase();
    const password = str(args.password, 200, "password");
    const user = q.userByEmail.get(email);
    const verified = user ? verifyPassword(password, user.password_hash) : false;
    if (!user || !verified) {
      throw new Error("Email or password is not right. Please try again.");
    }
    linkSpotsFor(user);
    const token = startSession(user.id);
    return { token, user: publicUser(user) };
  },

  signOut(args) {
    db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(String(args.token || "")));
    return { ok: true };
  },

  getMe(args) {
    const user = userForToken(args.token);
    if (!user) return { user: null, honesty: null };
    return { user: publicUser(user), honesty: honestyFor(user.display_name, user.email) };
  },

  choosePackage(args) {
    const user = requireUser(args.token);
    if (args.pkg !== "simplified" && args.pkg !== "full") throw new Error("Invalid package.");
    db.prepare("UPDATE users SET pkg = ?, plan_started_at = ? WHERE id = ?")
      .run(args.pkg, user.plan_started_at ?? Date.now(), user.id);
    return { user: publicUser(q.userById.get(user.id)) };
  },

  getBoard() {
    const rows = db
      .prepare("SELECT * FROM hagbads WHERE listed = 1 AND status = 'active' ORDER BY id DESC")
      .all();
    const listings = [];
    for (const h of rows) {
      const s = summaryOf(h, "public");
      if (s.openSpots > 0) listings.push(s);
    }
    return { listings };
  },

  getDashboard(args) {
    const user = requireUser(args.token);
    linkSpotsFor(user);
    const all = db.prepare("SELECT * FROM hagbads ORDER BY id DESC").all();
    const organized = [];
    const memberOf = [];
    for (const h of all) {
      const role = roleIn(h, user);
      if (role === "organizer" || role === "second") organized.push(summaryOf(h, role));
      else if (role === "member") memberOf.push(summaryOf(h, role));
    }
    const finished = all.filter((h) => h.organizer_id === user.id && h.status === "finished");
    return {
      organized,
      memberOf,
      successRate: organizerSuccessRate(user.id),
      finishedCount: finished.length,
      honesty: honestyFor(user.display_name, user.email),
    };
  },

  createHagbad(args) {
    const user = requireUser(args.token);
    if (user.pkg === "none") throw new Error("Choose a package first, then start your hagbad.");
    const contribution = num(args.contribution, "amount");
    if (contribution <= 0 || contribution > 1000000) throw new Error("Invalid amount.");
    const spotsCount = args.spotsCount;
    if (!Number.isInteger(spotsCount) || spotsCount < 2) throw new Error("A hagbad needs at least 2 spots.");
    if (!FREQUENCIES.includes(args.frequency)) throw new Error("Invalid frequency.");
    if (!CURRENCIES.includes(args.currency)) throw new Error("Invalid currency.");
    const converterEnabled = bool(args.converterEnabled, "converter");
    let converterRate = null;
    let converterToCurrency = null;
    if (converterEnabled) {
      converterRate = num(args.converterRate, "rate");
      if (converterRate <= 0 || converterRate > 1000000) throw new Error("Invalid rate.");
      if (!CURRENCIES.includes(args.converterToCurrency)) throw new Error("Invalid currency.");
      converterToCurrency = args.converterToCurrency;
    }
    if (!DATE_RE.test(args.startDate || "")) throw new Error("Invalid start date.");
    const roundDates = args.roundDates ?? null;
    if (roundDates !== null) {
      if (!Array.isArray(roundDates) || roundDates.some((d) => !DATE_RE.test(d || ""))) {
        throw new Error("Invalid collection dates.");
      }
    }
    if (!Array.isArray(args.spots)) throw new Error("Invalid spots.");
    const spotsIn = args.spots.map((s) => ({
      name: str(s.name ?? "", 100, "name").trim(),
      email: str(s.email ?? "", 200, "email").trim(),
      isGroup: !!s.isGroup,
    }));
    if (!Array.isArray(args.agreement) || args.agreement.length !== 5) {
      throw new Error("Invalid agreement.");
    }
    const agreement = args.agreement.map((v) => v === true);
    const listed = !!args.listed;
    const requiresGoodStanding = !!args.requiresGoodStanding;

    if (spotsIn.length !== spotsCount) throw new Error("The number of spots does not match.");
    if (roundDates && roundDates.length !== spotsCount) {
      throw new Error("The collection dates do not match the number of spots.");
    }
    const firstDate = (roundDates && roundDates[0]) || args.startDate;
    if (spotsIn.some((s) => s.isGroup) && user.pkg !== "full") {
      throw new Error("A spot held by a group (stacked hagbad) is part of the Full package.");
    }
    if (converterEnabled && user.pkg !== "full") {
      throw new Error("The currency converter is part of the Full package.");
    }
    if (listed && user.pkg !== "full") {
      throw new Error("Listing a hagbad on the board is part of the Full package.");
    }
    // Rule 33: one account runs only a few hagbads at a time, so a
    // shared login cannot run everyone's hagbads. Simplified: 1 active
    // hagbad. Full: up to 3 active hagbads. Ended hagbads do not count.
    const ACTIVE_LIMITS = { simplified: 1, full: 3 };
    const activeLimit = ACTIVE_LIMITS[user.pkg];
    if (activeLimit) {
      const active = db
        .prepare("SELECT COUNT(*) AS n FROM hagbads WHERE organizer_id = ? AND status = 'active'")
        .get(user.id);
      if (active && active.n >= activeLimit) {
        throw new Error(
          user.pkg === "simplified"
            ? "The Simplified package runs 1 hagbad at a time. End a hagbad first, or upgrade to the Full package."
            : "The Full package runs up to 3 hagbads at a time. End a hagbad first to start another one.",
        );
      }
    }
    if (user.pkg === "simplified") {
      // $6.94 Simplified: no cap on spots, but one hagbad may run at most
      // 12 months, first collection date to last. $13.87 Full has no limit.
      const lastChosen = roundDates ? roundDates[roundDates.length - 1] : undefined;
      const cycleEnd = lastChosen
        ? addInterval(lastChosen, args.frequency, 1)
        : addInterval(firstDate, args.frequency, spotsCount);
      const limit = addInterval(firstDate, "monthly", 12);
      if (cycleEnd > limit) {
        throw new Error(
          "On the $6.94 Simplified package, a hagbad can run for up to 12 months. This one would run longer — choose fewer spots, or move to the $13.87 Full package, which has no time limit.",
        );
      }
    }
    const info = db
      .prepare(
        `INSERT INTO hagbads (organizer_id, contribution, spots_count, frequency, currency,
           converter_enabled, converter_rate, converter_to_currency, start_date, listed,
           requires_good_standing, agreement, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        user.id, contribution, spotsCount, args.frequency, args.currency,
        converterEnabled ? 1 : 0, converterEnabled ? converterRate : null,
        converterEnabled ? converterToCurrency : null, firstDate,
        listed ? 1 : 0, requiresGoodStanding ? 1 : 0,
        JSON.stringify(agreement), Date.now(),
      );
    const hagbadId = Number(info.lastInsertRowid);
    const spotRows = [];
    for (let i = 0; i < spotsIn.length; i++) {
      const s = spotsIn[i];
      const email = s.email ? s.email.toLowerCase() : null;
      let holderUserId = null;
      if (email) {
        const match = q.userByEmail.get(email);
        holderUserId = match ? match.id : null;
      }
      const sinfo = db
        .prepare(
          "INSERT INTO spots (hagbad_id, position, holder_name, holder_email, holder_user_id, is_group) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run(hagbadId, i, s.name, email, holderUserId, s.isGroup ? 1 : 0);
      spotRows.push(q.spotsOf.all(hagbadId).find((r) => r.id === Number(sinfo.lastInsertRowid)));
    }
    for (let r = 1; r <= spotsCount; r++) {
      const receiver = spotRows.find((s) => s.position === r - 1);
      if (!receiver) continue;
      const chosen = roundDates ? roundDates[r - 1] : undefined;
      db.prepare("INSERT INTO rounds (hagbad_id, round_number, receiver_spot_id, due_date) VALUES (?, ?, ?, ?)")
        .run(hagbadId, r, receiver.id, chosen ?? addInterval(firstDate, args.frequency, r - 1));
    }
    if (spotRows[0]) {
      for (const s of spotRows) {
        db.prepare("INSERT INTO payments (hagbad_id, round_number, spot_id) VALUES (?, 1, ?)")
          .run(hagbadId, s.id);
      }
    }
    return { hagbadId };
  },

  getHagbad(args) {
    const user = requireUser(args.token);
    const h = loadHagbad(intPos(args.hagbadId, "hagbad"));
    const role = roleIn(h, user);
    if (role === "public") throw new Error("You are not part of this hagbad.");
    const isOrganizer = role === "organizer" || role === "second";
    const spots = q.spotsOf.all(h.id);
    const spotById = new Map(spots.map((s) => [s.id, s]));
    const rounds = q.roundsOf.all(h.id);
    const payments = db
      .prepare("SELECT * FROM payments WHERE hagbad_id = ? AND round_number = ?")
      .all(h.id, h.current_round);
    const swapRows = db
      .prepare("SELECT * FROM swaps WHERE hagbad_id = ? ORDER BY id DESC")
      .all(h.id);
    const dateRows = db
      .prepare("SELECT * FROM date_requests WHERE hagbad_id = ? ORDER BY id DESC")
      .all(h.id);
    const organizer = q.userById.get(h.organizer_id);
    const second = h.second_organizer_id ? q.userById.get(h.second_organizer_id) : null;
    const mySpot = spots.find(
      (s) =>
        s.holder_user_id === user.id ||
        (s.holder_email && s.holder_email.toLowerCase() === user.email.toLowerCase()),
    );
    // Member honesty records: organizers only, Full package only (server-enforced).
    const memberHonesty = [];
    if (isOrganizer && user.pkg === "full" && h.status === "active") {
      for (const s of spots) {
        if (s.holder_name.trim()) memberHonesty.push(honestyFor(s.holder_name, s.holder_email));
      }
    }
    const receiver = rounds.find((r) => r.round_number === h.current_round);
    const receiverSpot = receiver ? spotById.get(receiver.receiver_spot_id) : null;
    const receiverName = receiverSpot ? receiverSpot.holder_name : "";
    const paidCount = payments.filter((p) => p.paid).length;
    let agreement = [];
    try {
      const parsed = JSON.parse(h.agreement);
      if (Array.isArray(parsed)) agreement = parsed.map((v) => v === true);
    } catch {
      agreement = [];
    }
    while (agreement.length < 5) agreement.push(false);
    const AGREEMENT_ITEMS = [
      "The organizer sets the order the members collect in.",
      "Everyone pays on the due date, with the grace period we agreed.",
      "If someone cannot pay, another member can cover them — and it is written in the app.",
      "Turns are swapped only in the app, when the organizer approves.",
      "The honesty record is kept after the hagbad ends — names, payments and emails are deleted.",
    ];
    const money = (n) => `${h.currency} ${n.toLocaleString("en-CA", { maximumFractionDigits: 2 })}`;
    const lines = [
      `Hagbad — Round ${h.current_round} of ${h.spots_count}`,
      `Each person pays: ${money(h.contribution)}`,
      `Pot this round: ${money(h.contribution * h.spots_count)}`,
      `This round goes to: ${receiverName || "—"}`,
      `Paid so far: ${paidCount} of ${spots.length}`,
      ...spots.map((s) => {
        const p = payments.find((pay) => pay.spot_id === s.id);
        const coverSpot = p && p.covered_by_spot_id ? spotById.get(p.covered_by_spot_id) : null;
        const cover = coverSpot ? coverSpot.holder_name : null;
        return `- ${s.holder_name || "Open spot"}: ${p && p.paid ? `paid${cover ? ` (covered by ${cover})` : ""}` : "not yet"}`;
      }),
      "The receiver keeps paying every round until everyone has been paid.",
      "No money is held in the app — members pay each other directly.",
      "",
      "Our agreement:",
      ...AGREEMENT_ITEMS.filter((_, i) => agreement[i]).map((item) => `- ${item}`),
    ];
    const myPayments = mySpot
      ? db
          .prepare("SELECT * FROM payments WHERE hagbad_id = ? AND spot_id = ? ORDER BY round_number ASC")
          .all(h.id, mySpot.id)
          .map((p) => ({
            roundNumber: p.round_number,
            paid: !!p.paid,
            late: !!p.late,
            coveredByName: p.covered_by_spot_id
              ? (spotById.get(p.covered_by_spot_id) || {}).holder_name ?? null
              : null,
          }))
      : [];
    return {
      hagbad: {
        ...summaryOf(h, role),
        converterEnabled: !!h.converter_enabled,
        converterRate: h.converter_rate,
        converterToCurrency: h.converter_to_currency,
        agreement,
        organizerName: organizer ? organizer.display_name : "",
        secondOrganizerName: second ? second.display_name : null,
        iAmSecondOrganizer: role === "second",
        featuresFull: organizer ? organizer.pkg === "full" : false,
      },
      spots: spots.map((s) => ({
        id: s.id,
        position: s.position,
        holderName: s.holder_name,
        // Everyone inside the circle sees transfer emails (Rule 2: tap a
        // name to see name + email to pay them). Outsiders never reach here.
        holderEmail: s.holder_email,
        isGroup: !!s.is_group,
        leftEarly: !!s.left_early,
        isMine:
          s.holder_user_id === user.id ||
          (s.holder_email ? s.holder_email.toLowerCase() === user.email.toLowerCase() : false),
      })),
      rounds: rounds.map((r) => ({
        roundNumber: r.round_number,
        receiverSpotId: r.receiver_spot_id,
        receiverName: (spotById.get(r.receiver_spot_id) || {}).holder_name ?? "",
        dueDate: r.due_date,
        completed: !!r.completed,
      })),
      payments: payments.map((p) => ({
        spotId: p.spot_id,
        paid: !!p.paid,
        late: !!p.late,
        coveredBySpotId: p.covered_by_spot_id,
        coveredByName: p.covered_by_spot_id
          ? (spotById.get(p.covered_by_spot_id) || {}).holder_name ?? null
          : null,
      })),
      swaps: swapRows.map((sw) => ({
        id: sw.id,
        spotAName: (spotById.get(sw.spot_a_id) || {}).holder_name ?? "",
        spotBName: (spotById.get(sw.spot_b_id) || {}).holder_name ?? "",
        status: sw.status,
        // Only the organizer approves or declines a swap (Rule 32).
        canDecide: sw.status === "pending" && isOrganizer,
      })),
      dateRequests: dateRows.map((d) => ({
        id: d.id,
        spotId: d.spot_id,
        spotName: (spotById.get(d.spot_id) || {}).holder_name ?? "",
        requestedDate: d.requested_date,
        reason: d.reason,
        status: d.status,
      })),
      memberHonesty,
      summaryText: lines.join("\n"),
      mySpotId: mySpot ? mySpot.id : null,
      myPayments,
    };
  },

  markPaid(args) {
    const user = requireUser(args.token);
    const h = loadHagbad(intPos(args.hagbadId, "hagbad"));
    const role = roleIn(h, user);
    if (role !== "organizer" && role !== "second") throw new Error("Only the organizer marks payments.");
    if (h.status !== "active") throw new Error("This hagbad has finished.");
    const spotId = intPos(args.spotId, "spot");
    const paid = bool(args.paid, "paid");
    const late = !!args.late;
    const coveredBySpotId = args.coveredBySpotId ?? null;
    if (coveredBySpotId !== null) intPos(coveredBySpotId, "coveredBy");
    const payment = db
      .prepare("SELECT * FROM payments WHERE hagbad_id = ? AND round_number = ? AND spot_id = ?")
      .get(h.id, h.current_round, spotId);
    if (!payment) throw new Error("That payment was not found for this round.");
    let delta = 0;
    if (paid && !payment.paid) {
      if (late) delta -= 5;
      if (coveredBySpotId) delta -= 5;
    }
    db.prepare("UPDATE payments SET paid = ?, late = ?, covered_by_spot_id = ?, paid_at = ? WHERE id = ?")
      .run(paid ? 1 : 0, paid ? (late ? 1 : 0) : 0, paid ? coveredBySpotId : null, paid ? Date.now() : null, payment.id);
    if (delta !== 0) {
      db.prepare("UPDATE hagbads SET score = ? WHERE id = ?").run(clampScore(h.score + delta), h.id);
    }
    return { ok: true };
  },

  completeRound(args) {
    const user = requireUser(args.token);
    const h = loadHagbad(intPos(args.hagbadId, "hagbad"));
    const role = roleIn(h, user);
    if (role !== "organizer" && role !== "second") throw new Error("Only the organizer closes a round.");
    if (h.status !== "active") throw new Error("This hagbad has finished.");
    const payments = db
      .prepare("SELECT * FROM payments WHERE hagbad_id = ? AND round_number = ?")
      .all(h.id, h.current_round);
    if (payments.some((p) => !p.paid)) {
      throw new Error("Everyone must be marked paid before the round can close.");
    }
    const clean = payments.every((p) => !p.late && !p.covered_by_spot_id);
    db.prepare("UPDATE rounds SET completed = 1 WHERE hagbad_id = ? AND round_number = ?")
      .run(h.id, h.current_round);
    const finished = h.current_round >= h.spots_count;
    db.prepare("UPDATE hagbads SET score = ?, current_round = ? WHERE id = ?")
      .run(clampScore(h.score + (clean ? 10 : 0)), finished ? h.current_round : h.current_round + 1, h.id);
    if (!finished) {
      const spots = q.spotsOf.all(h.id);
      for (const s of spots) {
        db.prepare("INSERT INTO payments (hagbad_id, round_number, spot_id) VALUES (?, ?, ?)")
          .run(h.id, h.current_round + 1, s.id);
      }
    }
    return { ok: true, finished };
  },

  markLeftEarly(args) {
    const user = requireUser(args.token);
    const h = loadHagbad(intPos(args.hagbadId, "hagbad"));
    const role = roleIn(h, user);
    if (role !== "organizer" && role !== "second") throw new Error("Only the organizer can do this.");
    const spot = db
      .prepare("SELECT * FROM spots WHERE id = ? AND hagbad_id = ?")
      .get(intPos(args.spotId, "spot"), h.id);
    if (!spot || spot.left_early) return { ok: true };
    db.prepare("UPDATE spots SET left_early = 1 WHERE id = ?").run(spot.id);
    db.prepare("UPDATE hagbads SET score = ? WHERE id = ?").run(clampScore(h.score - 20), h.id);
    return { ok: true };
  },

  requestSwap(args) {
    const user = requireUser(args.token);
    const h = loadHagbad(intPos(args.hagbadId, "hagbad"));
    if (user.pkg !== "full" && h.organizer_id === user.id) {
      throw new Error("Turn swaps are part of the Full package.");
    }
    const role = roleIn(h, user);
    if (role === "public") throw new Error("You are not part of this hagbad.");
    const spotAId = intPos(args.spotAId, "spot");
    const spotBId = intPos(args.spotBId, "spot");
    if (spotAId === spotBId) throw new Error("Pick two different spots.");
    const spots = q.spotsOf.all(h.id);
    const a = spots.find((s) => s.id === spotAId);
    const b = spots.find((s) => s.id === spotBId);
    if (!a || !b) throw new Error("Those spots were not found.");
    // A swap never takes effect on its own: it waits for the organizer to
    // approve it (Rule 32). The organizer is the one who must decide.
    db.prepare(
      "INSERT INTO swaps (hagbad_id, spot_a_id, spot_b_id, requested_by_user_id, confirm_user_id, status, created_at) VALUES (?, ?, ?, ?, ?, 'pending', ?)",
    ).run(h.id, a.id, b.id, user.id, h.organizer_id, Date.now());
    return { ok: true };
  },

  decideSwap(args) {
    const user = requireUser(args.token);
    const h = loadHagbad(intPos(args.hagbadId, "hagbad"));
    const sw = db
      .prepare("SELECT * FROM swaps WHERE id = ? AND hagbad_id = ?")
      .get(intPos(args.swapId, "swap"), h.id);
    if (!sw || sw.status !== "pending") throw new Error("That swap is not waiting anymore.");
    const role = roleIn(h, user);
    if (role !== "organizer" && role !== "second") {
      throw new Error("Only the organizer can approve or decline a swap.");
    }
    if (!args.approve) {
      db.prepare("UPDATE swaps SET status = 'declined' WHERE id = ?").run(sw.id);
      return { ok: true };
    }
    const a = db.prepare("SELECT * FROM spots WHERE id = ?").get(sw.spot_a_id);
    const b = db.prepare("SELECT * FROM spots WHERE id = ?").get(sw.spot_b_id);
    if (!a || !b) throw new Error("Those spots were not found.");
    db.prepare("UPDATE spots SET position = ? WHERE id = ?").run(b.position, a.id);
    db.prepare("UPDATE spots SET position = ? WHERE id = ?").run(a.position, b.id);
    syncFutureReceivers(h.id);
    db.prepare("UPDATE swaps SET status = 'done' WHERE id = ?").run(sw.id);
    return { ok: true };
  },

  moveSpot(args) {
    const user = requireUser(args.token);
    const h = loadHagbad(intPos(args.hagbadId, "hagbad"));
    const role = roleIn(h, user);
    if (role !== "organizer" && role !== "second") {
      throw new Error("Only the organizer can change the order members collect in.");
    }
    if (h.status !== "active") throw new Error("This hagbad has finished.");
    if (args.direction !== "up" && args.direction !== "down") throw new Error("Invalid direction.");
    const spots = q.spotsOf.all(h.id);
    const spot = spots.find((s) => s.id === args.spotId);
    if (!spot) throw new Error("That spot was not found.");
    const neighbor =
      args.direction === "up"
        ? spots.find((s) => s.position === spot.position - 1)
        : spots.find((s) => s.position === spot.position + 1);
    if (!neighbor) throw new Error("That spot cannot move that way — it is at the end of the order.");
    db.prepare("UPDATE spots SET position = ? WHERE id = ?").run(neighbor.position, spot.id);
    db.prepare("UPDATE spots SET position = ? WHERE id = ?").run(spot.position, neighbor.id);
    syncFutureReceivers(h.id);
    return { ok: true };
  },

  requestDate(args) {
    const user = requireUser(args.token);
    const h = loadHagbad(intPos(args.hagbadId, "hagbad"));
    const role = roleIn(h, user);
    if (role === "public") throw new Error("You are not part of this hagbad.");
    if (!DATE_RE.test(args.requestedDate || "")) throw new Error("Invalid date.");
    const reason = str(args.reason ?? "", 200, "reason").trim();
    const spot = db
      .prepare("SELECT * FROM spots WHERE id = ? AND hagbad_id = ?")
      .get(intPos(args.spotId, "spot"), h.id);
    if (!spot) throw new Error("That spot was not found.");
    db.prepare(
      "INSERT INTO date_requests (hagbad_id, spot_id, requested_date, reason, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)",
    ).run(h.id, spot.id, args.requestedDate, reason, Date.now());
    return { ok: true };
  },

  decideDateRequest(args) {
    const user = requireUser(args.token);
    const h = loadHagbad(intPos(args.hagbadId, "hagbad"));
    const role = roleIn(h, user);
    if (role !== "organizer" && role !== "second") throw new Error("Only the organizer decides date requests.");
    if (user.pkg !== "full") throw new Error("Date requests are part of the Full package.");
    const req = db
      .prepare("SELECT * FROM date_requests WHERE id = ? AND hagbad_id = ?")
      .get(intPos(args.requestId, "request"), h.id);
    if (!req || req.status !== "pending") throw new Error("That request is not waiting anymore.");
    if (!args.approve) {
      db.prepare("UPDATE date_requests SET status = 'declined' WHERE id = ?").run(req.id);
      return { ok: true };
    }
    const rounds = q.roundsOf.all(h.id);
    const open = rounds.filter((r) => !r.completed);
    if (open.length === 0) throw new Error("No rounds are left to move.");
    const target = open.reduce((best, r) =>
      Math.abs(new Date(r.due_date).getTime() - new Date(req.requested_date).getTime()) <
      Math.abs(new Date(best.due_date).getTime() - new Date(req.requested_date).getTime())
        ? r
        : best,
    );
    const spots = q.spotsOf.all(h.id);
    const asker = spots.find((s) => s.id === req.spot_id);
    const holder = spots.find((s) => s.id === target.receiver_spot_id);
    if (!asker || !holder) throw new Error("Those spots were not found.");
    if (asker.id !== holder.id) {
      db.prepare("UPDATE spots SET position = ? WHERE id = ?").run(holder.position, asker.id);
      db.prepare("UPDATE spots SET position = ? WHERE id = ?").run(asker.position, holder.id);
      syncFutureReceivers(h.id);
    }
    db.prepare("UPDATE date_requests SET status = 'approved' WHERE id = ?").run(req.id);
    return { ok: true };
  },

  setSecondOrganizer(args) {
    const user = requireUser(args.token);
    const h = loadHagbad(intPos(args.hagbadId, "hagbad"));
    if (h.organizer_id !== user.id) throw new Error("Only the organizer names a second organizer.");
    if (user.pkg !== "full") throw new Error("A second organizer is part of the Full package.");
    const email = str(args.email, 200, "email").trim().toLowerCase();
    if (!EMAIL_RE.test(email)) throw new Error("That email does not look right.");
    const second = q.userByEmail.get(email);
    if (!second) throw new Error("No account uses that email yet. They sign up first, then you add them.");
    if (second.id === user.id) throw new Error("You are already the organizer.");
    db.prepare("UPDATE hagbads SET second_organizer_id = ? WHERE id = ?").run(second.id, h.id);
    return { ok: true };
  },

  handover(args) {
    const user = requireUser(args.token);
    const h = loadHagbad(intPos(args.hagbadId, "hagbad"));
    if (h.second_organizer_id !== user.id) throw new Error("Only the named second organizer can take over.");
    db.prepare("UPDATE hagbads SET organizer_id = ?, second_organizer_id = ? WHERE id = ?")
      .run(user.id, h.organizer_id, h.id);
    return { ok: true };
  },

  setListed(args) {
    const user = requireUser(args.token);
    const h = loadHagbad(intPos(args.hagbadId, "hagbad"));
    if (h.organizer_id !== user.id && h.second_organizer_id !== user.id) {
      throw new Error("Only the organizer changes the board listing.");
    }
    const listed = !!args.listed;
    if (listed && user.pkg !== "full") {
      throw new Error("Listing a hagbad on the board is part of the Full package.");
    }
    db.prepare("UPDATE hagbads SET listed = ?, requires_good_standing = ? WHERE id = ?")
      .run(listed ? 1 : 0, args.requiresGoodStanding ? 1 : 0, h.id);
    return { ok: true };
  },

  joinHagbad(args) {
    const user = requireUser(args.token);
    if (user.pkg !== "full") throw new Error("Joining a hagbad from the board is part of the Full package.");
    const h = loadHagbad(intPos(args.hagbadId, "hagbad"));
    if (!h.listed || h.status !== "active") throw new Error("This hagbad is not open for joining.");
    if (h.organizer_id === user.id) throw new Error("This is your own hagbad.");
    if (h.requires_good_standing) {
      const record = honestyFor(user.display_name, user.email);
      if (!record.goodStanding) {
        throw new Error("This hagbad asks for members in good standing (2 cleanly finished hagbads).");
      }
    }
    const spots = q.spotsOf.all(h.id);
    if (spots.some((s) => s.holder_user_id === user.id)) throw new Error("You are already in this hagbad.");
    const open = spots.find((s) => s.holder_name.trim() === "");
    if (!open) throw new Error("No spots are open in this hagbad anymore.");
    db.prepare("UPDATE spots SET holder_name = ?, holder_email = ?, holder_user_id = ? WHERE id = ?")
      .run(user.display_name, user.email, user.id, open.id);
    return { ok: true };
  },

  getFinalReport(args) {
    const user = requireUser(args.token);
    const h = loadHagbad(intPos(args.hagbadId, "hagbad"));
    const role = roleIn(h, user);
    if (role !== "organizer" && role !== "second") throw new Error("Only the organizer ends a hagbad.");
    const spots = q.spotsOf.all(h.id);
    const spotById = new Map(spots.map((s) => [s.id, s]));
    const rounds = q.roundsOf.all(h.id);
    const payments = db.prepare("SELECT * FROM payments WHERE hagbad_id = ?").all(h.id);
    const swapRows = db
      .prepare("SELECT * FROM swaps WHERE hagbad_id = ? AND status = 'done'")
      .all(h.id);
    const money = (n) => `${h.currency} ${n.toLocaleString("en-CA", { maximumFractionDigits: 2 })}`;
    const lines = [
      "Hagbad — Final Report",
      `Each person paid: ${money(h.contribution)} · Pot each round: ${money(h.contribution * h.spots_count)}`,
      `Rounds finished: ${rounds.filter((r) => r.completed).length} of ${h.spots_count}`,
      "",
      "Who received:",
      ...rounds.map(
        (r) =>
          `- Round ${r.roundNumber} (${r.due_date}): ${(spotById.get(r.receiver_spot_id) || {}).holder_name || "Open spot"}${r.completed ? "" : " — not finished"}`,
      ),
      "",
      "How each person did:",
      ...spots.map((s) => {
        const mine = payments.filter((p) => p.spot_id === s.id);
        const issues =
          !!s.left_early ||
          mine.some((p) => !p.paid || p.late || p.covered_by_spot_id) ||
          mine.length === 0;
        const covers = mine.filter((p) => p.covered_by_spot_id).length;
        return `- ${s.holder_name || "Open spot"}: ${issues ? "had issues" : "paid in full"}${covers ? ` (covered ${covers} time${covers > 1 ? "s" : ""})` : ""}${s.left_early ? " (left early)" : ""}`;
      }),
      "",
      `Covers: ${payments.filter((p) => p.covered_by_spot_id).length} · Swaps: ${swapRows.length}`,
      `Hagbad record score: ${h.score} of 900`,
    ];
    return { report: lines.join("\n") };
  },

  endHagbad(args) {
    const user = requireUser(args.token);
    const h = loadHagbad(intPos(args.hagbadId, "hagbad"));
    const role = roleIn(h, user);
    if (role !== "organizer" && role !== "second") throw new Error("Only the organizer ends a hagbad.");
    if (h.status !== "active") throw new Error("This hagbad has already finished.");
    const spots = q.spotsOf.all(h.id);
    const payments = db.prepare("SELECT * FROM payments WHERE hagbad_id = ?").all(h.id);
    let anyIssues = false;
    for (const s of spots) {
      if (!s.holder_name.trim()) continue;
      const mine = payments.filter((p) => p.spot_id === s.id);
      const issues =
        !!s.left_early || mine.length === 0 || mine.some((p) => !p.paid || p.late || p.covered_by_spot_id);
      if (issues) anyIssues = true;
      const key = honestyKey(s.holder_name, s.holder_email);
      const existing = q.honestyByKey.get(key);
      if (existing) {
        db.prepare(
          "UPDATE honesty SET name = ?, score = ?, finished_clean = ?, finished_with_issues = ?, updated_at = ? WHERE id = ?",
        ).run(
          s.holder_name,
          clampScore(existing.score + (issues ? -120 : 40)),
          existing.finished_clean + (issues ? 0 : 1),
          existing.finished_with_issues + (issues ? 1 : 0),
          Date.now(),
          existing.id,
        );
      } else {
        db.prepare(
          "INSERT INTO honesty (key, name, email, score, finished_clean, finished_with_issues, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        ).run(
          key,
          s.holder_name,
          s.holder_email,
          clampScore(600 + (issues ? -120 : 40)),
          issues ? 0 : 1,
          issues ? 1 : 0,
          Date.now(),
        );
      }
    }
    const finishedClean = !anyIssues;
    db.prepare("UPDATE hagbads SET status = 'finished', finished_at = ?, final_score = ?, finished_clean = ? WHERE id = ?")
      .run(Date.now(), h.score, finishedClean ? 1 : 0, h.id);
    // Rule 0b: the circle's details are deleted; honesty records and the
    // hagbad's final score are all that survive.
    db.prepare("DELETE FROM payments WHERE hagbad_id = ?").run(h.id);
    db.prepare("DELETE FROM rounds WHERE hagbad_id = ?").run(h.id);
    db.prepare("DELETE FROM swaps WHERE hagbad_id = ?").run(h.id);
    db.prepare("DELETE FROM date_requests WHERE hagbad_id = ?").run(h.id);
    db.prepare("DELETE FROM spots WHERE hagbad_id = ?").run(h.id);
    return { ok: true, finalScore: h.score, finishedClean };
  },
};

// ---------- HTTP plumbing ----------

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".webp": "image/webp",
  ".png": "image/png",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 1_000_000) {
        reject(new Error("Request too large."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/health" && req.method === "GET") {
      // Public, no auth, no sensitive data — for uptime monitors and
      // for the watchdog's own self-request.
      const health = healthStatus();
      return sendJson(res, health.ok ? 200 : 503, health);
    }
    if (url.pathname.startsWith("/api/")) {
      if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed." });
      const action = decodeURIComponent(url.pathname.slice("/api/".length));
      const fn = Actions[action];
      if (!fn) return sendJson(res, 404, { error: "Unknown action." });
      let args = {};
      const raw = await readBody(req);
      if (raw.trim()) {
        try {
          args = JSON.parse(raw);
        } catch {
          return sendJson(res, 400, { error: "Invalid JSON." });
        }
      }
      // Also accept a Bearer token for API clients; the web client sends
      // the token in the JSON body, like the original app.
      const auth = req.headers.authorization || "";
      if (!args.token && auth.startsWith("Bearer ")) args.token = auth.slice(7);
      try {
        const result = fn(args);
        return sendJson(res, 200, result);
      } catch (err) {
        return sendJson(res, 400, { error: err.message || "Something went wrong. Please try again." });
      }
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405);
      return res.end();
    }
    let rel = url.pathname === "/" ? "/index.html" : url.pathname;
    rel = decodeURIComponent(rel);
    const filePath = path.join(PUBLIC_DIR, rel);
    if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      // SPA fallback: unknown paths get the app shell.
      const index = path.join(PUBLIC_DIR, "index.html");
      res.writeHead(200, { "Content-Type": MIME[".html"] });
      return res.end(req.method === "HEAD" ? undefined : fs.readFileSync(index));
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
    return res.end(req.method === "HEAD" ? undefined : fs.readFileSync(filePath));
  } catch (err) {
    return sendJson(res, 500, { error: "Something went wrong. Please try again." });
  }
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`Hagbad Calculator listening on port ${PORT} (db: ${DB_PATH})`);
  });
  // Watchdog: check (and fix) every minute. The timer is unref'd so it
  // never keeps the process alive on its own.
  const watchdogTimer = setInterval(() => {
    runChecks().catch(() => {});
  }, 60 * 1000);
  watchdogTimer.unref();
}

module.exports = {
  server,
  watchdog,
  healthStatus,
  logHealth,
  createBackup,
  backupInfo,
  getDb: () => db,
};
