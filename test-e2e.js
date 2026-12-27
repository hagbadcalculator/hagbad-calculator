// End-to-end API verification for the standalone Hagbad Calculator.
// Starts the server on a test port with a throwaway DB, then proves:
// sign-up, sign-in, wrong-password refusal, hagbad creation, payment
// marking with a rising collected total, close-round refusal, swaps with
// organizer approval, the Simplified 12-month cap, the public board
// (facts only), the organizers-only honesty boundary, the self-check
// watchdog, and the automatic daily database backups.
"use strict";
const { spawn } = require("node:child_process");
const fs = require("node:fs");

const PORT = 3211;
const DB = "/tmp/hagbad-e2e.db";
const BASE = `http://localhost:${PORT}`;
let failures = 0;

function check(name, cond, extra = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
  if (!cond) failures++;
}

async function api(action, args = {}) {
  const res = await fetch(`${BASE}/api/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function main() {
  fs.rmSync(DB, { force: true });
  const server = spawn("node", ["server.js"], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), HAGBAD_DB: DB },
    stdio: "pipe",
  });
  await new Promise((resolve) => {
    server.stdout.on("data", (d) => String(d).includes("listening") && resolve());
    setTimeout(resolve, 4000);
  });

  try {
    // --- accounts ---
    const org = await api("signUp", { email: "org@example.com", password: "password-1", displayName: "Organizer One" });
    check("sign-up organizer", org.status === 200 && !!org.data.token);
    const orgT = org.data.token;

    const amina = await api("signUp", { email: "amina@example.com", password: "password-2", displayName: "Amina" });
    check("sign-up member Amina", amina.status === 200 && !!amina.data.token);
    let aminaT = amina.data.token;

    const dup = await api("signUp", { email: "amina@example.com", password: "password-9", displayName: "Copy" });
    check("duplicate email refused", dup.status === 400);

    const good = await api("signIn", { email: "amina@example.com", password: "password-2" });
    check("sign-in with correct password", good.status === 200 && !!good.data.token);
    // Rule 33: one device at a time — the new sign-in kills the first session.
    const stale = await api("getMe", { token: aminaT });
    check("second sign-in kills the first session (one device at a time)", stale.status === 200 && stale.data.user === null);
    const fresh = await api("getMe", { token: good.data.token });
    check("the newest session stays signed in", fresh.status === 200 && !!fresh.data.user && fresh.data.user.email === "amina@example.com");
    aminaT = good.data.token;
    const bad = await api("signIn", { email: "amina@example.com", password: "wrong-password" });
    check("sign-in with WRONG password refused", bad.status === 400 && /not right/.test(bad.data.error || ""), bad.data.error || "");

    const pkg = await api("choosePackage", { token: orgT, pkg: "full" });
    check("organizer chooses Full (free month starts)", pkg.status === 200 && pkg.data.user.pkg === "full" && !!pkg.data.user.freeUntil);
    await api("choosePackage", { token: aminaT, pkg: "full" });

    // --- create a hagbad through the API ---
    const created = await api("createHagbad", {
      token: orgT,
      contribution: 100,
      spotsCount: 4,
      frequency: "monthly",
      currency: "USD",
      converterEnabled: false,
      converterRate: null,
      converterToCurrency: null,
      startDate: "2027-01-10",
      roundDates: ["2027-01-10", "2027-02-15", "2027-03-20", "2027-05-01"],
      spots: [
        { name: "Amina", email: "amina@example.com", isGroup: false },
        { name: "Bilal", email: "", isGroup: false },
        { name: "Cawo", email: "", isGroup: true },
        { name: "", email: "", isGroup: false },
      ],
      agreement: [true, true, true, true, true],
      listed: true,
      requiresGoodStanding: false,
    });
    check("create hagbad (4 spots x USD 100, one group spot, listed)", created.status === 200 && created.data.hagbadId > 0, JSON.stringify(created.data));
    const hid = created.data.hagbadId;

    // --- board shows facts only ---
    const board = await api("getBoard", {});
    const listing = (board.data.listings || []).find((l) => l.id === hid);
    check("board lists the hagbad with 1 open spot", !!listing && listing.openSpots === 1 && listing.pot === 400);
    check("board payload contains NO member names", !JSON.stringify(board.data).includes("Amina") && !JSON.stringify(board.data).includes("Bilal"));

    // --- round screen state ---
    let view = await api("getHagbad", { token: orgT, hagbadId: hid });
    check("getHagbad as organizer", view.status === 200);
    const spots = view.data.spots;
    const collectedOf = (v) => v.data.payments.filter((p) => p.paid).length * 100;
    check("collected starts at 0", collectedOf(view) === 0, view.data.summaryText.split("\n")[4] || "");
    check("organizer-chosen dates kept", view.data.rounds.map((r) => r.dueDate).join(",") === "2027-01-10,2027-02-15,2027-03-20,2027-05-01");
    check("round 1 receiver is spot 1 (Amina)", view.data.rounds[0].receiverName === "Amina");
    check("organizer (Full) sees member honesty list", Array.isArray(view.data.memberHonesty) && view.data.memberHonesty.length === 3);

    // --- mark payments; collected rises ---
    const aminaSpot = spots.find((s) => s.holderName === "Amina");
    const bilalSpot = spots.find((s) => s.holderName === "Bilal");
    const cawoSpot = spots.find((s) => s.holderName === "Cawo");
    const openSpot = spots.find((s) => s.holderName === "");

    let r = await api("markPaid", { token: orgT, hagbadId: hid, spotId: aminaSpot.id, paid: true, late: false, coveredBySpotId: null });
    check("mark Amina paid", r.status === 200);
    view = await api("getHagbad", { token: orgT, hagbadId: hid });
    check("collected rises to USD 100 after 1 payment", collectedOf(view) === 100, view.data.summaryText.split("\n")[4] || "");

    r = await api("markPaid", { token: orgT, hagbadId: hid, spotId: cawoSpot.id, paid: true, late: false, coveredBySpotId: bilalSpot.id });
    check("mark Cawo paid, covered by Bilal", r.status === 200);
    view = await api("getHagbad", { token: orgT, hagbadId: hid });
    const cawoPay = view.data.payments.find((p) => p.spotId === cawoSpot.id);
    check("collected rises to USD 200; cover recorded", collectedOf(view) === 200 && cawoPay.coveredByName === "Bilal");

    // --- close-round refuses until everyone paid ---
    r = await api("completeRound", { token: orgT, hagbadId: hid });
    check("close round REFUSED while 2 unpaid", r.status === 400 && /Everyone must be marked paid/.test(r.data.error || ""), r.data.error || "");
    await api("markPaid", { token: orgT, hagbadId: hid, spotId: bilalSpot.id, paid: true, late: true, coveredBySpotId: null });
    await api("markPaid", { token: orgT, hagbadId: hid, spotId: openSpot.id, paid: true, late: false, coveredBySpotId: null });
    view = await api("getHagbad", { token: orgT, hagbadId: hid });
    check("collected reaches full pot USD 400", collectedOf(view) === 400);
    r = await api("completeRound", { token: orgT, hagbadId: hid });
    check("close round succeeds when all paid", r.status === 200 && r.data.finished === false);
    view = await api("getHagbad", { token: orgT, hagbadId: hid });
    check("round 2 begins; receiver is Bilal", view.data.hagbad.currentRound === 2 && view.data.rounds[1].receiverName === "Bilal");
    check("hagbad score fell for late+cover (600-5 cover -5 late = 590, no clean bonus)", view.data.hagbad.score === 590, `score=${view.data.hagbad.score}`);

    // --- honesty boundary: member cannot read others' records ---
    const memberView = await api("getHagbad", { token: aminaT, hagbadId: hid });
    check("member Amina can open the hagbad", memberView.status === 200 && memberView.data.hagbad.role === "member");
    check("member gets NO member-honesty list (organizers-only)", Array.isArray(memberView.data.memberHonesty) && memberView.data.memberHonesty.length === 0);
    const meAmina = await api("getMe", { token: aminaT });
    check("member sees her OWN honesty record", meAmina.status === 200 && meAmina.data.honesty && meAmina.data.honesty.score === 600);
    const stranger = await api("signUp", { email: "stranger@example.com", password: "password-3", displayName: "Stranger" });
    const strangerView = await api("getHagbad", { token: stranger.data.token, hagbadId: hid });
    check("non-member cannot open the hagbad at all", strangerView.status === 400);
    const memberMark = await api("markPaid", { token: aminaT, hagbadId: hid, spotId: bilalSpot.id, paid: true, late: false, coveredBySpotId: null });
    check("member cannot mark payments (organizer only)", memberMark.status === 400);

    // --- swap needs organizer approval (Rule 32) ---
    r = await api("requestSwap", { token: aminaT, hagbadId: hid, spotAId: aminaSpot.id, spotBId: cawoSpot.id });
    check("member requests a swap", r.status === 200);
    view = await api("getHagbad", { token: orgT, hagbadId: hid });
    const swap = view.data.swaps[0];
    check("swap waits pending; order unchanged", swap && swap.status === "pending" && view.data.rounds[2].receiverName === "Cawo");
    r = await api("decideSwap", { token: aminaT, hagbadId: hid, swapId: swap.id, approve: true });
    check("member cannot approve her own swap", r.status === 400);
    r = await api("decideSwap", { token: orgT, hagbadId: hid, swapId: swap.id, approve: true });
    check("organizer approves the swap", r.status === 200);
    view = await api("getHagbad", { token: orgT, hagbadId: hid });
    check("after approval, round 3 receiver becomes Amina", view.data.rounds[2].receiverName === "Amina", view.data.rounds[2].receiverName);

    // --- Simplified 12-month cap (Rule 31) ---
    const simp = await api("signUp", { email: "simp@example.com", password: "password-4", displayName: "Simplified User" });
    await api("choosePackage", { token: simp.data.token, pkg: "simplified" });
    const spotsN = (n) => Array.from({ length: n }, (_, i) => ({ name: `P${i + 1}`, email: "", isGroup: false }));
    const tooLong = await api("createHagbad", {
      token: simp.data.token, contribution: 50, spotsCount: 13, frequency: "monthly", currency: "CAD",
      converterEnabled: false, converterRate: null, converterToCurrency: null,
      startDate: "2027-01-01", roundDates: null, spots: spotsN(13),
      agreement: [true, true, true, true, true], listed: false, requiresGoodStanding: false,
    });
    check("Simplified: 13 monthly spots REFUSED (>12 months)", tooLong.status === 400 && /12 months/.test(tooLong.data.error || ""), tooLong.data.error || "");
    const justRight = await api("createHagbad", {
      token: simp.data.token, contribution: 50, spotsCount: 12, frequency: "monthly", currency: "CAD",
      converterEnabled: false, converterRate: null, converterToCurrency: null,
      startDate: "2027-01-01", roundDates: null, spots: spotsN(12),
      agreement: [true, true, true, true, true], listed: false, requiresGoodStanding: false,
    });
    check("Simplified: 12 monthly spots accepted", justRight.status === 200);
    const groupOnSimp = await api("createHagbad", {
      token: simp.data.token, contribution: 50, spotsCount: 2, frequency: "monthly", currency: "CAD",
      converterEnabled: false, converterRate: null, converterToCurrency: null,
      startDate: "2027-01-01", roundDates: null,
      spots: [{ name: "Team", email: "", isGroup: true }, { name: "Solo", email: "", isGroup: false }],
      agreement: [true, true, true, true, true], listed: false, requiresGoodStanding: false,
    });
    check("Simplified: group (stacked) spot refused — Full feature", groupOnSimp.status === 400);

    // --- Rule 33: Simplified runs at most 1 ACTIVE hagbad ---
    const secondSimp = await api("createHagbad", {
      token: simp.data.token, contribution: 50, spotsCount: 2, frequency: "monthly", currency: "CAD",
      converterEnabled: false, converterRate: null, converterToCurrency: null,
      startDate: "2027-01-01", roundDates: null, spots: spotsN(2),
      agreement: [true, true, true, true, true], listed: false, requiresGoodStanding: false,
    });
    check("Simplified: 2nd active hagbad REFUSED (limit 1, names ending one or upgrading)", secondSimp.status === 400 && /1 hagbad at a time/.test(secondSimp.data.error || "") && /End a hagbad first/.test(secondSimp.data.error || ""), secondSimp.data.error || "");
    const endSimp = await api("endHagbad", { token: simp.data.token, hagbadId: justRight.data.hagbadId });
    check("Simplified: end the first hagbad", endSimp.status === 200);
    const afterEnd = await api("createHagbad", {
      token: simp.data.token, contribution: 50, spotsCount: 2, frequency: "monthly", currency: "CAD",
      converterEnabled: false, converterRate: null, converterToCurrency: null,
      startDate: "2027-01-01", roundDates: null, spots: spotsN(2),
      agreement: [true, true, true, true, true], listed: false, requiresGoodStanding: false,
    });
    check("Simplified: can create again once the first has ended (ended ones do not count)", afterEnd.status === 200 && afterEnd.data.hagbadId > 0, JSON.stringify(afterEnd.data));

    // --- Rule 33: Full runs at most 3 ACTIVE hagbads ---
    const full3 = await api("signUp", { email: "full3@example.com", password: "password-6", displayName: "Full Three" });
    await api("choosePackage", { token: full3.data.token, pkg: "full" });
    const mkSmall = (token) => api("createHagbad", {
      token, contribution: 25, spotsCount: 2, frequency: "monthly", currency: "USD",
      converterEnabled: false, converterRate: null, converterToCurrency: null,
      startDate: "2027-01-01", roundDates: null,
      spots: [{ name: "One", email: "", isGroup: false }, { name: "Two", email: "", isGroup: false }],
      agreement: [true, true, true, true, true], listed: false, requiresGoodStanding: false,
    });
    const f1 = await mkSmall(full3.data.token);
    const f2 = await mkSmall(full3.data.token);
    const f3 = await mkSmall(full3.data.token);
    check("Full: 3 active hagbads accepted", f1.status === 200 && f2.status === 200 && f3.status === 200);
    const f4 = await mkSmall(full3.data.token);
    check("Full: 4th active hagbad REFUSED (limit 3, names ending one first)", f4.status === 400 && /3 hagbads at a time/.test(f4.data.error || "") && /End a hagbad first/.test(f4.data.error || ""), f4.data.error || "");

    // --- Rule 33: free member account (no package) ---
    // The organizer names the member on a spot by email BEFORE the
    // member has an account; the free account must still match the spot.
    const org2 = await api("signUp", { email: "org2@example.com", password: "password-7", displayName: "Organizer Two" });
    await api("choosePackage", { token: org2.data.token, pkg: "full" });
    const memberHagbad = await api("createHagbad", {
      token: org2.data.token, contribution: 40, spotsCount: 2, frequency: "monthly", currency: "USD",
      converterEnabled: false, converterRate: null, converterToCurrency: null,
      startDate: "2027-01-05", roundDates: null,
      spots: [
        { name: "Free Member", email: "memberfree@example.com", isGroup: false },
        { name: "Partner", email: "", isGroup: false },
      ],
      agreement: [true, true, true, true, true], listed: false, requiresGoodStanding: false,
    });
    check("setup: organizer creates a hagbad naming a not-yet-registered member by email", memberHagbad.status === 200, JSON.stringify(memberHagbad.data));
    const free = await api("signUp", { email: "memberfree@example.com", password: "password-8", displayName: "Free Member" });
    check("free member signs up with NO package", free.status === 200 && free.data.user.pkg === "none");
    const freeDash = await api("getDashboard", { token: free.data.token });
    check(
      "free member's dashboard shows the hagbad they are a spot holder in",
      freeDash.status === 200 && (freeDash.data.memberOf || []).some((h) => h.id === memberHagbad.data.hagbadId),
      JSON.stringify((freeDash.data && freeDash.data.memberOf) || []),
    );
    const freeView = await api("getHagbad", { token: free.data.token, hagbadId: memberHagbad.data.hagbadId });
    check(
      "free member can open the hagbad: sees whose turn it is and what they have paid",
      freeView.status === 200 &&
        freeView.data.hagbad.role === "member" &&
        freeView.data.mySpotId > 0 &&
        Array.isArray(freeView.data.myPayments) &&
        freeView.data.myPayments.length === 1 &&
        freeView.data.rounds[0].receiverName === "Free Member",
    );
    check("free member gets NO member-honesty list (organizers-only boundary intact)", Array.isArray(freeView.data.memberHonesty) && freeView.data.memberHonesty.length === 0);
    const freeMe = await api("getMe", { token: free.data.token });
    check("free member sees their OWN honesty record", freeMe.status === 200 && freeMe.data.honesty && freeMe.data.honesty.score === 600);
    const freeCreate = await api("createHagbad", {
      token: free.data.token, contribution: 10, spotsCount: 2, frequency: "monthly", currency: "USD",
      converterEnabled: false, converterRate: null, converterToCurrency: null,
      startDate: "2027-01-01", roundDates: null,
      spots: [{ name: "A", email: "", isGroup: false }, { name: "B", email: "", isGroup: false }],
      agreement: [true, true, true, true, true], listed: false, requiresGoodStanding: false,
    });
    check("free member CANNOT create a hagbad (needs a package)", freeCreate.status === 400 && /package/i.test(freeCreate.data.error || ""), freeCreate.data.error || "");
    const freeJoin = await api("joinHagbad", { token: free.data.token, hagbadId: hid });
    check("free member CANNOT join an open hagbad from the board (needs a package)", freeJoin.status === 400 && /Full package/.test(freeJoin.data.error || ""), freeJoin.data.error || "");

    // --- join from the board (Full) ---
    const joiner = await api("signUp", { email: "joiner@example.com", password: "password-5", displayName: "Joiner" });
    await api("choosePackage", { token: joiner.data.token, pkg: "full" });
    r = await api("joinHagbad", { token: joiner.data.token, hagbadId: hid });
    check("Full user joins the open spot from the board", r.status === 200);
    view = await api("getHagbad", { token: orgT, hagbadId: hid });
    check("open spot now held by Joiner", view.data.spots.some((s) => s.holderName === "Joiner"));

    // --- final report + end: deletion with honesty kept (Rule 0b) ---
    const report = await api("getFinalReport", { token: orgT, hagbadId: hid });
    check("final report card generated", report.status === 200 && /Final Report/.test(report.data.report) && /Amina/.test(report.data.report));
    const ended = await api("endHagbad", { token: orgT, hagbadId: hid });
    check("end hagbad", ended.status === 200 && typeof ended.data.finalScore === "number");
    view = await api("getHagbad", { token: orgT, hagbadId: hid });
    check("after end: circle details deleted (no spots/rounds)", view.data.spots.length === 0 && view.data.rounds.length === 0);
    check("after end: hagbad final score kept", view.data.hagbad.status === "finished" && view.data.hagbad.finalScore === ended.data.finalScore);
    const meAfter = await api("getMe", { token: aminaT });
    const hon = meAfter.data.honesty;
    check("after end: Amina's honesty record survives (+40 or -120 applied)", hon && hon.finishedClean + hon.finishedWithIssues === 1 && hon.score !== 600, `score=${hon && hon.score} clean=${hon && hon.finishedClean} issues=${hon && hon.finishedWithIssues}`);

    // --- static files ---
    const home = await fetch(`${BASE}/`);
    const homeText = await home.text();
    check("GET / serves the app shell", home.status === 200 && homeText.includes("app.js"));
    const pot = await fetch(`${BASE}/assets/gold-pot.webp`);
    check("gold pot artwork served", pot.status === 200 && (pot.headers.get("content-type") || "").includes("webp"));
    const potEmpty = await fetch(`${BASE}/assets/gold-pot-empty.webp`);
    check("empty pot artwork served", potEmpty.status === 200);

    // --- Share button (v1.3.8) ---
    const shareAppJs = await (await fetch(`${BASE}/app.js`)).text();
    check("app.js wires the Share button (navigator.share + clipboard fallback)",
      shareAppJs.includes("async function shareApp()") && shareAppJs.includes("navigator.share") && shareAppJs.includes("navigator.clipboard"));
    const shareI18nJs = await (await fetch(`${BASE}/i18n.js`)).text();
    check("share wording present in EN/SO/AR",
      shareI18nJs.includes("Share this app") && shareI18nJs.includes("La wadaag app-kan") && shareI18nJs.includes("شارك هذا التطبيق"));

    // --- PWA manifest + home-screen icons (v1.2.1) ---
    const manifestRes = await fetch(`${BASE}/manifest.json`);
    const manifest = await manifestRes.json().catch(() => ({}));
    check(
      "GET /manifest.json returns the app manifest",
      manifestRes.status === 200 &&
        (manifestRes.headers.get("content-type") || "").includes("json") &&
        manifest.name === "Hagbad Calculator" &&
        manifest.short_name === "Hagbad" &&
        manifest.display === "standalone" &&
        manifest.start_url === "/" &&
        Array.isArray(manifest.icons) &&
        manifest.icons.length >= 3,
      JSON.stringify(manifest).slice(0, 200),
    );
    const iconPaths = ["/icons/icon-192.png", "/icons/icon-512.png", "/icons/icon-maskable-512.png", "/icons/apple-touch-icon.png"];
    for (const p of iconPaths) {
      const r = await fetch(`${BASE}${p}`);
      check(`GET ${p} served as PNG`, r.status === 200 && (r.headers.get("content-type") || "").includes("image/png"));
      await r.arrayBuffer();
    }
    check(
      "home page links the manifest and apple-touch-icon",
      homeText.includes('rel="manifest"') && homeText.includes("apple-touch-icon") && homeText.includes('name="theme-color"'),
    );

    // --- service worker: makes the app installable (v1.3.7) ---
    const swRes = await fetch(`${BASE}/sw.js`);
    const swText = await swRes.text();
    check(
      "GET /sw.js serves the service worker (installable app)",
      swRes.status === 200 &&
        (swRes.headers.get("content-type") || "").includes("javascript") &&
        swText.includes("hagbad-shell-") &&
        swText.includes('addEventListener("fetch"'),
      `status ${swRes.status}`,
    );
    check(
      "home page registers the service worker",
      homeText.includes("serviceWorker") && homeText.includes("/sw.js"),
    );

    // --- wrapped pot label (v1.3.0, Rule 30 redesign; amount straightened v1.3.5) ---
    const appJs = await (await fetch(`${BASE}/app.js`)).text();
    const css = await (await fetch(`${BASE}/styles.css`)).text();
    check(
      "pot label is the wrapped SVG band (curved shape, amount straight + level, sub-line curved), flat plaque gone",
      appJs.includes('class="pot-label"') &&
        appJs.includes("pot-label-shape") &&
        appJs.includes("<textPath") &&
        appJs.includes('class="pot-amount"') &&
        appJs.includes('d="M 296,912 L 1320,912"') &&
        !appJs.includes("pot-plaque") &&
        css.includes(".pot-label-shape") &&
        !css.includes(".pot-plaque"),
    );

    // --- self-check endpoint ---
    const healthRes = await fetch(`${BASE}/health`);
    const health = await healthRes.json().catch(() => ({}));
    check("GET /health returns ok:true on a healthy app", healthRes.status === 200 && health.ok === true && health.db === "ok", JSON.stringify(health));
    check(
      "/health carries time/uptime/version/incidents/backup fields and NO sensitive data",
      typeof health.time === "string" &&
        health.uptimeSeconds >= 0 &&
        health.version === "1.3.9" &&
        health.incidents24h === 0 &&
        typeof health.backups === "number" &&
        (health.lastBackup === null || typeof health.lastBackup === "string") &&
        !JSON.stringify(health).includes("example.com") &&
        !("email" in health) &&
        !("users" in health),
    );
  } finally {
    server.kill();
    fs.rmSync(DB, { force: true });
  }

  // --- watchdog: fresh init, forced check run, session prune, health_log,
  // --- and the automatic daily backup (create, validate, prune, report) ---
  // server.js is required in a child process (it only listens when run as
  // main), with its own fresh temp DB in its own temp folder: init must
  // create everything, a forced check run must pass, an expired session
  // must be pruned, the prune must land in health_log as a fix that
  // /health can see, and the backup routine must write a valid snapshot
  // into <data dir>/backups, keep at most 7, and show up in /health.
  const { execFileSync } = require("node:child_process");
  const pathMod = require("node:path");
  const WD_DIR = "/tmp/hagbad-wd-test";
  const WD_DB = pathMod.join(WD_DIR, "hagbad-watchdog.db");
  fs.rmSync(WD_DIR, { recursive: true, force: true });
  const wdScript = [
    "const app = require(" + JSON.stringify(pathMod.join(__dirname, "server.js")) + ");",
    "(async () => {",
    "  const out = {};",
    "  out.hasRunChecks = !!(app.watchdog && typeof app.watchdog.runChecks === 'function');",
    "  out.hasHealthStatus = typeof app.healthStatus === 'function';",
    "  out.hasCreateBackup = typeof app.createBackup === 'function';",
    "  const db = app.getDb();",
    "  const tables = db.prepare(\"SELECT name FROM sqlite_master WHERE type = 'table'\").all().map((r) => r.name);",
    "  out.initCreatedAll = ['users', 'sessions', 'hagbads', 'health_log'].every((t) => tables.includes(t));",
    "  db.prepare(\"INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES ('expired-token', 999, 0, 1)\").run();",
    "  const res = await app.watchdog.runChecks({ skipSelfRequest: true, forceHourly: true });",
    "  out.forcedRunOk = res.ok === true && res.checks.db === true && res.checks.dataDir === true && res.checks.integrity === true;",
    "  out.expiredPruned = db.prepare(\"SELECT COUNT(*) AS n FROM sessions WHERE token_hash = 'expired-token'\").get().n === 0;",
    "  const fix = db.prepare(\"SELECT * FROM health_log WHERE level = 'fix' AND kind = 'sessions-pruned' ORDER BY id DESC LIMIT 1\").get();",
    "  out.fixLogged = !!fix;",
    "  const h = app.healthStatus();",
    "  out.healthOk = h.ok === true && h.db === 'ok' && !!h.lastFix && h.lastFix.kind === 'sessions-pruned';",
    "  const fsx = require('node:fs');",
    "  const pathx = require('node:path');",
    "  const { DatabaseSync } = require('node:sqlite');",
    "  const bdir = pathx.join(pathx.dirname(process.env.HAGBAD_DB), 'backups');",
    "  const nameRe = /^hagbad-\\d{8}-\\d{6}\\.db$/;",
    "  const b2 = app.createBackup();",
    "  out.backupCreated = !!b2 && fsx.existsSync(b2) && pathx.dirname(b2) === bdir && nameRe.test(pathx.basename(b2));",
    "  let snapTables = [];",
    "  try { const snap = new DatabaseSync(b2, { readOnly: true }); snapTables = snap.prepare(\"SELECT name FROM sqlite_master WHERE type = 'table'\").all().map((r) => r.name); snap.close(); } catch {}",
    "  out.backupValid = ['users', 'hagbads', 'health_log'].every((t) => snapTables.includes(t));",
    "  out.backupLogged = !!db.prepare(\"SELECT * FROM health_log WHERE level = 'fix' AND kind = 'backup-created' ORDER BY id DESC LIMIT 1\").get();",
    "  const realOnes = new Set(fsx.readdirSync(bdir).filter((n) => nameRe.test(n)));",
    "  for (let i = 0; i < 8; i++) { const fp = pathx.join(bdir, 'hagbad-20000101-00000' + i + '.db'); fsx.writeFileSync(fp, 'not a database'); const old = new Date(2000, 0, 1, 0, 0, i); fsx.utimesSync(fp, old, old); }",
    "  const b3 = app.createBackup();",
    "  if (b3) realOnes.add(pathx.basename(b3));",
    "  const kept = fsx.readdirSync(bdir).filter((n) => nameRe.test(n));",
    "  out.prunedTo7 = kept.length === 7 && [...realOnes].every((n) => kept.includes(n));",
    "  const h2 = app.healthStatus();",
    "  out.healthBackup = h2.version === '1.3.9' && h2.backups === 7 && typeof h2.lastBackup === 'string';",
    "  console.log(JSON.stringify(out));",
    "  process.exit(0);",
    "})().catch((e) => { console.error(e); process.exit(1); });",
  ].join("\n");
  let wd = null;
  try {
    const wdOut = execFileSync("node", ["-e", wdScript], {
      env: { ...process.env, PORT: "3299", HAGBAD_DB: WD_DB },
      encoding: "utf8",
      timeout: 60000,
    });
    wd = JSON.parse(wdOut.trim().split("\n").pop());
  } catch (e) {
    console.log("watchdog child process failed:", e.message);
  }
  check("watchdog functions exist (runChecks, healthStatus)", !!wd && wd.hasRunChecks === true && wd.hasHealthStatus === true);
  check("fresh temp DB: init created all tables incl. health_log", !!wd && wd.initCreatedAll === true);
  check("forced watchdog check run passes (db, data dir, integrity)", !!wd && wd.forcedRunOk === true, wd ? JSON.stringify(wd) : "no child output");
  check("expired session pruned by the watchdog", !!wd && wd.expiredPruned === true);
  check("health_log records the fix (sessions-pruned)", !!wd && wd.fixLogged === true);
  check("healthStatus shows the fix as lastFix and stays ok", !!wd && wd.healthOk === true);
  check("backup function exported (createBackup)", !!wd && wd.hasCreateBackup === true);
  check("backup file created in the backups folder with the dated name", !!wd && wd.backupCreated === true);
  check("backup file opens as a valid SQLite database with the app tables", !!wd && wd.backupValid === true);
  check("health_log records the backup (backup-created fix)", !!wd && wd.backupLogged === true);
  check("backup pruning keeps only the newest 7 (real backups survive)", !!wd && wd.prunedTo7 === true);
  check("healthStatus reports lastBackup, backups=7 and version 1.3.9", !!wd && wd.healthBackup === true);
  fs.rmSync(WD_DIR, { recursive: true, force: true });

  console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("TEST CRASHED:", e);
  process.exit(1);
});
