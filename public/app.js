// Hagbad Calculator — standalone web client.
// Plain words, big tap buttons, one thing at a time (Rule 27).
// Three languages throughout: English / Soomaali / Arabic (RTL).
"use strict";

const state = {
  token: localStorage.getItem("hagbad-token") || null,
  lang: localStorage.getItem("hagbad-lang") || "en",
  user: null,
  honesty: null,
  view: "loading", // loading | auth | packages | dashboard | setup | hagbad
  hagbadId: null,
  error: null,
  notice: null,
};

const t = () => DICT[state.lang] || DICT.en;
const app = () => document.getElementById("app");

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function money(currency, n) {
  return `${currency} ${Number(n).toLocaleString("en-CA", { maximumFractionDigits: 2 })}`;
}

async function api(action, args = {}) {
  const body = { ...args };
  if (state.token) body.token = state.token;
  const res = await fetch(`/api/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || t().errorGeneric);
  return data;
}

function setLang(lang) {
  state.lang = lang;
  localStorage.setItem("hagbad-lang", lang);
  render();
}

function langRow() {
  return `<div class="langrow">${LANGS.map(
    (l) =>
      `<button class="${state.lang === l.code ? "selected" : ""}" onclick="setLang('${l.code}')">${esc(l.label)}</button>`,
  ).join("")}</div>`;
}

function errorBox() {
  return state.error ? `<div class="error">${esc(state.error)}</div>` : "";
}
function noticeBox() {
  return state.notice ? `<div class="note">${esc(state.notice)}</div>` : "";
}

// ---------- clock-style count-up + filling gold pot (Rule 30) ----------
//
// The number starts at 0 and counts up like a clock; the gold inside the
// pot starts EMPTY and rises in step with the digits until, at the full
// pot amount, the pot is heaped full. The full-pot picture is laid over
// the empty pot under a mask whose edge travels the heap band (top
// 2%–41% of the frame) as the fill goes 0 → 1.
const potAnims = new Map();

function potDisplay(id, currency, contribution, spotsCount, value) {
  const full = contribution * spotsCount;
  // Rule 30 (Dec 27, 2026): the amount sits on a deep-green label that WRAPS
  // the pot — an SVG band whose top and bottom edges curve up at the sides,
  // sitting higher on the pot body, with the white sub-line following the
  // same curve on a text path. The AMOUNT runs STRAIGHT and level on a
  // horizontal text path (v1.3.1 fix: on the curve its digits sat crooked,
  // at slightly different heights/angles). The amount textPath carries
  // class "pot-amount" so animatePots() can keep counting it up exactly as
  // before; the amount itself always runs LTR.
  return `
  <div class="pot-display" data-pot="${id}" data-value="${value}" data-full="${full}">
    <img class="base" src="/assets/gold-pot-empty.webp" alt="">
    <img class="fill" src="/assets/gold-pot.webp" alt="" aria-hidden="true">
    <svg class="pot-label" viewBox="0 0 1616 1520" aria-hidden="true" focusable="false">
      <defs>
        <path id="pot-amt-${id}" d="M 296,912 L 1320,912" fill="none"></path>
        <path id="pot-sub-${id}" d="M 326,936 Q 808,1044 1290,936" fill="none"></path>
      </defs>
      <path class="pot-label-shape" d="M 282,716 Q 808,824 1334,716 Q 1364,718 1364,748 L 1364,936 Q 1364,966 1334,968 Q 808,1076 282,968 Q 252,966 252,936 L 252,748 Q 252,718 282,716 Z"></path>
      <text class="pot-amount-txt" dir="ltr"><textPath class="pot-amount" href="#pot-amt-${id}" startOffset="50%" text-anchor="middle">${money(currency, 0)}</textPath></text>
      <text class="pot-sub-txt"><textPath class="pot-sub" href="#pot-sub-${id}" startOffset="50%" text-anchor="middle"><tspan class="pot-sub-num">${spotsCount} × ${money(currency, contribution)}</tspan> ${esc(t().eachRound)}</textPath></text>
    </svg>
  </div>`;
}

function animatePots() {
  document.querySelectorAll(".pot-display").forEach((box) => {
    const id = box.getAttribute("data-pot");
    const target = Number(box.getAttribute("data-value"));
    const full = Number(box.getAttribute("data-full"));
    const amountEl = box.querySelector(".pot-amount");
    const fillImg = box.querySelector("img.fill");
    const currency = amountEl.textContent.split(" ")[0];
    const prev = potAnims.get(id);
    if (prev) cancelAnimationFrame(prev.raf), clearTimeout(prev.timer);
    const from = prev ? prev.current : 0;
    const draw = (shown) => {
      const display = shown === target ? target : Math.round(shown);
      amountEl.textContent = money(currency, display);
      const fill = full > 0 ? Math.min(1, Math.max(0, shown / full)) : target > 0 ? 1 : 0;
      const edge = 41 - 39 * fill;
      const mask = `linear-gradient(to bottom, transparent ${Math.max(0, edge - 1.5)}%, black ${edge + 1.5}%)`;
      fillImg.style.webkitMaskImage = mask;
      fillImg.style.maskImage = mask;
    };
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches || from === target) {
      potAnims.set(id, { current: target, raf: 0, timer: 0 });
      draw(target);
      return;
    }
    const duration = 1200;
    const start = performance.now();
    const entry = { current: from, raf: 0, timer: 0 };
    potAnims.set(id, entry);
    const finish = () => {
      entry.current = target;
      draw(target);
    };
    const tick = () => {
      const p = Math.min(1, Math.max(0, (performance.now() - start) / duration));
      if (p >= 1) return finish();
      const eased = 1 - Math.pow(1 - p, 3);
      entry.current = from + (target - from) * eased;
      draw(entry.current);
      entry.raf = requestAnimationFrame(tick);
    };
    entry.raf = requestAnimationFrame(tick);
    entry.timer = setTimeout(finish, duration + 100);
  });
}

async function copyText(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
    if (btn) {
      const old = btn.textContent;
      btn.textContent = t().copied;
      setTimeout(() => (btn.textContent = old), 1600);
    }
  } catch {
    /* clipboard unavailable — the text stays on screen to copy by hand */
  }
}

// ---------- header ----------

function header() {
  const d = t();
  let right = "";
  if (state.user) {
    right = `<button onclick="signOut()">${esc(d.signOut)}</button>`;
  }
  return `
    <div class="center">
      <h1>${esc(d.appName)}</h1>
      <p class="dim">${esc(d.tagline)}</p>
      ${langRow()}
      ${right}
    </div>
    <div class="note">${esc(d.noMoney)}</div>
    ${errorBox()}${noticeBox()}`;
}

// ---------- auth ----------

let authMode = "signin"; // signin | signup


function shareCard() {
  const d = t();
  return `<div class="card"><button class="gold big" onclick="shareApp()">${esc(d.shareApp)}</button><p class="dim small" id="share-msg"></p></div>`;
}

async function shareApp() {
  const d = t();
  const url = "https://hagbadcalculator.com";
  if (navigator.share) {
    try { await navigator.share({ title: "Hagbad Calculator", text: d.shareText, url }); } catch (e) { /* user closed the share sheet */ }
    return;
  }
  const el = document.getElementById("share-msg");
  try {
    await navigator.clipboard.writeText(d.shareText + " " + url);
    if (el) el.textContent = d.linkCopied;
  } catch (e) {
    if (el) el.textContent = url;
  }
}

function renderAuth(board) {
  const d = t();
  const form =
    authMode === "signin"
      ? `
      <label>${esc(d.email)}</label>
      <input id="auth-email" type="email" autocomplete="email">
      <label>${esc(d.password)}</label>
      <input id="auth-password" type="password" autocomplete="current-password">
      <button class="primary big" onclick="doSignIn()">${esc(d.signIn)}</button>
      <button class="big" onclick="authMode='signup';render()">${esc(d.noAccountYet)}</button>
      <p class="note">${esc(d.shareWarning)}</p>`
      : `
      <label>${esc(d.yourName)}</label>
      <input id="auth-name" type="text" autocomplete="name">
      <label>${esc(d.email)}</label>
      <input id="auth-email" type="email" autocomplete="email">
      <label>${esc(d.password)}</label>
      <input id="auth-password" type="password" autocomplete="new-password">
      <p class="dim small">${esc(d.passwordHint)}</p>
      <button class="primary big" onclick="doSignUp(false)">${esc(d.createAccount)}</button>
      <p class="dim">${esc(d.freeMemberOffer)}</p>
      <button class="big" onclick="doSignUp(true)">${esc(d.createFreeMember)}</button>
      <button class="big" onclick="authMode='signin';render()">${esc(d.haveAccount)}</button>`;
  app().innerHTML = header() + `<div class="card">${form}</div>` + shareCard() + boardHtml(board);
}

async function doSignIn() {
  state.error = null;
  try {
    const { token, user } = await api("signIn", {
      email: document.getElementById("auth-email").value,
      password: document.getElementById("auth-password").value,
    });
    state.token = token;
    localStorage.setItem("hagbad-token", token);
    state.user = user;
    // Free member accounts (no package) land on the dashboard, where
    // their hagbads and their own honesty record live (Rule 33).
    state.view = "dashboard";
  } catch (e) {
    state.error = e.message;
  }
  render();
}

async function doSignUp(asMember) {
  state.error = null;
  try {
    const { token, user } = await api("signUp", {
      displayName: document.getElementById("auth-name").value,
      email: document.getElementById("auth-email").value,
      password: document.getElementById("auth-password").value,
    });
    state.token = token;
    localStorage.setItem("hagbad-token", token);
    state.user = user;
    // The free member path skips the packages screen entirely; the
    // organizer path goes there to choose a package.
    state.view = asMember ? "dashboard" : "packages";
  } catch (e) {
    state.error = e.message;
  }
  render();
}

async function signOut() {
  try {
    await api("signOut", {});
  } catch {
    /* the local sign-out below is what matters */
  }
  state.token = null;
  state.user = null;
  state.honesty = null;
  localStorage.removeItem("hagbad-token");
  state.view = "auth";
  state.error = null;
  state.notice = null;
  render();
}

// ---------- board (public: hagbad-level facts only) ----------

function boardHtml(board) {
  const d = t();
  if (!board) return "";
  const items = board.listings
    .map((h) => {
      let joinBtn;
      if (!state.user) joinBtn = `<p class="dim">${esc(d.joinNeedsSignIn)}</p>`;
      else if (state.user.pkg !== "full") joinBtn = `<p class="dim">${esc(d.joinNeedsFull)}</p>`;
      else joinBtn = `<button class="primary" onclick="joinHagbad(${h.id})">${esc(d.join)}</button>`;
      return `
      <div class="card">
        <p><strong>${money(h.currency, h.contribution)}</strong> ${esc(d.eachPays)} · ${esc(d.pot)}: <strong>${money(h.currency, h.pot)}</strong></p>
        <p>${esc(freqWord(h.frequency))} · ${h.openSpots} ${esc(d.spotsOpen)}</p>
        ${h.organizerSuccessRate !== null ? `<p class="dim small">${esc(d.organizerRate)}: ${h.organizerSuccessRate}%</p>` : ""}
        ${h.requiresGoodStanding ? `<p><span class="chip">${esc(d.goodStandingNeeded)}</span></p>` : ""}
        ${joinBtn}
      </div>`;
    })
    .join("");
  return `<h2>${esc(d.board)}</h2><p class="dim">${esc(d.boardNote)}</p>${items || `<p class="dim">${esc(d.boardEmpty)}</p>`}`;
}

function freqWord(f) {
  const d = t();
  return f === "weekly" ? d.weekly : f === "biweekly" ? d.biweekly : d.monthly;
}

async function joinHagbad(id) {
  state.error = null;
  state.notice = null;
  try {
    await api("joinHagbad", { hagbadId: id });
    state.view = "dashboard";
  } catch (e) {
    state.error = e.message;
  }
  render();
}

// ---------- packages ----------

function renderPackages() {
  const d = t();
  const u = state.user;
  const pkgCard = (pkg, name, price, features) => `
    <div class="card">
      <h3>${esc(name)} — $${price} USD${esc(d.perMonth)}</h3>
      <p><span class="chip">${esc(d.freeMonth)}</span></p>
      <ul class="plain">${features.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>
      ${
        u.pkg === pkg
          ? `<p><strong>${esc(d.currentPkg)}</strong></p>`
          : `<button class="primary big" onclick="choosePackage('${pkg}')">${esc(d.pickPkg)}</button>`
      }
    </div>`;
  app().innerHTML =
    header() +
    `<h2>${esc(d.choosePackage)}</h2>
     ${u.planStartedAt ? `<p class="dim">${esc(d.freeUntil)} ${esc(new Date(u.freeUntil).toLocaleDateString())} · ${esc(d.thenPrice)} $${u.pkg === "full" ? "13.87" : "6.94"} USD${esc(d.perMonth)}</p>` : ""}
     ${pkgCard("simplified", d.pkgSimplified, "6.94", [d.pkg1a, d.pkg1b, d.pkg1c, d.pkg1d, d.pkg1e])}
     ${pkgCard("full", d.pkgFull, "13.87", [d.pkg2a, d.pkg2b, d.pkg2c, d.pkg2d, d.pkg2e, d.pkg2f, d.pkg2g, d.pkg2h])}
     <p class="note">${esc(d.cycleCapNote)}</p>
     <p class="dim">${esc(d.cardNote)}</p>
     ${u.pkg !== "none" ? `<button class="big" onclick="state.view='dashboard';render()">${esc(d.back)}</button>` : `<button class="big" onclick="state.view='dashboard';render()">${esc(d.freeContinue)}</button>`}`;
}

async function choosePackage(pkg) {
  state.error = null;
  try {
    const { user } = await api("choosePackage", { pkg });
    state.user = user;
    state.view = "dashboard";
  } catch (e) {
    state.error = e.message;
  }
  render();
}

// ---------- dashboard ----------

function scoreWordText(score) {
  const words = { Excellent: 0, Good: 0, Fair: 0, "Needs care": 0, Poor: 0 };
  void words;
  const w = score >= 800 ? "Excellent" : score >= 700 ? "Good" : score >= 550 ? "Fair" : score >= 400 ? "Needs care" : "Poor";
  return (SCORE_WORDS[state.lang] || SCORE_WORDS.en)[w] || w;
}

function honestyCard(hon) {
  const d = t();
  if (!hon) return "";
  return `
  <div class="card">
    <h3>${esc(d.myHonesty)}</h3>
    <p class="scorebig" dir="ltr">${hon.score} <span class="small dim">${esc(d.of900)}</span></p>
    <p><strong>${esc(scoreWordText(hon.score))}</strong> · ${hon.goodStanding ? esc(d.goodStanding) : esc(d.notGoodStanding)}</p>
    <p>${esc(d.cleanFinishes)}: ${hon.finishedClean} · ${esc(d.withIssues)}: ${hon.finishedWithIssues}</p>
    <h3>${esc(d.howToImprove)}</h3>
    <ul class="plain"><li>${esc(d.improve1)}</li><li>${esc(d.improve2)}</li><li>${esc(d.improve3)}</li></ul>
    <p class="dim small">${esc(d.honestyNote)}</p>
  </div>`;
}

function hagbadCard(h) {
  const d = t();
  const statusWord =
    h.status === "finished" ? d.finished : h.currentRound >= h.spotsCount ? d.finishing : d.active;
  return `
  <div class="card">
    ${potDisplay(`card-${h.id}`, h.currency, h.contribution, h.spotsCount, h.status === "finished" ? h.pot : h.pot)}
    <p><strong>${money(h.currency, h.contribution)}</strong> ${esc(d.eachPays)} · ${esc(freqWord(h.frequency))}</p>
    <p>${esc(d.round)} ${h.currentRound} ${esc(d.of)} ${h.spotsCount} · <span class="chip">${esc(statusWord)}</span>
    ${h.listed ? ` · <span class="chip">${esc(d.lookingForMembers)}</span>` : ""}</p>
    ${state.user && state.user.pkg === "full" && h.status === "active" ? `<p class="dim">${esc(d.hagbadScore)}: ${h.score} ${esc(d.of900)}</p>` : ""}
    ${h.status === "finished" ? `<p>${h.finishedClean ? esc(d.finishedCleanLabel) : esc(d.finishedIssuesLabel)} · ${esc(d.finalScore)}: ${h.finalScore} ${esc(d.of900)}</p>` : ""}
    <button class="primary big" onclick="openHagbad(${h.id})">${esc(d.view)}</button>
  </div>`;
}

function renderDashboard(dash, board) {
  const d = t();
  const u = state.user;
  app().innerHTML =
    header() +
    `
    ${honestyCard(dash.honesty)}
    ${
      dash.successRate !== null
        ? `<div class="card"><h3>${esc(d.successRate)}</h3><p class="scorebig" dir="ltr">${dash.successRate}%</p><p class="dim">${dash.finishedCount} ${esc(d.finishedCount)}</p></div>`
        : ""
    }
    ${
      u.pkg === "none"
        ? `<div class="card"><p><strong>${esc(d.freeMember)}</strong></p><p class="dim">${esc(d.freeMemberNote)}</p></div>`
        : ""
    }
    <div class="card">
      <p><strong>${esc(d.currentPkg)}:</strong> ${u.pkg === "full" ? esc(d.pkgFull) : u.pkg === "simplified" ? esc(d.pkgSimplified) : esc(d.freeMember)}
      ${u.freeUntil ? ` · ${esc(d.freeUntil)} ${esc(new Date(u.freeUntil).toLocaleDateString())}` : ""}</p>
      <button onclick="state.view='packages';render()">${esc(d.choosePackage)}</button>
    </div>
    <button class="gold big" onclick="startSetup()">${esc(d.newHagbad)}</button>
    ${shareCard()}
    <h2>${esc(d.myHagbads)}</h2>
    ${dash.organized.length ? dash.organized.map(hagbadCard).join("") : `<p class="dim">${esc(d.noneYet)}</p>`}
    <h2>${esc(d.memberHagbads)}</h2>
    ${dash.memberOf.length ? dash.memberOf.map(hagbadCard).join("") : `<p class="dim">${esc(d.noneYet)}</p>`}
    ${boardHtml(board)}`;
  animatePots();
}

async function openHagbad(id) {
  state.hagbadId = id;
  state.view = "hagbad";
  state.error = null;
  state.notice = null;
  render();
}

// ---------- setup wizard (Rule 28: one question per screen) ----------

let wiz = null;

function startSetup() {
  if (state.user.pkg === "none") {
    // Creating a hagbad needs a package (Rule 33) — say so plainly,
    // then show the packages.
    state.error = t().packageNeeded;
    state.view = "packages";
    render();
    return;
  }
  wiz = {
    step: 0,
    amount: "",
    spotsCount: "",
    frequency: "monthly",
    spots: [], // {name, email, isGroup}
    currency: "CAD",
    converterEnabled: false,
    converterRate: "",
    converterToCurrency: "USD",
    startDate: new Date().toISOString().slice(0, 10),
    roundDates: [],
    listed: false,
    requiresGoodStanding: false,
    agreement: [true, true, true, true, true],
  };
  state.view = "setup";
  state.error = null;
  render();
}

function wizSteps() {
  // amount → spots → often → who → currency → converter (Full only) →
  // start/dates/order → agreement
  return state.user.pkg === "full"
    ? ["amount", "spots", "often", "who", "currency", "converter", "start", "agree"]
    : ["amount", "spots", "often", "who", "currency", "start", "agree"];
}

function addIntervalClient(dateStr, frequency, steps) {
  const [y, m, dd] = dateStr.split("-").map(Number);
  const date = new Date(y, m - 1, dd);
  if (frequency === "weekly") date.setDate(date.getDate() + 7 * steps);
  else if (frequency === "biweekly") date.setDate(date.getDate() + 14 * steps);
  else date.setMonth(date.getMonth() + steps);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function renderSetup() {
  const d = t();
  const steps = wizSteps();
  const stepName = steps[wiz.step];
  const progress = `<p class="dim center" dir="ltr">${wiz.step + 1} / ${steps.length}</p><div class="progress"><div style="width:${((wiz.step + 1) / steps.length) * 100}%"></div></div>`;
  const back = wiz.step > 0 ? `<button onclick="wizBack()">${esc(d.back)}</button>` : "";
  let body = "";

  if (stepName === "amount") {
    body = `<h2>${esc(d.qAmount)}</h2>
      <input id="wiz-amount" type="number" min="0" step="any" inputmode="decimal" placeholder="${esc(d.amountPlaceholder)}" value="${esc(wiz.amount)}">
      <button class="primary big" onclick="wizNext()">${esc(d.next)}</button>`;
  } else if (stepName === "spots") {
    body = `<h2>${esc(d.qSpots)}</h2>
      <input id="wiz-spots" type="number" min="2" step="1" inputmode="numeric" placeholder="${esc(d.spotsPlaceholder)}" value="${esc(wiz.spotsCount)}">
      ${state.user.pkg === "simplified" ? `<p class="note">${esc(d.cycleCapNote)}</p>` : ""}
      <button class="primary big" onclick="wizNext()">${esc(d.next)}</button>`;
  } else if (stepName === "often") {
    body = `<h2>${esc(d.qOften)}</h2>` +
      ["weekly", "biweekly", "monthly"]
        .map(
          (f) =>
            `<button class="choice ${wiz.frequency === f ? "selected" : ""}" onclick="wiz.frequency='${f}';render()">${esc(freqWord(f))}</button>`,
        )
        .join("") +
      `<button class="primary big" onclick="wizNext()">${esc(d.next)}</button>`;
  } else if (stepName === "who") {
    body = `<h2>${esc(d.qWho)}</h2><p class="dim">${esc(d.openSpotHint)}</p>` +
      wiz.spots
        .map(
          (s, i) => `
        <div class="card">
          <h3>${esc(d.spotN)} ${i + 1}</h3>
          <label>${esc(d.holderName)}</label>
          <input id="wiz-name-${i}" type="text" value="${esc(s.name)}">
          <label>${esc(d.holderEmail)}</label>
          <input id="wiz-email-${i}" type="email" value="${esc(s.email)}">
          ${
            state.user.pkg === "full"
              ? `<label class="check"><input type="checkbox" id="wiz-group-${i}" ${s.isGroup ? "checked" : ""}> ${esc(d.groupSpot)}</label>`
              : ""
          }
        </div>`,
        )
        .join("") +
      `<button class="primary big" onclick="wizNext()">${esc(d.next)}</button>`;
  } else if (stepName === "currency") {
    body = `<h2>${esc(d.qCurrency)}</h2>` +
      ["CAD", "USD", "GBP", "EUR", "SOS"]
        .map(
          (c) =>
            `<button class="choice ${wiz.currency === c ? "selected" : ""}" onclick="wiz.currency='${c}';render()">${c}</button>`,
        )
        .join("") +
      `<button class="primary big" onclick="wizNext()">${esc(d.next)}</button>`;
  } else if (stepName === "converter") {
    body = `<h2>${esc(d.qConverter)}</h2>
      <button class="choice ${!wiz.converterEnabled ? "selected" : ""}" onclick="wiz.converterEnabled=false;render()">${esc(d.converterNo)}</button>
      <button class="choice ${wiz.converterEnabled ? "selected" : ""}" onclick="wiz.converterEnabled=true;render()">${esc(d.converterYes)}</button>
      ${
        wiz.converterEnabled
          ? `<label>${esc(d.converterRate)}</label>
             <input id="wiz-rate" type="number" min="0" step="any" inputmode="decimal" value="${esc(wiz.converterRate)}">
             <label>${esc(d.converterTo)}</label>
             <div class="row">${["CAD", "USD", "GBP", "EUR", "SOS"]
               .map(
                 (c) =>
                   `<button class="${wiz.converterToCurrency === c ? "selected" : ""}" onclick="wiz.converterToCurrency='${c}';render()">${c}</button>`,
               )
               .join("")}</div>
             <p class="dim">${esc(d.converterNote)}</p>`
          : ""
      }
      <button class="primary big" onclick="wizNext()">${esc(d.next)}</button>`;
  } else if (stepName === "start") {
    const dates = wiz.roundDates.length === wiz.spots.length
      ? wiz.roundDates
      : wiz.spots.map((_, i) => addIntervalClient(wiz.startDate, wiz.frequency, i));
    body = `<h2>${esc(d.qStart)}</h2>
      <input id="wiz-start" type="date" value="${esc(wiz.startDate)}" onchange="wizStartChanged()">
      <h3>${esc(d.collectDates)}</h3>
      <p class="dim">${esc(d.collectDatesNote)}</p>
      ${dates
        .map(
          (dt, i) => `
        <label>${esc(d.round)} ${i + 1} — ${esc(wiz.spots[i].name || d.openSpot)}</label>
        <input type="date" id="wiz-date-${i}" value="${esc(dt)}">`,
        )
        .join("")}
      <h3>${esc(d.orderHint)}</h3>
      ${wiz.spots
        .map(
          (s, i) => `
        <div class="row">
          <span><strong>${i + 1}.</strong> ${esc(s.name || d.openSpot)}${s.isGroup ? ` (${esc(d.group)})` : ""}</span>
          <button onclick="wizMove(${i},-1)" ${i === 0 ? "disabled" : ""}>↑ ${esc(d.moveUp)}</button>
          <button onclick="wizMove(${i},1)" ${i === wiz.spots.length - 1 ? "disabled" : ""}>↓ ${esc(d.moveDown)}</button>
        </div>`,
        )
        .join("")}
      ${
        state.user.pkg === "full"
          ? `<label class="check"><input type="checkbox" id="wiz-listed" ${wiz.listed ? "checked" : ""}> ${esc(d.listOnBoard)}</label>
             <label class="check"><input type="checkbox" id="wiz-gs" ${wiz.requiresGoodStanding ? "checked" : ""}> ${esc(d.requiresGS)}</label>`
          : ""
      }
      <button class="primary big" onclick="wizNext()">${esc(d.next)}</button>`;
  } else if (stepName === "agree") {
    body = `<h2>${esc(d.qAgree)}</h2><p class="dim">${esc(d.agreeIntro)}</p>` +
      AGREEMENT[state.lang]
        .map(
          (item, i) => `
        <label class="check"><input type="checkbox" id="wiz-agree-${i}" ${wiz.agreement[i] ? "checked" : ""}> ${esc(item)}</label>`,
        )
        .join("") +
      `<button class="gold big" onclick="wizFinish()">${esc(d.agree)}</button>`;
  }

  app().innerHTML = header() + progress + body + `<div style="margin-top:14px">${back}</div>`;
}

function wizSaveCurrent() {
  const stepName = wizSteps()[wiz.step];
  if (stepName === "amount") wiz.amount = document.getElementById("wiz-amount").value;
  if (stepName === "spots") wiz.spotsCount = document.getElementById("wiz-spots").value;
  if (stepName === "who") {
    wiz.spots = wiz.spots.map((s, i) => ({
      name: document.getElementById(`wiz-name-${i}`).value,
      email: document.getElementById(`wiz-email-${i}`).value,
      isGroup:
        state.user.pkg === "full" ? document.getElementById(`wiz-group-${i}`).checked : false,
    }));
  }
  if (stepName === "converter" && wiz.converterEnabled) {
    wiz.converterRate = document.getElementById("wiz-rate").value;
  }
  if (stepName === "start") {
    wiz.startDate = document.getElementById("wiz-start").value || wiz.startDate;
    wiz.roundDates = wiz.spots.map((_, i) => document.getElementById(`wiz-date-${i}`).value);
    if (state.user.pkg === "full") {
      wiz.listed = document.getElementById("wiz-listed").checked;
      wiz.requiresGoodStanding = document.getElementById("wiz-gs").checked;
    }
  }
  if (stepName === "agree") {
    wiz.agreement = AGREEMENT[state.lang].map((_, i) => document.getElementById(`wiz-agree-${i}`).checked);
  }
}

function wizNext() {
  const d = t();
  const stepName = wizSteps()[wiz.step];
  wizSaveCurrent();
  state.error = null;
  if (stepName === "amount") {
    const v = Number(wiz.amount);
    if (!v || v <= 0) { state.error = d.errorGeneric; render(); return; }
  }
  if (stepName === "spots") {
    const v = Number(wiz.spotsCount);
    if (!Number.isInteger(v) || v < 2) { state.error = d.errorGeneric; render(); return; }
    if (wiz.spots.length !== v) {
      wiz.spots = Array.from({ length: v }, (_, i) => wiz.spots[i] || { name: "", email: "", isGroup: false });
    }
  }
  if (stepName === "start") {
    wiz.roundDates = wiz.roundDates.map((dt, i) => dt || addIntervalClient(wiz.startDate, wiz.frequency, i));
  }
  wiz.step += 1;
  render();
}

function wizBack() {
  wizSaveCurrent();
  wiz.step -= 1;
  state.error = null;
  render();
}

function wizStartChanged() {
  wiz.startDate = document.getElementById("wiz-start").value || wiz.startDate;
  wiz.roundDates = wiz.spots.map((_, i) => addIntervalClient(wiz.startDate, wiz.frequency, i));
  render();
}

function wizMove(i, dir) {
  wizSaveCurrent();
  const j = i + dir;
  if (j < 0 || j >= wiz.spots.length) return;
  const tmp = wiz.spots[i];
  wiz.spots[i] = wiz.spots[j];
  wiz.spots[j] = tmp;
  render();
}

async function wizFinish() {
  const d = t();
  wizSaveCurrent();
  state.error = null;
  try {
    const { hagbadId } = await api("createHagbad", {
      contribution: Number(wiz.amount),
      spotsCount: Number(wiz.spotsCount),
      frequency: wiz.frequency,
      currency: wiz.currency,
      converterEnabled: wiz.converterEnabled,
      converterRate: wiz.converterEnabled ? Number(wiz.converterRate) : null,
      converterToCurrency: wiz.converterEnabled ? wiz.converterToCurrency : null,
      startDate: wiz.startDate,
      roundDates: wiz.roundDates,
      spots: wiz.spots,
      agreement: wiz.agreement,
      listed: wiz.listed,
      requiresGoodStanding: wiz.requiresGoodStanding,
    });
    wiz = null;
    state.hagbadId = hagbadId;
    state.view = "hagbad";
  } catch (e) {
    state.error = e.message;
    // The Simplified 12-month message deserves to be seen in full.
    if (e.message.includes("12 months")) state.error = `${d.cycleTooLong} (${e.message})`;
    // Rule 33 active-hagbad limits, in the reader's own language.
    if (e.message.includes("1 hagbad at a time")) state.error = d.simpActiveLimit;
    if (e.message.includes("3 hagbads at a time")) state.error = d.fullActiveLimit;
  }
  render();
}

// ---------- hagbad detail ----------

let hv = { openInfo: null, coverFor: null, report: null, confirmEnd: false };

function renderHagbadDetail(data) {
  const d = t();
  const h = data.hagbad;
  const isOrg = h.role === "organizer" || h.role === "second";
  const cur = h.currency;
  const currentRound = data.rounds.find((r) => r.roundNumber === h.currentRound);
  const paidPayments = data.payments.filter((p) => p.paid);
  const collected = paidPayments.length * h.contribution;
  const allPaid = data.payments.length > 0 && data.payments.every((p) => p.paid);
  const spotById = new Map(data.spots.map((s) => [s.id, s]));
  const payBySpot = new Map(data.payments.map((p) => [p.spotId, p]));

  let html = header();
  html += `<button onclick="state.view='dashboard';render()">${esc(d.back)} — ${esc(d.dashboard)}</button>`;
  html += `<div class="card">
    <p><strong>${money(cur, h.contribution)}</strong> ${esc(d.eachPays)} · ${esc(freqWord(h.frequency))} · ${esc(d.pot)}: <strong>${money(cur, h.pot)}</strong></p>
    <p>${esc(d.organizer)}: ${esc(h.organizerName)}${h.secondOrganizerName ? ` · ${esc(d.secondOrganizerRole)}: ${esc(h.secondOrganizerName)}` : ""}</p>
    ${h.featuresFull ? `<p class="dim">${esc(d.hagbadScore)}: ${h.score} ${esc(d.of900)} (${esc(scoreWordText(h.score))})</p>` : ""}
    ${
      h.converterEnabled
        ? `<p class="dim">1 ${cur} = ${h.converterRate} ${h.converterToCurrency} · ${esc(d.pot)} ≈ ${money(h.converterToCurrency, h.pot * h.converterRate)}</p><p class="dim small">${esc(d.converterNote)}</p>`
        : ""
    }
  </div>`;

  if (h.status === "finished") {
    html += `<div class="card"><h3>${esc(d.finished)}</h3>
      <p>${h.finishedClean ? esc(d.finishedCleanLabel) : esc(d.finishedIssuesLabel)} · ${esc(d.finalScore)}: ${h.finalScore} ${esc(d.of900)}</p></div>`;
    app().innerHTML = html;
    return;
  }

  // ----- round screen -----
  html += `<h2>${esc(d.round)} ${h.currentRound} ${esc(d.of)} ${h.spotsCount}</h2>`;
  html += `<p>${esc(d.thisRoundTo)}: <strong>${esc(currentRound ? currentRound.receiverName || d.openSpot : "")}</strong>
           · ${esc(d.due)}: ${esc(currentRound ? currentRound.dueDate : "")}</p>`;
  html += potDisplay(`round-${h.id}`, cur, h.contribution, h.spotsCount, collected);
  if (data.mySpotId && currentRound && currentRound.receiverSpotId === data.mySpotId) {
    html += `<p><span class="chip paid">${esc(d.myTurn)}</span></p>`;
  }
  html += `<p class="dim">${esc(d.tapNamePaid)} ${esc(d.remind)}</p>`;

  html += data.spots
    .map((s) => {
      const p = payBySpot.get(s.id);
      const paid = p && p.paid;
      let chip;
      if (s.leftEarly) chip = `<span class="chip late">${esc(d.leftEarly)}</span>`;
      else if (paid && p.coveredByName) chip = `<span class="chip paid">${esc(d.paid)} · ${esc(d.coveredBy)} ${esc(p.coveredByName)}</span>`;
      else if (paid && p.late) chip = `<span class="chip late">${esc(d.late)}</span>`;
      else if (paid) chip = `<span class="chip paid">${esc(d.paid)}</span>`;
      else chip = `<span class="chip">${esc(d.notPaid)}</span>`;
      let inner = `
      <button class="spotrow ${paid ? "paid" : ""}" onclick="hv.openInfo=${hv.openInfo === s.id ? "null" : s.id};render()">
        <strong>${esc(s.holderName || d.openSpot)}</strong>${s.isGroup ? ` (${esc(d.group)})` : ""}${s.isMine ? " ★" : ""} — ${chip}
      </button>`;
      if (hv.openInfo === s.id) {
        inner += `<div class="note">${esc(d.sendTo)}: <strong>${esc(s.holderName || d.openSpot)}</strong>${s.holderEmail ? ` · ${esc(s.holderEmail)}` : ""} · ${money(cur, h.contribution)}</div>`;
      }
      if (isOrg && !s.leftEarly) {
        if (!paid) {
          inner += `<div class="row">
            <button class="primary" onclick="markPaid(${h.id},${s.id},false,null)">${esc(d.markPaid)}</button>
            <button onclick="markPaid(${h.id},${s.id},true,null)">${esc(d.paidLateBtn)}</button>
            <button onclick="hv.coverFor=${hv.coverFor === s.id ? "null" : s.id};render()">${esc(d.coveredBtn)}</button>
          </div>`;
          if (hv.coverFor === s.id) {
            inner += `<div class="card"><label>${esc(d.whoCovered)}</label>
              <div class="row">${data.spots
                .filter((o) => o.id !== s.id && o.holderName)
                .map((o) => `<button onclick="markPaid(${h.id},${s.id},false,${o.id})">${esc(o.holderName)}</button>`)
                .join("")}</div></div>`;
          }
        } else {
          inner += `<div class="row"><button onclick="undoPaid(${h.id},${s.id})">${esc(d.undo)}</button></div>`;
        }
        inner += `<div class="row"><button class="danger" onclick="markLeft(${h.id},${s.id})">${esc(d.markLeft)}</button></div>`;
      }
      return inner;
    })
    .join("");

  html += allPaid
    ? `<button class="gold big" onclick="closeRound(${h.id})">${esc(d.closeRound)}</button>`
    : `<p class="dim">${esc(d.allPaidNeeded)}</p>`;

  // ----- summary -----
  html += `<h3>${esc(d.summary)}</h3><pre class="summary">${esc(data.summaryText)}</pre>
    <button onclick="copyText(${JSON.stringify(data.summaryText)}, this)">${esc(d.copy)}</button>`;

  // ----- calendar -----
  html += `<h3>${esc(d.calendar)}</h3><ul class="plain">${data.rounds
    .map(
      (r) =>
        `<li>${esc(d.round)} ${r.roundNumber} — ${esc(r.dueDate)} — ${esc(d.receiver)}: <strong>${esc(r.receiverName || d.openSpot)}</strong> · ${r.completed ? esc(d.done) : esc(d.toCome)}</li>`,
    )
    .join("")}</ul>`;

  // ----- my payments (member view) -----
  if (data.mySpotId) {
    html += `<h3>${esc(d.whatPaid)}</h3><ul class="plain">${data.myPayments
      .map(
        (p) =>
          `<li>${esc(d.round)} ${p.roundNumber}: ${p.paid ? `${esc(d.youPaid)}${p.late ? ` (${esc(d.late)})` : ""}${p.coveredByName ? ` · ${esc(d.coveredBy)} ${esc(p.coveredByName)}` : ""}` : esc(d.youNotPaid)}</li>`,
      )
      .join("")}</ul>`;
  }

  if (h.featuresFull) {
    // ----- swaps -----
    html += `<hr class="sep"><h3>${esc(d.swapTitle)}</h3><p class="dim">${esc(d.swapAsk)}</p>
    <div class="row">
      <select id="swap-a">${data.spots.map((s) => `<option value="${s.id}">${esc(s.holderName || d.openSpot)}</option>`).join("")}</select>
      <select id="swap-b">${data.spots.map((s) => `<option value="${s.id}">${esc(s.holderName || d.openSpot)}</option>`).join("")}</select>
    </div>
    <button class="big" onclick="askSwap(${h.id})">${esc(d.askSwap)}</button>
    <ul class="plain">${data.swaps
      .map(
        (sw) => `<li>${esc(sw.spotAName)} ⇄ ${esc(sw.spotBName)} — ${sw.status === "done" ? esc(d.swapDone) : sw.status === "declined" ? esc(d.swapDeclined) : esc(d.swapWaiting)}
          ${sw.status === "pending" && sw.canDecide ? ` <button onclick="decideSwap(${h.id},${sw.id},true)">${esc(d.approve)}</button> <button onclick="decideSwap(${h.id},${sw.id},false)">${esc(d.decline)}</button>` : ""}</li>`,
      )
      .join("")}</ul>`;

    // ----- date requests -----
    html += `<h3>${esc(d.dateTitle)}</h3>
    <label>${esc(d.dateAsk)}</label>
    <select id="date-spot">${data.spots.map((s) => `<option value="${s.id}" ${data.mySpotId === s.id ? "selected" : ""}>${esc(s.holderName || d.openSpot)}</option>`).join("")}</select>
    <input id="date-when" type="date">
    <label>${esc(d.dateWhy)}</label>
    <input id="date-why" type="text">
    <button class="big" onclick="askDate(${h.id})">${esc(d.sendRequest)}</button>
    <ul class="plain">${data.dateRequests
      .map(
        (dr) => `<li>${esc(dr.spotName)} — ${esc(dr.requestedDate)}${dr.reason ? ` (${esc(dr.reason)})` : ""} — ${esc(dr.status)}
          ${dr.status === "pending" && isOrg ? ` <button onclick="decideDate(${h.id},${dr.id},true)">${esc(d.approve)}</button> <button onclick="decideDate(${h.id},${dr.id},false)">${esc(d.decline)}</button>` : ""}</li>`,
      )
      .join("")}</ul>`;

    // ----- organizer order arrows -----
    if (isOrg) {
      html += `<h3>${esc(d.orderHint)}</h3>${data.spots
        .map(
          (s, i) => `<div class="row"><span><strong>${i + 1}.</strong> ${esc(s.holderName || d.openSpot)}</span>
            <button onclick="moveSpot(${h.id},${s.id},'up')" ${i === 0 ? "disabled" : ""}>↑ ${esc(d.moveUp)}</button>
            <button onclick="moveSpot(${h.id},${s.id},'down')" ${i === data.spots.length - 1 ? "disabled" : ""}>↓ ${esc(d.moveDown)}</button></div>`,
        )
        .join("")}`;
    }

    // ----- second organizer -----
    html += `<hr class="sep"><h3>${esc(d.secondOrg)}</h3>`;
    if (h.role === "organizer") {
      html += `<p class="dim">${esc(d.secondOrgText)}</p>
      <input id="second-email" type="email" placeholder="${esc(d.email)}">
      <button class="big" onclick="addSecond(${h.id})">${esc(d.addSecond)}</button>`;
    }
    if (h.iAmSecondOrganizer) {
      html += `<p class="dim">${esc(d.takeOverText)}</p><button class="big" onclick="takeOver(${h.id})">${esc(d.takeOver)}</button>`;
    }

    // ----- board settings -----
    if (h.role === "organizer") {
      html += `<h3>${esc(d.boardSettings)}</h3>
      <label class="check"><input type="checkbox" id="board-listed" ${h.listed ? "checked" : ""}> ${esc(d.listOnBoard)}</label>
      <label class="check"><input type="checkbox" id="board-gs" ${h.requiresGoodStanding ? "checked" : ""}> ${esc(d.requiresGS)}</label>
      <button class="big" onclick="saveBoard(${h.id})">${esc(d.save)}</button>
      <p class="dim">${h.listed ? esc(d.listedNow) : esc(d.notListed)}</p>`;
    }

    // ----- member honesty (organizers, Full) -----
    if (isOrg && data.memberHonesty.length) {
      html += `<h3>${esc(d.honestyOfMembers)}</h3><ul class="plain">${data.memberHonesty
        .map((m) => `<li>${esc(m.name)} — ${esc(d.score)}: <strong dir="ltr">${m.score}</strong> (${esc(scoreWordText(m.score))}) · ${esc(d.cleanFinishes)}: ${m.finishedClean} · ${esc(d.withIssues)}: ${m.finishedWithIssues}</li>`)
        .join("")}</ul>`;
    }
  }

  // ----- end -----
  if (isOrg) {
    html += `<hr class="sep"><h3>${esc(d.endTitle)}</h3><p class="dim">${esc(d.endText)}</p>
    <button class="big" onclick="makeReport(${h.id})">${esc(d.makeReport)}</button>
    ${hv.report ? `<pre class="summary">${esc(hv.report)}</pre><button onclick="copyText(${JSON.stringify(hv.report)}, this)">${esc(d.copyReport)}</button>` : ""}
    ${
      hv.confirmEnd
        ? `<p><strong>${esc(d.endConfirm)}</strong></p>
           <button class="danger big" onclick="endHagbad(${h.id})">${esc(d.yesEnd)}</button>
           <button class="big" onclick="hv.confirmEnd=false;render()">${esc(d.cancel)}</button>`
        : `<button class="danger big" onclick="hv.confirmEnd=true;render()">${esc(d.endNow)}</button>`
    }`;
  }

  app().innerHTML = html;
  animatePots();
}

// ----- hagbad actions -----

async function hagbadAction(action, args) {
  state.error = null;
  state.notice = null;
  try {
    return await api(action, args);
  } catch (e) {
    state.error = e.message;
    render();
    return null;
  }
}

async function markPaid(hagbadId, spotId, late, coveredBySpotId) {
  const r = await hagbadAction("markPaid", { hagbadId, spotId, paid: true, late, coveredBySpotId });
  if (r) { hv.coverFor = null; render(); }
}
async function undoPaid(hagbadId, spotId) {
  const r = await hagbadAction("markPaid", { hagbadId, spotId, paid: false, late: false, coveredBySpotId: null });
  if (r) render();
}
async function closeRound(hagbadId) {
  const r = await hagbadAction("completeRound", { hagbadId });
  if (r) render();
}
async function markLeft(hagbadId, spotId) {
  const r = await hagbadAction("markLeftEarly", { hagbadId, spotId });
  if (r) render();
}
async function askSwap(hagbadId) {
  const a = Number(document.getElementById("swap-a").value);
  const b = Number(document.getElementById("swap-b").value);
  const r = await hagbadAction("requestSwap", { hagbadId, spotAId: a, spotBId: b });
  if (r) render();
}
async function decideSwap(hagbadId, swapId, approve) {
  const r = await hagbadAction("decideSwap", { hagbadId, swapId, approve });
  if (r) render();
}
async function moveSpot(hagbadId, spotId, direction) {
  const r = await hagbadAction("moveSpot", { hagbadId, spotId, direction });
  if (r) render();
}
async function askDate(hagbadId) {
  const spotId = Number(document.getElementById("date-spot").value);
  const requestedDate = document.getElementById("date-when").value;
  const reason = document.getElementById("date-why").value;
  const r = await hagbadAction("requestDate", { hagbadId, spotId, requestedDate, reason });
  if (r) render();
}
async function decideDate(hagbadId, requestId, approve) {
  const r = await hagbadAction("decideDateRequest", { hagbadId, requestId, approve });
  if (r) render();
}
async function addSecond(hagbadId) {
  const email = document.getElementById("second-email").value;
  const r = await hagbadAction("setSecondOrganizer", { hagbadId, email });
  if (r) render();
}
async function takeOver(hagbadId) {
  const r = await hagbadAction("handover", { hagbadId });
  if (r) render();
}
async function saveBoard(hagbadId) {
  const listed = document.getElementById("board-listed").checked;
  const requiresGoodStanding = document.getElementById("board-gs").checked;
  const r = await hagbadAction("setListed", { hagbadId, listed, requiresGoodStanding });
  if (r) render();
}
async function makeReport(hagbadId) {
  const r = await hagbadAction("getFinalReport", { hagbadId });
  if (r) { hv.report = r.report; render(); }
}
async function endHagbad(hagbadId) {
  const r = await hagbadAction("endHagbad", { hagbadId });
  if (r) {
    hv = { openInfo: null, coverFor: null, report: null, confirmEnd: false };
    state.view = "dashboard";
    state.notice = `${r.finishedClean ? t().finishedCleanLabel : t().finishedIssuesLabel} · ${t().finalScore}: ${r.finalScore}`;
    render();
  }
}

// ---------- render dispatcher ----------

async function render() {
  document.documentElement.lang = state.lang;
  document.documentElement.dir = state.lang === "ar" ? "rtl" : "ltr";
  try {
    if (state.view === "loading") {
      if (state.token) {
        const { user, honesty } = await api("getMe", {});
        if (user) {
          state.user = user;
          state.honesty = honesty;
          state.view = "dashboard";
        } else {
          state.token = null;
          localStorage.removeItem("hagbad-token");
          state.view = "auth";
        }
      } else {
        state.view = "auth";
      }
    }
    if (state.view === "auth") {
      const board = await api("getBoard", {});
      renderAuth(board);
    } else if (state.view === "packages") {
      renderPackages();
    } else if (state.view === "dashboard") {
      const [dash, board] = await Promise.all([api("getDashboard", {}), api("getBoard", {})]);
      state.honesty = dash.honesty;
      renderDashboard(dash, board);
    } else if (state.view === "setup") {
      renderSetup();
    } else if (state.view === "hagbad") {
      const data = await api("getHagbad", { hagbadId: state.hagbadId });
      renderHagbadDetail(data);
    }
  } catch (e) {
    app().innerHTML = header() + `<div class="error">${esc(e.message || t().errorGeneric)}</div>`;
  }
}

render();
