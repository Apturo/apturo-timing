/**
 * The ledger console: an event list, and for each event a race sheet (sets of
 * runs, rows of bibs, placed times) and an Activity view.
 *
 * Everything an official changes is sent to the ledger as an action and
 * comes back on the event's live stream, so every open screen shows the same
 * sheet. The sheet itself is worked out in the browser by replaying the
 * action log over the impulses (see @apturo-timing/race-sheet).
 */
import './theme.css';
import { formatSeconds, formatTimeOfDay, MAX_DECIMALS, tryParseTimeOfDay } from '@apturo-timing/exact-time';
import {
  type AuditEntry, AuthClient, AuthError, type Invite, type LinkCheck, type LinkSent, type Passkey, type Session, type SiteUser, type User,
} from '@apturo-timing/auth/api';
import { ESTIMATED_FLAG, checkClocks, clockSecs, clockWords, type Impulse, isTestImpulse, LedgerClient, LedgerError, TEST_CHANNEL, type UploaderWithKeys } from '@apturo-timing/ledger-client';
import { browserSupportsWebAuthn, startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { beepsOn, dueState, scheduleBeeps, schedMs, setBeeps, testBeep, todMs, untilMs, type Due } from './countdown.js';
import { ago, isOnline, likelyFirst, missedText, needsLooking, plural, recentlyActive, statusHtml, watchFired } from '@apturo-timing/uploader-pages';
import { initPlaces } from './places.js';
import { legalLink, legalLinks, showLegal } from './legal.js';
import { promoHtml, promotionReady } from './promotion.js';
import { showArchived } from './archived.js';
import { initDashboard } from './dashboard.js';
import { layout, setProblems } from './shell.js';

// Dark by default (the design's); light when this computer is set to light, which reads
// better outdoors in the sun.
const lightQuery = matchMedia('(prefers-color-scheme: light)');
const followScheme = () => document.documentElement.classList.toggle('light', lightQuery.matches);
followScheme();
lightQuery.addEventListener('change', followScheme);
import {
  type ActionEntry, type ActionInput, type AddPersonResponse, type LiveUploader, type SiteSummary, chanKey, channelColumnId, type EventPeople, type EventRole, type Column, ConsoleClient, type Crossing, effectiveColumns, type EventDetail, insertBySeq,
  atOf, boatsOnCourse, DAY_MICROS, eventGroup, type EventSummary, foldLog, type Invitation, todayIn, fromLedger, lastUndoable, type LiveConflict, liveSetId, StaleConflict, newRowsOnly, orderWarnings,
  ON_COURSE_WINDOW_MICROS, parseStartList, type PastedRow, nearestTo, probableTime, type Replay, delayFrom, moveRowActions, parseClock, parseMinutes, replay, type SchedChange, scheduleFrom, type Row, runLabels, setOf, type SheetColumn, type SheetImpulse,
  type SheetState, span, swapped, Timeline, type AppAccess, type PersonalKey, type ReadKey,
  endMarks, type EndMarks, keyedTime,
  type BibChange, copyCompetitors, type CopyOrder, elapsed, fillBibs, nextBib, parseBibList, parseFirstBib, renumber,
} from '@apturo-timing/race-sheet';

// ---------- small helpers ----------
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector(s) as T;
const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const p2 = (n: number) => String(n).padStart(2, '0');
const uuid = () => crypto.randomUUID();
const KINDS = ['primary', 'backup', 'button'] as const;
/** What people read for a channel's kind, whatever the device: main (a beam, a phone's line…), backup, manual (a push button, a tap…). */
const KIND_WORD: Record<string, string> = { primary: 'main', backup: 'backup', button: 'manual' };
/** The word beside a time that didn't come from its column's main channel (no colours: words read the same for everyone). */
const SOURCE: Record<string, string> = { backup: 'backup', button: 'manual', hand: 'keyed in' };
const srcTag = (kind: string) => (SOURCE[kind] ? `<span class="src">${SOURCE[kind]}</span>` : '');
/** Whether a crossing's time was worked out by the device, which lost sight of the competitor at the line. */
const isEst = (g: { used: SheetImpulse; hand: boolean }) => !g.hand && g.used.flags.includes(ESTIMATED_FLAG);
const EST = '<span class="src" title="The camera lost sight of them at the line and worked the time out from how they were moving">estimated</span>';
const LOCKED_MSG = 'This row is locked because its time was copied. Click the padlock to unlock it.';
const FINISHED_MSG = 'This event is finished and read-only. Press Reopen to make corrections.';

// An admin token (token mode) can be given once as ?token=...; it is kept for this browser tab only.
const urlToken = new URLSearchParams(location.search).get('token');
if (urlToken) { sessionStorage.setItem('console.token', urlToken); history.replaceState(null, '', location.pathname + location.hash); }
const token = sessionStorage.getItem('console.token') ?? undefined;
let actor = localStorage.getItem('console.actor') ?? '';
/** Notices a lost session on any API call. */
const watchedFetch: typeof fetch = async (...a) => {
  const res = await fetch(...a);
  if (res.status === 401) queueMicrotask(signedOut);
  return res;
};
/**
 * For what people do: if a hosted ledger has gone to sleep since the page loaded, the load
 * balancer answers instead (502–504, not JSON) and the request never reached the ledger.
 * Then wake it, say so over the page (keeping what was typed), and send it again once it's up.
 */
const wakingFetch: typeof fetch = async (input, init) => {
  const res = await watchedFetch(input, init);
  if (![502, 503, 504].includes(res.status) || (res.headers.get('content-type') ?? '').includes('json')) return res;
  await untilAwake();
  return watchedFetch(input, init);
};
const api = new ConsoleClient({ baseUrl: location.origin, token, actor: actor || undefined, fetch: wakingFetch });
const ledger = new LedgerClient({ baseUrl: location.origin, token, fetch: wakingFetch });
/**
 * For refreshes nobody asked for (status kept fresh on screen). They say so, so a page
 * left open doesn't count as someone using the ledger: hosted ledgers sleep when idle.
 */
const backgroundFetch: typeof fetch = (input, init) => {
  const headers = new Headers(init?.headers);
  headers.set('x-apturo-background', '1');
  return watchedFetch(input, { ...init, headers });
};
const bgApi = new ConsoleClient({ baseUrl: location.origin, token, actor: actor || undefined, fetch: backgroundFetch });
const bgLedger = new LedgerClient({ baseUrl: location.origin, token, fetch: backgroundFetch });

let toastT: number | undefined;
function toast(msg: string, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastT);
  toastT = window.setTimeout(() => t.classList.remove('show'), ms);
}
const errText = (e: unknown) => {
  if (e instanceof AuthError) return e.message;
  if (e instanceof DOMException && e.name === 'NotAllowedError') return 'The passkey request was cancelled or timed out.';
  if (e instanceof LedgerError) {
    const b = e.body as { message?: unknown; issues?: { path: string; message: string }[] } | null;
    if (b?.issues?.length) return b.issues.map((i) => `${i.path}: ${i.message}`).join('; ');
    if (typeof b?.message === 'string') return b.message;
    return `HTTP ${e.status}`;
  }
  return e instanceof Error ? e.message : String(e);
};

function textDialog(title: string, text: string, para: string, ok?: (v: string) => void) {
  $('#dlgT').textContent = title;
  $('#dlgP').textContent = para;
  $<HTMLTextAreaElement>('#dlgX').value = text;
  $('#dlgOk').hidden = !ok;
  const d = $<HTMLDialogElement>('#dlg');
  d.onclose = () => { if (ok && d.returnValue === 'ok') ok($<HTMLTextAreaElement>('#dlgX').value); };
  d.returnValue = '';
  d.showModal();
  if (!ok) $<HTMLTextAreaElement>('#dlgX').select();
}

/**
 * Deleting a set is serious (its start list and every time on it come off the sheet), so the
 * lead types "delete" to confirm. Only leads see the button; the ledger refuses anyone else.
 */
const DELETE_WORD = 'delete';
function deleteSet() {
  const st = viewSet();
  if (!st || !ev) return;
  const R = replay(ev.state, st.id, ev.imps);
  const timed = st.rows.filter((r) => R.columns.some((c) => R.cell(r.id, c.id))).length;
  const rows = st.rows.length;
  ask(`Delete ${st.name}?`,
    `<p>This takes <b>${esc(st.name)}</b> off the race sheet: its start list of ${rows} ${rows === 1 ? 'row' : 'rows'}${timed ? `, <b>including ${timed} with times</b>` : ''}.</p>
     <p class="q">The impulses stay in the ledger, and Undo brings the set back while it's the last change you made.</p>
     <label class="lab" for="delWord">Type <b>${DELETE_WORD}</b> to confirm</label>
     <input id="delWord" autocomplete="off" spellcheck="false" style="display:block;width:100%;margin-top:6px">`,
    `Delete ${st.name}`,
    () => void send({ type: 'set.delete', setId: st.id }).then((ok) => ok && toast(`${st.name} deleted. Undo brings it back.`)));
  const okBtn = $<HTMLButtonElement>('#askOk');
  okBtn.className = 'danger';
  okBtn.disabled = true;
  const input = $<HTMLInputElement>('#delWord');
  const matches = () => input.value.trim().toLowerCase() === DELETE_WORD;
  input.oninput = () => { okBtn.disabled = !matches(); };
  // Enter would press the form's first button (Cancel); make it delete once the word is typed.
  input.onkeydown = (k) => { if (k.key === 'Enter') { k.preventDefault(); if (matches()) $<HTMLDialogElement>('#ask').close('ok'); } };
  input.focus();
}

/** Operators can archive an event before its 3 months are up; it can't be undone, so they type "archive". */
const ARCHIVE_WORD = 'archive';
function archiveDlg() {
  const e = ev;
  if (!e) return;
  const live = liveSetId(e.state);
  ask(`Archive ${e.detail.event.name}?`,
    `<p>Archiving keeps only each boat's <b>start, finish and elapsed time</b>. Splits, voided times and every other channel's times are no longer shown, Recover time stops working, and the raw times are removed from the ledger once they're 3 months old.</p>
     <p><b>It can't be undone</b>: the event stays read-only for good and can't be reopened. Its setup can still be copied into a new event.${live ? ' Its live set is stopped.' : ''}</p>
     <label class="lab" for="arcWord">Type <b>${ARCHIVE_WORD}</b> to confirm</label>
     <input id="arcWord" autocomplete="off" spellcheck="false" style="display:block;width:100%;margin-top:6px">`,
    'Archive event',
    () => void api.archive(e.id).then(() => { toast('Archived.'); if (ev === e) void route(); }).catch((x) => toast(errText(x))));
  const okBtn = $<HTMLButtonElement>('#askOk');
  okBtn.className = 'danger';
  okBtn.disabled = true;
  const input = $<HTMLInputElement>('#arcWord');
  const matches = () => input.value.trim().toLowerCase() === ARCHIVE_WORD;
  input.oninput = () => { okBtn.disabled = !matches(); };
  input.onkeydown = (k) => { if (k.key === 'Enter') { k.preventDefault(); if (matches()) $<HTMLDialogElement>('#ask').close('ok'); } };
  input.focus();
}

function ask(title: string, html: string, okLabel: string, ok: () => void) {
  $('#askT').textContent = title;
  $('#askB').innerHTML = html;
  $('#askOk').textContent = okLabel;
  const okBtn = $<HTMLButtonElement>('#askOk');
  okBtn.className = 'on';
  okBtn.disabled = false;
  const d = $<HTMLDialogElement>('#ask');
  d.returnValue = '';
  d.onclose = () => { if (d.returnValue === 'ok') ok(); };
  d.showModal();
}

async function copy(text: string, label: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied ' + label);
  } catch {
    textDialog('Copy', text, 'Your browser blocked the clipboard (pages opened over plain http on another computer can\'t use it). Press Ctrl or Cmd+C to copy.');
  }
}

/** A page's header beside the nav: its breadcrumb and title. */
function header(crumbs: string) {
  return `<div class="phead">${crumbs}</div>`;
}

/** The race sheet's header (the nav is in the top bar above it): its breadcrumb, then the title. */
function wideHeader(crumbs: string) {
  return `<div class="rshead">${crumbs}</div>`;
}

// ---------- mode, name and sign-in ----------
/** local: anyone on the LAN, after typing a name. network: signed in with a passkey. */
let appMode: 'local' | 'network' = 'local';
/** The signed-in person (network mode). */
let me: User | null = null;
let sessionId: string | null = null;
/** Can anyone make an account from the sign-in page (network mode)? */
let signupOpen = false;
/** The sign-in a connected app sent someone here for, so an emailed link can end back at that app. */
let signInRequest: string | undefined;
const auth = new AuthClient('', wakingFetch);
// ---------- a sleeping ledger ----------
// A hosted ledger stops when nobody's using it, and its page is served separately so it
// still loads. A load balancer then answers for it (502–504, not JSON) until it's started.

/** Whether the ledger isn't running: no answer, or a proxy answering for it. */
async function ledgerAsleep(): Promise<boolean> {
  try {
    const r = await fetch(`${location.origin}/health`, { cache: 'no-store' });
    return [502, 503, 504].includes(r.status) && !(r.headers.get('content-type') ?? '').includes('json');
  } catch {
    return true;
  }
}

let lastWake = 0;
/** Ask it to start; at most once a minute. */
function wakeLedger(): void {
  if (Date.now() - lastWake < 60_000) return;
  lastWake = Date.now();
  void waker.wake().catch(() => { /* it may not be reachable at all */ });
}
/** Its own client: asking a sleeping ledger to wake mustn't itself wait for it to wake. */
const waker = new LedgerClient({ baseUrl: location.origin });

let waiting: Promise<void> | null = null;
/**
 * Wake a ledger that went to sleep while this page was open, with "Starting the ledger" over
 * the page until it answers. Everything that finds it asleep at once waits on the same wake.
 */
function untilAwake(): Promise<void> {
  waiting ??= (async () => {
    await promotionReady;
    const cover = document.createElement('div');
    cover.className = 'waking';
    cover.setAttribute('role', 'status');
    cover.innerHTML = `<div class="starting"><h1><span class="spin"></span> Starting the ledger</h1>
      <p>Nobody had used it for a while, so it went to sleep. It takes about a minute to start, then carries on with what you were doing.</p>
      ${promoHtml('starting', 'card')}</div>`;
    document.body.append(cover);
    try {
      lastWake = 0;
      for (;;) {
        wakeLedger();
        await new Promise((res) => setTimeout(res, 3000));
        if (!(await ledgerAsleep())) return;
      }
    } finally {
      cover.remove();
      waiting = null;
    }
  })();
  return waiting;
}

/** At start-up: if the ledger is asleep, wake it and say so until it answers. */
async function ledgerAwake(): Promise<void> {
  if (!(await ledgerAsleep())) return;
  await promotionReady;
  const began = Date.now();
  for (;;) {
    wakeLedger();
    const slow = Date.now() - began > 180_000;
    $('#app').innerHTML = `<div class="starting"><h1><span class="spin"></span> Starting the ledger</h1>
      <p>Nobody has used it for a while, so it went to sleep. It takes about a minute to start.</p>
      <p class="q">Uploaders keep every time while it starts, so nothing is lost.</p>
      ${slow ? '<p class="err">This is taking longer than usual. Keep this page open; it carries on trying. If it still doesn\'t start, tell whoever runs the ledger.</p>' : ''}${promoHtml('starting', 'card')}</div>`;
    await new Promise((res) => setTimeout(res, 3000));
    if (!(await ledgerAsleep())) return;
  }
}

const modeReady = ledgerAwake().then(() => auth.me()).then((m) => {
  appMode = m.mode;
  signupOpen = m.signup === 'open';
  me = m.user;
  sessionId = m.sessionId;
  if (me) setActor(me.displayName, false);
}).catch(() => {}).then(() => promotionReady);

/** The session ended (signed out elsewhere, or expired): back to the sign-in screen. */
function signedOut() {
  if (appMode !== 'network' || !me) return;
  me = null;
  toast('You have been signed out. Sign in again to carry on.');
  void route();
}
/** The first visit to the event list opens the running race, in local mode. */
let autoOpen = true;
let changingName = false;

function showNameGate() {
  document.title = 'Your name';
  $('#app').innerHTML = `<div class="gate"><h1>Race sheet</h1>
  <form id="nameForm" class="panel gatef"><label class="lab" for="gateName">Your name</label>
  <input id="gateName" required maxlength="60" autocomplete="name" value="${esc(actor)}" placeholder="e.g. Sam Taylor">
  <p class="q">Every change you make is recorded against this name, and Undo undoes your own changes. It's remembered on this device.</p>
  <div class="grp">${changingName && actor ? '<button type="button" id="gateCancel">Cancel</button>' : ''}<button class="on">Continue</button></div></form></div>`;
  const i = $<HTMLInputElement>('#gateName');
  i.focus();
  i.select();
}

function setActor(name: string, remember = true) {
  actor = name;
  if (remember) localStorage.setItem('console.actor', actor);
  api.actor = actor;
  bgApi.actor = actor;
}

const noPasskeys = () => browserSupportsWebAuthn() ? '' : '<p class="err">This browser can\'t use passkeys. Use an up-to-date Chrome, Safari, Edge or Firefox.</p>';

function showSignIn() {
  signInRequest = undefined;
  document.title = 'Sign in';
  $('#app').innerHTML = `<div class="gate"><h1>Race sheet</h1><div class="panel gatef">
  <p>Sign in with the passkey you made for this site, on this device or your phone.</p>${noPasskeys()}
  <div class="grp"><button class="on" id="signin">Sign in with a passkey</button></div>
  ${signupOpen ? '' : '<p class="q">No account yet? Ask someone who runs this site to invite you.</p>'}</div>
  ${signupOpen ? `<form id="signupForm" class="panel gatef"><p><b>New here?</b> Make an account: we'll email you a link to finish it with a passkey. There's no password.</p>
  <label class="lab" for="sgName">Your name</label><input id="sgName" required maxlength="60" autocomplete="name" placeholder="e.g. Sam Taylor">
  <label class="lab" for="sgEmail">Your email</label><input id="sgEmail" type="email" required maxlength="200" autocomplete="email">
  <p class="q">By making an account you agree to the ${legalLink('terms', 'terms of use')} and that we keep what the ${legalLink('privacy', 'privacy notice')} says.</p>
  <div class="grp"><button>Email me a link</button></div><p class="q" id="sgDone" hidden></p></form>` : ''}
  <form id="recoverForm" class="panel gatef"><p><b>Lost your passkeys?</b> We'll email you a link to add a new one.</p>
  <label class="lab" for="recEmail">Your email</label><input id="recEmail" type="email" required maxlength="200" autocomplete="email">
  <div class="grp"><button>Email me a link</button></div><p class="q" id="recDone" hidden></p></form>${legalLinks()}${promoHtml('signin')}</div>`;
}

/**
 * Sign in with Apturo: a connected app (the slalom app) sent someone here. Signed in already,
 * they go straight back with a code; otherwise they sign in first, with a line saying which
 * app they're signing in to.
 */
async function signInTo(id: string) {
  document.title = 'Sign in';
  const fail = (msg: string, appUrl?: string) => {
    $('#app').innerHTML = `<div class="gate"><h1>Can't sign in</h1><div class="panel gatef"><p>${esc(msg)}</p>
      ${appUrl ? `<div class="grp"><a class="btn on" href="${esc(appUrl)}">Back to the app</a></div>` : ''}</div></div>`;
  };
  const r = await fetch(`/v1/oauth/requests/${id}`, { cache: 'no-store' });
  const body = await r.json().catch(() => ({})) as { app?: string; appUrl?: string; uploaders?: boolean; sites?: boolean; message?: string };
  if (!r.ok || !body.app) { fail(body.message ?? 'This sign-in has expired. Go back to the app and sign in again.'); return; }
  if (!me) {
    showSignIn();
    signInRequest = id;
    const h = $('#app .gate h1');
    h.textContent = `Sign in to ${body.app}`;
    h.insertAdjacentHTML('afterend', `<p class="q" style="margin:-6px 0 14px">${esc(new URL(body.appUrl!).host)} uses your account here. It gets your name and email${body.uploaders ? `, and can add and look after your uploaders${body.sites ? ' and change sites' : ''} for you` : ''}, and you come straight back.</p>`);
    return;
  }
  $('#app').innerHTML = `<div class="gate"><h1><span class="spin"></span> Taking you back to ${esc(body.app)}</h1></div>`;
  const a = await fetch(`/v1/oauth/requests/${id}/approve`, { method: 'POST', cache: 'no-store' });
  const ok = await a.json().catch(() => ({})) as { redirect?: string; message?: string };
  if (!a.ok || !ok.redirect) { fail(ok.message ?? 'Something went wrong. Go back to the app and sign in again.', body.appUrl); return; }
  location.replace(ok.redirect);
}

async function requestRecovery() {
  const email = $<HTMLInputElement>('#recEmail').value.trim();
  try {
    await auth.requestRecovery(email, signInRequest);
    const done = $('#recDone');
    done.textContent = `If ${email} has an account here, a link is on its way. It works for 30 minutes. Check your spam folder too.`;
    done.hidden = false;
  } catch (e) {
    toast(errText(e));
  }
}

async function requestSignup() {
  const email = $<HTMLInputElement>('#sgEmail').value.trim(), displayName = $<HTMLInputElement>('#sgName').value.trim();
  try {
    await auth.signup({ displayName, email, signInRequest });
    const done = $('#sgDone');
    done.textContent = `A link is on its way to ${email}. Open it within 24 hours to make your passkey. Check your spam folder too. (If you already have an account, the email says how to get back in.)`;
    done.hidden = false;
  } catch (e) {
    toast(errText(e));
  }
}

async function signIn() {
  try {
    const start = await auth.loginOptions();
    const response = await startAuthentication({ optionsJSON: start.options as never });
    const r = await auth.loginVerify({ flowId: start.flowId, response: response as never });
    await afterSignIn(r.user);
  } catch (e) {
    toast(errText(e));
  }
}

/** Connected apps people can open (the slalom app). None in local mode, or if the ledger can't say. */
async function connectedApps(): Promise<{ name: string; url: string }[]> {
  if (appMode !== 'network') return [];
  try {
    const r = await fetch('/v1/oauth/apps', { cache: 'no-store' });
    return r.ok ? await r.json() as { name: string; url: string }[] : [];
  } catch { return []; }
}

const PAIR_KEY = 'console.pair';
/** A pairing link someone followed before they had an account: where to carry on, while the code still works (15 minutes). */
function pendingPair(): string | null {
  try {
    const p = JSON.parse(localStorage.getItem(PAIR_KEY) ?? 'null') as { code: string; at: number } | null;
    return p && Date.now() - p.at < 15 * 60_000 ? `#/pair/${p.code}` : null;
  } catch { return null; }
}

async function afterSignIn(user: User) {
  const m = await auth.me();
  me = m.user ?? user;
  sessionId = m.sessionId;
  setActor(me.displayName, false);
  if (/^#\/(setup|invite|recover|signup)\//.test(location.hash)) location.hash = pendingPair() ?? '#/';
  else void route();
}

const LINK_TITLES = { setup: 'Set up this site', invite: "You're invited", recovery: 'Add a new passkey', signup: 'Finish your account' } as const;

/** A setup, invite, sign-up or recovery link: check it, then make a passkey. */
async function showLink(kind: 'setup' | 'invite' | 'recover' | 'signup', token: string) {
  document.title = LINK_TITLES[kind === 'recover' ? 'recovery' : kind];
  $('#app').innerHTML = '<div class="gate"><h1>Race sheet</h1><p class="q">Checking the link…</p></div>';
  let l: LinkCheck;
  try {
    l = await auth.checkLink(token);
  } catch (e) {
    $('#app').innerHTML = `<div class="gate"><h1>Race sheet</h1><div class="panel gatef"><p class="err">${esc(errText(e))}</p><div class="grp"><a class="btnlink" href="#/">Go to sign in</a></div></div></div>`;
    return;
  }
  if (me && l.kind !== 'setup') {
    $('#app').innerHTML = `<div class="gate"><h1>${LINK_TITLES[l.kind]}</h1><div class="panel gatef">
    <p>You're signed in as ${esc(me.displayName)}. This link is for ${esc(l.email ?? 'someone else')}: sign out first to use it.</p>
    <div class="grp"><a class="btnlink" href="#/">Back to events</a><button id="signout">Sign out</button></div></div></div>`;
    return;
  }
  const passkeyNote = '<p class="q">Next, your browser will ask to create a passkey for this site: your fingerprint, face, device PIN, or your phone. There\'s no password.</p>';
  const nameField = '<label class="lab" for="suName">Your name</label><input id="suName" required maxlength="60" autocomplete="name" placeholder="e.g. Sam Taylor">';
  const body = l.kind === 'setup'
    ? `<p>You're creating the first account. It will be an operator, able to invite people and look after everything.</p>${noPasskeys()}${nameField}
      <label class="lab" for="suEmail">Email</label><input id="suEmail" type="email" required maxlength="200" autocomplete="email" placeholder="sam@example.org">${passkeyNote}
      <div class="grp"><button class="on">Create passkey</button></div>`
    : l.kind === 'signup'
      ? `<p>Your account will use <b>${esc(l.email)}</b>.</p>${noPasskeys()}${nameField.replace('placeholder=', `value="${esc(l.displayName ?? '')}" placeholder=`)}${passkeyNote}
        <div class="grp"><button class="on">Create account</button></div>`
    : l.kind === 'invite'
      ? `<p>${esc(l.invitedBy ?? 'An operator')} has invited you to this site. Your account will use <b>${esc(l.email)}</b>.</p>${noPasskeys()}${nameField}${passkeyNote}
        <div class="grp"><button class="on">Create account</button></div>`
      : `<p>This adds a new passkey to <b>${esc(l.displayName)}</b>'s account (${esc(l.email)}) and signs you in. Passkeys you still have keep working.</p>${noPasskeys()}
        <p class="q">Your browser will ask to create a passkey: your fingerprint, face, device PIN, or your phone.</p>
        <div class="grp"><button class="on">Add passkey</button></div>`;
  $('#app').innerHTML = `<div class="gate"><h1>${LINK_TITLES[l.kind]}</h1>
  <form id="linkForm" class="panel gatef" data-token="${esc(token)}" data-kind="${esc(l.kind)}"${l.app ? ` data-app="${esc(l.app.name)}" data-appurl="${esc(l.app.url)}"` : ''}>${body}${l.app ? `<p class="q">Then you go back to ${esc(l.app.name)}.</p>` : ''}</form>${legalLinks()}${promoHtml(l.kind)}</div>`;
  document.getElementById('suName')?.focus();
}

async function finishLink(form: HTMLFormElement) {
  const token = form.dataset.token!, kind = form.dataset.kind!;
  const val = (id: string) => (document.getElementById(id) as HTMLInputElement | null)?.value.trim() || undefined;
  try {
    const start = await auth.registerOptions({ token, displayName: val('suName'), email: val('suEmail') });
    const response = await startRegistration({ optionsJSON: start.options as never });
    const r = await auth.registerVerify({ flowId: start.flowId, response: response as never });
    if (form.dataset.appurl) {
      // They were on their way into a connected app (the slalom app): finish signing in there.
      $('#app').innerHTML = `<div class="gate"><h1><span class="spin"></span> Taking you back to ${esc(form.dataset.app)}</h1></div>`;
      location.replace(`${form.dataset.appurl}/auth/sign-in`);
      return;
    }
    toast(kind === 'recovery' ? `Passkey added. Welcome back, ${r.user.displayName}.` : `Welcome, ${r.user.displayName}. You're signed in.`);
    await afterSignIn(r.user);
  } catch (e) {
    toast(/InvalidStateError|already registered/.test(String(e)) ? 'This device already has a passkey for this account. Sign in with it instead.' : errText(e));
  }
}

const when = (iso: string | null) => iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'never';
const deviceOf = (ua: string | null) => {
  if (!ua) return 'Unknown browser';
  const b = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const o = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  return o ? `${b} on ${o}` : b;
};

async function showAccount() {
  document.title = 'Account';
  const head = header('<p class="crumbs"><a href="#/">Dashboard</a></p><h1>Account</h1>');
  let keys: Passkey[], sess: Session[], aiKeys: PersonalKey[], appsIn: AppAccess[];
  try {
    [keys, sess, aiKeys, appsIn] = await Promise.all([auth.passkeys(), auth.sessions(), api.personalKeys(), api.appAccess()]);
  } catch (e) {
    $('#app').innerHTML = head + `<p class="err">${esc(errText(e))}</p>`;
    return;
  }
  $('#app').innerHTML = head + `
  <form id="meForm" class="grp acctme"><label class="lab" for="meName">Your name</label><input id="meName" required maxlength="60" value="${esc(me!.displayName)}">
  <button>Save</button><span class="q">${esc(me!.email)} · ${me!.role === 'admin' ? 'operator' : 'user'} · your name is shown on every change you make</span></form>
  <h2 class="h2">Passkeys</h2>
  <p class="q">Each passkey signs you in from one device or password manager. Add one for each device you use, so losing one doesn't lock you out.</p>
  <table class="evlist acct"><thead><tr><th>Name</th><th>Kind</th><th>Added</th><th>Last used</th><th></th></tr></thead><tbody>
  ${keys.map((k) => `<tr><td><input class="pkname" data-pkname="${esc(k.id)}" value="${esc(k.name)}" maxlength="60" aria-label="Passkey name"></td><td>${k.deviceType === 'multiDevice' ? 'synced' : 'this device only'}</td><td>${when(k.createdAt)}</td><td>${when(k.lastUsedAt)}</td><td>${keys.length > 1 ? `<button data-rmkey="${esc(k.id)}">Remove</button>` : '<span class="q" title="Add another passkey first">only one</span>'}</td></tr>`).join('')}
  </tbody></table>
  <div class="grp" style="margin:8px 0 20px"><button class="on" id="addkey">Add a passkey</button></div>
  <h2 class="h2">Signed in</h2>
  <table class="evlist acct"><thead><tr><th>Browser</th><th>Signed in</th><th>Last active</th><th></th></tr></thead><tbody>
  ${sess.map((x) => `<tr><td>${esc(deviceOf(x.userAgent))}</td><td>${when(x.createdAt)}</td><td>${when(x.lastSeenAt)}</td><td>${x.current ? '<span class="pill">this browser</span>' : `<button data-endsess="${esc(x.id)}">Sign out</button>`}</td></tr>`).join('')}
  </tbody></table>
  ${appsIn.length ? `<h2 class="h2">Apps that can change your uploaders and sites</h2>
  <p class="q">You signed in to these with your Apturo account, so you can add and look after your uploaders, and change sites, there too. Nothing else here is open to them.</p>
  <table class="evlist acct"><thead><tr><th>App</th><th>Until</th><th></th></tr></thead><tbody>
  ${appsIn.map((a) => `<tr><td>${a.url ? `<a href="${esc(a.url)}">${esc(a.name)}</a>` : esc(a.name)}</td><td>${when(a.until)}, or you sign out there</td><td><button data-rmapp="${esc(a.clientId)}">Stop</button></td></tr>`).join('')}
  </tbody></table>` : ''}
  <h2 class="h2">Keys for AI assistants</h2>
  <p class="q">A key lets Claude or another AI assistant (an MCP client) work with your events as you: make start lists from your spreadsheets, create events and read results. It can do only what you can, can't sign in here, and can't run a race. Its changes show your name and the key's, and can be undone on the race sheet.</p>
  ${aiKeys.length ? `<table class="evlist acct"><thead><tr><th>Name</th><th>Key</th><th>Access</th><th>Made</th><th>Last used</th><th></th></tr></thead><tbody>
  ${aiKeys.map((k) => `<tr><td>${esc(k.name)}</td><td><code>${esc(k.prefix)}_…</code></td><td>${k.readOnly ? 'read only' : 'read and change'}</td><td>${when(k.createdAt)}</td><td>${when(k.lastUsedAt)}</td><td><button data-rmaik="${esc(k.id)}" data-aikname="${esc(k.name)}">Revoke</button></td></tr>`).join('')}
  </tbody></table>` : ''}
  <form id="aikForm" class="grp" style="margin:8px 0 20px"><input id="aikName" maxlength="40" required placeholder="e.g. Claude on my laptop" aria-label="Key name" autocomplete="off"><label class="q"><input type="checkbox" id="aikRo"> Read only</label><button class="on">Make a key</button></form>
  <h2 class="h2">Delete your account</h2>
  <p class="q">Your email, passkeys and sign-ins are deleted and you can't sign in again. Your name stays on changes you made, because they're part of the race record. You can't delete your account while you're the only admin of an uploader or the only lead of an event.</p>
  <div class="grp"><button id="delacct" class="stop">Delete my account</button></div>${legalLinks()}`;
}

/**
 * Connected apps (operators, network mode): read-only keys for apps that follow this ledger,
 * such as the slalom app. A key reads impulses and uploaders, every uploader or chosen ones.
 */
async function showApps() {
  document.title = 'Connected apps';
  const head = header('<p class="crumbs"><a href="#/">Dashboard</a></p><h1>Connected apps</h1>');
  let keys: ReadKey[], ups: UploaderWithKeys[];
  try {
    [keys, ups] = await Promise.all([api.readKeys(), ledger.listUploaders()]);
  } catch (e) {
    $('#app').innerHTML = head + `<p class="err">${esc(errText(e))}</p>`;
    return;
  }
  const reads = (k: ReadKey) => (k.allUploaders ? 'every uploader' : k.uploaders.map((u) => esc(u.name)).join(', ') || 'no uploaders left');
  $('#app').innerHTML = head + `
  <p class="q">Connect an app that follows this ledger, such as the slalom app, with a <b>read-only key</b>. The key can read impulses and uploaders and nothing else: not events, not the console, and it can't post impulses. Apturo's own hosted apps are connected already and need no key here.</p>
  ${keys.length ? `<table class="evlist acct"><thead><tr><th>Name</th><th>Key</th><th>Reads</th><th>Made</th><th>Last used</th><th></th></tr></thead><tbody>
  ${keys.map((k) => `<tr><td>${esc(k.name)}${k.appUrl ? `<br><span class="q">Signs people in at ${esc(k.appUrl)}${k.manageUploaders ? ', and looks after uploaders for them' : ''}</span>` : ''}</td><td><code>${esc(k.prefix)}_…</code></td><td>${reads(k)}</td><td>${when(k.createdAt)}${k.createdBy ? ` by ${esc(k.createdBy)}` : ''}</td><td>${when(k.lastUsedAt)}</td><td><button data-rmrk="${esc(k.id)}" data-rkname="${esc(k.name)}">Revoke</button></td></tr>`).join('')}
  </tbody></table>` : '<p class="q">No apps are connected yet.</p>'}
  <h2 class="h2">Connect an app</h2>
  <form id="rkForm" class="flex flex-col gap-3" style="max-width:560px;margin-bottom:20px">
    <input id="rkName" maxlength="60" required placeholder="e.g. Slalom app on the club laptop" aria-label="App name" autocomplete="off">
    <label class="q"><input type="radio" name="rkAll" value="all" checked> Every uploader, now and later</label>
    <label class="q"><input type="radio" name="rkAll" value="some"> Only these uploaders:</label>
    <div id="rkUps" class="flex flex-col gap-1" style="padding-left:24px">
      ${ups.map((u) => `<label class="q"><input type="checkbox" data-rkup="${esc(u.id)}"> ${esc(u.name)}</label>`).join('') || '<span class="q">No uploaders yet.</span>'}
    </div>
    ${appMode === 'network' ? `<label class="lab" for="rkUrl">The app's address, to let people sign in to it with their accounts here (optional)</label>
    <input id="rkUrl" maxlength="200" placeholder="e.g. https://slalom.example.org" aria-label="The app's address" autocomplete="off">
    <p class="q">With an address, people sign in to the app with their accounts and passkeys here, and it gets their name and email. </p>
    <label class="q"><input type="checkbox" id="rkManage"> It may also add and look after uploaders, and change sites, for the people signed in to it (needs the address). Tick this for the slalom app.</label>` : ''}
    <div class="grp"><button class="on">Make a read-only key</button></div>
  </form>${legalLinks()}`;
}

async function makeReadKey() {
  const name = $<HTMLInputElement>('#rkName').value.trim();
  const all = (document.querySelector('input[name=rkAll]:checked') as HTMLInputElement | null)?.value !== 'some';
  const uploaderIds = [...document.querySelectorAll<HTMLInputElement>('input[data-rkup]:checked')].map((x) => x.dataset.rkup!);
  if (!all && !uploaderIds.length) { toast('Tick at least one uploader, or choose every uploader.'); return; }
  try {
    const appUrl = document.querySelector<HTMLInputElement>('#rkUrl')?.value.trim() || null;
    const r = await api.createReadKey({ name, allUploaders: all, uploaderIds: all ? [] : uploaderIds, appUrl, manageUploaders: !!document.querySelector<HTMLInputElement>('#rkManage')?.checked });
    void showApps();
    ask('Your new read-only key', `<p><b>This is the only time the whole key is shown.</b> Paste it into the app now; if it's lost, revoke it and make another.</p>
      <code class="keybox" id="rkKey">${esc(r.secret)}</code><div class="grp"><button type="button" data-copyfrom="rkKey">Copy the key</button></div>
      <p class="q">In the app, the ledger's address is <code>${esc(location.origin)}</code>.${r.key.appUrl ? ` The app signs people in with the same key: set its own address (<code>${esc(r.key.appUrl)}</code>) as its public URL.` : ''}</p>`, 'Done', () => undefined);
  } catch (e) {
    toast(errText(e));
  }
}

/** Make a key for an AI assistant, then show it once with how to connect. Needs a recent passkey sign-in. */
async function makeAiKey(name: string, readOnly: boolean, retried = false): Promise<void> {
  try {
    const r = await api.createPersonalKey({ name, readOnly });
    void showAccount();
    showNewKey(r.secret, readOnly);
  } catch (e) {
    if (!retried && e instanceof LedgerError && e.status === 403 && /Sign in again/.test(errText(e))) {
      toast('For safety, confirm it\'s you with your passkey first.');
      try { await reauth(); } catch (x) { toast(errText(x)); return; }
      return makeAiKey(name, readOnly, true);
    }
    toast(errText(e));
  }
}

function showNewKey(secret: string, readOnly: boolean) {
  const url = `${location.origin}/mcp`;
  const httpsOnly = !location.origin.startsWith('https:');
  ask('Your new key', `<p><b>This is the only time the whole key is shown.</b> Set up your assistant now; if the key is lost, revoke it and make another.${readOnly ? ' It can only read.' : ''}</p>
    <code class="keybox" id="nkKey">${esc(secret)}</code><div class="grp"><button type="button" data-copyfrom="nkKey">Copy the key</button></div>
    <h3 class="h3">Claude Code</h3><p class="q">Run this in a terminal:</p>
    <code class="keybox" id="nkCC">claude mcp add --transport http apturo ${esc(url)} --header "Authorization: Bearer ${esc(secret)}"</code><div class="grp"><button type="button" data-copyfrom="nkCC">Copy</button></div>
    <h3 class="h3">Claude on the web or the desktop app</h3><p class="q">Settings › Connectors › Add custom connector. Server URL <code>${esc(url)}</code>, no sign-in, and a request header <code>Authorization</code> with the value <code>Bearer</code> followed by the key. Only on a personal plan: on a Team or Enterprise plan the key would be shared by everyone in it.${httpsOnly ? ' Claude on the web can only reach a ledger on the internet over https, so this ledger needs Claude Code.' : ''}</p>
    <h3 class="h3">Other assistants</h3><p class="q">Any MCP client that can send a header: server URL <code>${esc(url)}</code> (Streamable HTTP), header <code>Authorization: Bearer</code> and the key. ChatGPT can't send keys yet.</p>`, 'Done', () => undefined);
}

function deleteAccount(retried = false) {
  const go = async (again: boolean): Promise<void> => {
    try {
      await auth.deleteMe();
      me = null;
      toast('Your account has been deleted.');
      location.hash = '#/';
      void route();
    } catch (e) {
      if (!again && e instanceof AuthError && e.status === 403 && /Sign in again/.test(e.message)) {
        toast('For safety, confirm it\'s you with your passkey first.');
        try { await reauth(); } catch (x) { toast(errText(x)); return; }
        return go(true);
      }
      toast(errText(e));
    }
  };
  if (retried) { void go(true); return; }
  ask('Delete your account?', `<p>This can't be undone. Your email (${esc(me!.email)}), passkeys and sign-ins go, and you're signed out everywhere.</p><p class="q">Your name stays on changes you made to races.</p>`,
    'Delete my account', () => void go(false));
}

/** Sign in again with a passkey (no change of page), e.g. before adding another passkey. */
async function reauth(): Promise<void> {
  const start = await auth.loginOptions();
  const response = await startAuthentication({ optionsJSON: start.options as never });
  const r = await auth.loginVerify({ flowId: start.flowId, response: response as never });
  const m = await auth.me();
  me = m.user ?? r.user;
  sessionId = m.sessionId;
}

async function addPasskey(retried = false) {
  try {
    const start = await auth.registerOptions({});
    const response = await startRegistration({ optionsJSON: start.options as never });
    await auth.registerVerify({ flowId: start.flowId, response: response as never });
    toast('Passkey added. You can rename it in the list.');
    void showAccount();
  } catch (e) {
    if (!retried && e instanceof AuthError && e.status === 403 && /Sign in again/.test(e.message)) {
      toast('For safety, confirm it\'s you with one of your passkeys first.');
      try {
        await reauth();
      } catch (x) {
        toast(errText(x));
        return;
      }
      return addPasskey(true);
    }
    toast(/InvalidStateError|already registered/.test(String(e)) ? 'This device already has a passkey for your account.' : errText(e));
  }
}

function removePasskey(id: string) {
  ask('Remove this passkey?', '<p>You won\'t be able to sign in with it any more. Your other passkeys keep working.</p>', 'Remove', () => {
    void auth.deletePasskey(id).then(() => { toast('Passkey removed'); void showAccount(); }, (e) => toast(errText(e)));
  });
}

// ---------- people (operators) ----------
const roleText = (r: string) => r === 'admin' ? 'operator' : 'user';
/** The last link made on the People page, shown so it can be copied if the email didn't arrive. */
let lastLink: { what: string; to: string; sent: LinkSent } | null = null;

async function showPeople() {
  document.title = 'People';
  const head = header('<p class="crumbs"><a href="#/">Dashboard</a></p><h1>People</h1>') + '<p class="q"><a href="#/audit">Audit log</a>: sign-ins, invites, role changes, uploaders, sites and organisations.</p>';
  let people: SiteUser[], invites: Invite[];
  try {
    [people, invites] = await Promise.all([auth.users(), auth.invites()]);
  } catch (e) {
    $('#app').innerHTML = head + `<p class="err">${esc(errText(e))}</p>`;
    return;
  }
  const linkBox = lastLink ? `<div class="panel linkbox${lastLink.sent.emailed ? '' : ' bad'}">
    <p>${lastLink.sent.emailed
      ? `${esc(lastLink.what)} emailed to <b>${esc(lastLink.to)}</b>.`
      : `<b>The email to ${esc(lastLink.to)} could not be sent</b>: ${esc(lastLink.sent.emailError ?? '')}. The link still works: copy it and send it another way.`}
    It works once and expires ${esc(when(lastLink.sent.expiresAt))}.</p>
    <div class="grp"><input readonly class="linkurl" value="${esc(lastLink.sent.url)}" aria-label="Link"><button id="copylink">Copy link</button><button id="hidelink">Done</button></div></div>` : '';
  const active = people.filter((u) => !u.removedAt), removed = people.filter((u) => u.removedAt);
  const row = (u: SiteUser) => {
    const self = u.id === me?.id;
    return `<tr class="${u.removedAt ? 'gone' : ''}"><td><b>${esc(u.displayName)}</b>${self ? ' <span class="pill">you</span>' : ''}</td><td>${esc(u.email)}</td>
    <td>${u.removedAt ? roleText(u.role) : `<select data-urole="${esc(u.id)}" aria-label="Role for ${esc(u.displayName)}"><option value="user"${u.role === 'user' ? ' selected' : ''}>user</option><option value="admin"${u.role === 'admin' ? ' selected' : ''}>operator</option></select>`}</td>
    <td>${u.passkeys}</td><td>${when(u.lastSignInAt)}</td>
    <td class="acts">${u.removedAt
      ? `<span class="q">removed ${esc(when(u.removedAt))}</span><button data-restore="${esc(u.id)}">Restore</button>`
      : `<button data-sendrec="${esc(u.id)}" title="Email them a link to add a new passkey">Send recovery link</button>${self ? '' : `<button data-rmuser="${esc(u.id)}">Remove</button>`}`}</td></tr>`;
  };
  $('#app').innerHTML = head + `
  <form id="inviteForm" class="panel invf"><b>Invite someone</b>
  <input id="invEmail" type="email" required maxlength="200" placeholder="their email address" aria-label="Email">
  <select id="invRole" aria-label="Role"><option value="user">user</option><option value="admin">operator</option></select>
  <button class="on">Send invite</button>
  <span class="q">Users create events and run the races they're part of. Operators also manage people, and can open and change everything.</span></form>
  ${linkBox}
  ${invites.length ? `<h2 class="h2">Invited, not joined yet</h2>
  <table class="evlist acct"><thead><tr><th>Email</th><th>Role</th><th>Invited by</th><th>Expires</th><th></th></tr></thead><tbody>
  ${invites.map((i) => `<tr><td>${esc(i.email)}</td><td>${roleText(i.role)}</td><td>${esc(i.invitedBy ?? '')}</td><td>${i.expired ? '<span class="err">expired</span>' : when(i.expiresAt)}</td>
    <td class="acts"><button data-resend="${esc(i.id)}">${i.expired ? 'Send again' : 'Resend'}</button><button data-revoke="${esc(i.id)}">Cancel invite</button></td></tr>`).join('')}
  </tbody></table>` : ''}
  <h2 class="h2">People</h2>
  <table class="evlist acct"><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Passkeys</th><th>Last sign-in</th><th></th></tr></thead><tbody>
  ${active.map(row).join('')}${removed.map(row).join('')}
  </tbody></table>`;
}

async function invite() {
  const email = $<HTMLInputElement>('#invEmail').value.trim(), role = $<HTMLSelectElement>('#invRole').value as 'user' | 'admin';
  try {
    const r = await auth.invite({ email, role });
    lastLink = { what: 'Invite', to: r.invite.email, sent: r };
    void showPeople();
  } catch (e) {
    toast(errText(e));
  }
}

function peopleAction(p: Promise<unknown>, done: string) {
  void p.then(() => { if (done) toast(done); void showPeople(); }, (e) => toast(errText(e)));
}

// ---------- audit log (operators) ----------
let auditRows: AuditEntry[] = [];
const AUDIT_TEXT: Record<string, string> = {
  'setup.link': 'Setup link made', 'account.created': 'Account created', 'passkey.added': 'Passkey added', 'passkey.removed': 'Passkey removed',
  signin: 'Signed in', 'signin.failed': 'Sign-in failed', 'session.ended': 'Signed out', 'user.renamed': 'Name changed', 'user.role': 'Role changed',
  'user.removed': 'Removed from the site', 'user.restored': 'Restored', 'invite.sent': 'Invite sent', 'invite.revoked': 'Invite cancelled',
  'invite.note': 'Told about an earlier invite', 'recovery.requested': 'Recovery asked for', 'recovery.sent': 'Recovery link sent', 'recovery.used': 'Recovered with a new passkey',
  'source.created': 'Uploader added', 'uploader.created': 'Uploader registered', 'uploader.updated': 'Uploader changed', 'uploader.cloned': 'Uploader cloned',
  'uploader.admin.added': 'Uploader admin added', 'uploader.admin.removed': 'Uploader admin removed', 'key.created': 'Uploader key made', 'key.revoked': 'Uploader key revoked',
  'site.created': 'Site added', 'site.updated': 'Site changed', 'site.config.created': 'Configuration made', 'site.config.changed': 'Configuration changed',
  'site.config.restored': 'Configuration restored', 'site.config.deleted': 'Configuration deleted', 'event.person.added': 'Added to an event',
  'event.person.role': 'Event role changed', 'event.person.removed': 'Taken off an event', 'event.invited': 'Invited to an event', 'event.invite.cancelled': 'Event invite cancelled', 'event.invite.accepted': 'Event invitation accepted', 'event.invite.declined': 'Event invitation declined',
  'signup.requested': 'Sign-up asked for', 'account.deleted': 'Account deleted', 'organisation.created': 'Organisation created',
  'organisation.renamed': 'Organisation renamed', 'organisation.merged': 'Organisations merged', 'organisation.deleted': 'Organisation deleted',
  'uploader.paired': 'Uploader added with a pairing code', 'key.paired': 'Device connected to an uploader', 'uploader.registered': 'Uploader registered itself', 'event.updated': 'Event details changed',
  'read-key.created': 'App connected', 'read-key.revoked': 'App disconnected', 'sign-in.app': 'Signed in to a connected app',
};

async function showAudit(more = false) {
  document.title = 'Audit log';
  const head = header('<p class="crumbs"><a href="#/">Dashboard</a> › <a href="#/people">People</a></p><h1>Audit log</h1>');
  try {
    const page = await auth.audit(more ? auditRows.at(-1)?.id : undefined);
    auditRows = more ? [...auditRows, ...page] : page;
    if (more && !page.length) toast('That\'s everything');
  } catch (e) {
    $('#app').innerHTML = head + `<p class="err">${esc(errText(e))}</p>`;
    return;
  }
  const detail = (d: Record<string, unknown> | null) => d ? Object.entries(d).map(([k, v]) => `${esc(k)}: ${esc(typeof v === 'string' ? v : JSON.stringify(v))}`).join(' · ') : '';
  $('#app').innerHTML = head + `<p class="q">Newest first. Entries can't be changed or deleted.</p>
  <table class="evlist acct audit"><thead><tr><th>When</th><th>What</th><th>Who</th><th>About</th><th>Details</th><th>From</th></tr></thead><tbody>
  ${auditRows.map((r) => `<tr><td>${esc(new Date(r.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' }))}</td><td>${esc(AUDIT_TEXT[r.kind] ?? r.kind)}</td>
    <td>${esc(r.actorName ?? '')}</td><td>${esc(r.subject ?? '')}</td><td class="q">${detail(r.detail)}</td><td class="q" title="${esc(r.userAgent ?? '')}">${esc(r.ip ?? '')}</td></tr>`).join('')}
  </tbody></table>
  <div class="grp" style="margin-top:10px"><button id="auditMore">Older entries</button></div>`;
}

// ---------- sites and uploaders (places.ts) ----------
const places = initPlaces({
  $, esc, toast, errText, ask, copy, header, api, ledger, bgApi, bgLedger, me: () => me, mode: () => appMode, actor: () => actor || null,
  // The race sheet's ready check keeps its own list: update it in place rather than reopening the sheet.
  apps: connectedApps,
  onUploaderChanged: (u) => {
    void refreshProblems(true); // the nav's count of uploaders needing a look
    if (!ev) return false;
    ev.uploaders = ev.uploaders.map((x) => (x.id === u.id ? u : x));
    render();
    return true;
  },
});

// ---------- routing ----------
async function route() {
  closeEvent();
  await modeReady;
  if (location.hash === '#/privacy' || location.hash === '#/terms') { layout('bare'); void showLegal(location.hash.slice(2) as 'privacy' | 'terms'); return; }
  if (appMode === 'network') {
    const link = /^#\/(setup|invite|recover|signup)\/([A-Za-z0-9_-]+)/.exec(location.hash);
    if (link) { layout('bare'); void showLink(link[1] as 'setup' | 'invite' | 'recover' | 'signup', link[2]!); return; }
    const to = /^#\/sign-in-to\/([0-9a-f-]{36})$/.exec(location.hash);
    if (to) { layout('bare'); void signInTo(to[1]!); return; }
    const pair = /^#\/pair\/([A-Za-z0-9-]{4,20})$/.exec(location.hash);
    if (pair && !me) localStorage.setItem(PAIR_KEY, JSON.stringify({ code: pair[1], at: Date.now() }));
    if (!me) { layout('bare'); showSignIn(); return; }
    if (pair) { localStorage.removeItem(PAIR_KEY); layout('bare'); places.showPair(pair[1]!); return; }
  } else if (!actor || changingName) { layout('bare'); showNameGate(); return; }
  const m = /^#\/events\/([0-9a-f-]{36})/.exec(location.hash);
  layout(m ? 'wide' : 'nav', { mode: appMode, me, actor, problems: problemCount, dashboard: true });
  if (!m) void refreshProblems();
  if (appMode === 'network' && me) {
    if (location.hash === '#/account') { void showAccount(); return; }
    if (location.hash === '#/people' && me.role === 'admin') { void showPeople(); return; }
    if (location.hash === '#/audit' && me.role === 'admin') { void showAudit(); return; }
    if (location.hash === '#/apps' && me.role === 'admin') { void showApps(); return; }
  }
  if (places.route(location.hash)) return;
  if (m) { autoOpen = false; void openEvent(m[1]!); }
  else if (location.hash.startsWith('#/events')) void showList();
  else void dashboard.show();
}

const dashboard = initDashboard({
  api, ledger, bgApi, bgLedger, me: () => me, mode: () => appMode, actor: () => actor,
  passkeys: async () => (await auth.passkeys()).length,
  firstVisit: () => { const first = autoOpen; autoOpen = false; return first; },
});

/** The red count on Uploaders: yours that need looking at. Checked at most every 30 s, in the background. */
let problemCount = 0;
let problemsAt = 0;
async function refreshProblems(now = false) {
  if (!now && Date.now() - problemsAt < 30_000) return;
  problemsAt = Date.now();
  try {
    const list = await bgLedger.listUploaders();
    problemCount = list.filter((u) => needsLooking(u, appMode === 'network' ? me?.id ?? null : null)).length;
    setProblems(problemCount);
  } catch { /* asleep or offline: keep the last count */ }
}
window.addEventListener('hashchange', () => void route());

// ---------- event list ----------
let events: EventSummary[] = [];
let listSites: SiteSummary[] = [];
let listFilter = '';
/** Connected apps people can open: where a slalom race is run instead. */
let slalomApps: { name: string; url: string }[] = [];
/** Invitations to events waiting for you to accept (network mode). */
let invitations: Invitation[] = [];
/** Operators: every event, or just the ones they're on (the default, so other clubs' races don't drown theirs). */
let allEvents = localStorage.getItem('console.allEvents') === '1';
const isOperator = () => appMode === 'network' && me?.role === 'admin';

async function showList() {
  document.title = 'Events';
  $('#app').innerHTML = header('<p class="crumbs"><a href="#/">Dashboard</a></p><h1>Events</h1>') + '<p class="q">Loading…</p>';
  try {
    [events, listSites, invitations, slalomApps] = await Promise.all([
      api.list({ all: isOperator() && allEvents }), api.sites().catch(() => [] as SiteSummary[]),
      appMode === 'network' ? api.invitations().catch(() => [] as Invitation[]) : Promise.resolve([] as Invitation[]),
      connectedApps(),
    ]);
  } catch (e) {
    $('#app').innerHTML = header('<p class="crumbs"><a href="#/">Dashboard</a></p><h1>Events</h1>') + `<p class="err">Can't reach the ledger: ${esc(errText(e))}</p>`;
    return;
  }
  if (autoOpen) {
    autoOpen = false;
    // In local mode, go straight to the race that's running, if there's exactly one.
    const live = events.filter((e) => e.liveSetId), going = events.filter((e) => e.state === 'in progress');
    const run = live.length === 1 ? live[0] : live.length === 0 && going.length === 1 ? going[0] : undefined;
    if (appMode === 'local' && run) { location.replace(`#/events/${run.id}`); return; }
  }
  renderList();
}

function renderList() {
  const iso = todayIn(null);
  const f = listFilter.toLowerCase();
  const shown = events.filter((e) => !f || e.name.toLowerCase().includes(f) || (e.date ?? '').includes(f));
  const pill = (e: EventSummary) => e.archivedAt ? '<span class="pill finished" title="Only start, finish and elapsed times are kept">archived</span>'
    : e.liveSetId ? '<span class="pill live">live</span>'
    : `<span class="pill ${e.state === 'finished' ? 'finished' : ''}">${e.state}</span>`;
  $('#app').innerHTML = header('<p class="crumbs"><a href="#/">Dashboard</a></p><h1>Events</h1>') + `
  <p class="m-0 mb-4 max-w-3xl text-sm text-muted">An event here is a <b class="text-ink">simple timing event for any sport</b>: start lists, the times from your uploaders paired into elapsed times on a race sheet, and copied into Excel. It knows nothing about any sport's rules.</p>
  <section class="card mb-4 flex gap-3 p-4" aria-labelledby="slalomNote">
    <span class="flex size-9 shrink-0 items-center justify-center rounded-md bg-coach-soft text-coach" aria-hidden="true"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 8h.01M11 12h1v5h1"/></svg></span>
    <div class="flex min-w-0 flex-col gap-1">
      <h2 id="slalomNote" class="t-card m-0">Running a canoe slalom race?</h2>
      <p class="m-0 text-sm text-muted">Use <b class="text-ink">Apturo Slalom</b> for it, not an event here. It runs the whole race (entries, start lists, judges' penalties and results) and gets its times from these same uploaders. Set each race up in one place only.</p>
      ${slalomApps.length ? `<p class="m-0 flex flex-wrap gap-2">${slalomApps.map((a) => `<a class="btn btn-secondary h-9 px-3" href="${esc(a.url)}">Open ${esc(a.name)}</a>`).join('')}</p>`
    : '<p class="m-0 text-xs text-subtle">Ask whoever runs this ledger for its address.</p>'}
    </div>
  </section>
  ${invitations.length ? `<div class="panel invites"><b>Invitations</b>${invitations.map((i) => `<div class="inv"><span><b>${esc(i.invitedBy ?? 'Someone')}</b> invited you to help run <b>${esc(i.eventName)}</b>${i.eventDate ? ` (${esc(i.eventDate)})` : ''} as ${i.role === 'lead' ? 'a lead' : 'an official'}.</span>
    <span class="grp"><button data-invno="${esc(i.id)}">Decline</button><button class="on" data-invyes="${esc(i.id)}">Accept</button></span></div>`).join('')}
    <p class="q">Only accept invitations from people you know.</p></div>` : ''}
  <div class="panel"><form class="form" id="newEv">
    <span class="lab">New event</span>
    <input name="name" placeholder="Name, e.g. Club race" required maxlength="120" aria-label="Event name">
    <input name="date" type="date" value="${iso}" aria-label="Date" data-auto="1">
    <select name="setup" aria-label="Setup" title="Where it's held: a site configuration gives the event its uploaders and columns, ready to go"><option value="">Fresh setup</option>
      ${listSites.some((x) => x.configs.length) ? `<optgroup label="At a site">${[...listSites].sort((a, b) => Number(b.youRaced) - Number(a.youRaced) || a.name.localeCompare(b.name)).flatMap((x) => x.configs.map((c) => `<option value="cfg:${esc(c.id)}">${esc(x.name)} › ${esc(c.name)}</option>`)).join('')}</optgroup>` : ''}
      ${events.length ? `<optgroup label="Copy an earlier event">${events.map((e) => `<option value="ev:${esc(e.id)}">${esc(e.name)}${e.date ? ' (' + esc(e.date) + ')' : ''}</option>`).join('')}</optgroup>` : ''}
    </select>
    <button class="on">Create</button>
  </form></div>
  ${isOperator() ? `<div class="views" role="group" aria-label="Which events" style="margin-bottom:10px"><button id="evMine" class="${allEvents ? '' : 'on'}" aria-pressed="${!allEvents}">Your events</button><button id="evAll" class="${allEvents ? 'on' : ''}" aria-pressed="${allEvents}">All events</button></div>` : ''}
  <div class="panel"><input id="evSearch" type="search" placeholder="Search events" value="${esc(listFilter)}" aria-label="Search events" style="min-width:20em;padding:6px 8px;border:1px solid var(--line);border-radius:8px;background:var(--bg)"></div>
  ${shown.length ? groups(shown).map(([title, list]) => `${title ? `<h2 class="h2">${title}</h2>` : ''}<table class="evlist"><thead><tr><th>Event</th><th>Date</th><th>State</th>${appMode === 'network' ? '<th>You</th>' : ''}</tr></thead><tbody>${list.map((e) => `<tr><td><a href="#/events/${esc(e.id)}">${esc(e.name)}</a>${e.siteName ? ` <span class="q">at ${esc(e.siteName)}</span>` : ''}</td><td>${esc(e.date ?? '')}${zoneNote(e.timeZone)}</td><td>${pill(e)}</td>${appMode === 'network' ? `<td>${e.myRole ? `<span class="q">${e.myRole}</span>` : me?.role === 'admin' ? '<span class="q" title="Operators can open every event">operator</span>' : ''}</td>` : ''}</tr>`).join('')}</tbody></table>`).join('')
    : `<div class="evlist empty">${events.length ? 'No events match.' : appMode === 'network' ? "No events yet. Create one above, or ask an event's lead to add you." : 'No events yet. Create one above.'}</div>`}
`;
}

/** This browser's time zone. */
const myZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
/** " · Australia/Sydney" when an event's time zone isn't this browser's. */
const zoneNote = (tz: string | null) => (tz && tz !== myZone ? ` <span class="q" title="The event's time zone: its dates and 'today' are there">${esc(tz.replace(/_/g, ' '))}</span>` : '');

/**
 * Network mode lands on your running races first, then upcoming, then earlier
 * ones never finished, then finished. Each event's "today" is in its own time
 * zone. Local mode keeps one list.
 */
function groups(list: EventSummary[]): [string, EventSummary[]][] {
  if (appMode !== 'network') return [['', list]];
  const now = new Date();
  const by = (g: string) => list.filter((e) => eventGroup(e, now) === g);
  return ([
    ['Running now', by('running')], ['Upcoming', by('upcoming').reverse()],
    ['Earlier, not finished', by('unfinished')], ['Finished', by('finished')],
  ] as [string, EventSummary[]][]).filter(([, l]) => l.length);
}

/** The new-event form: a site configuration's date defaults to today at that site, until you change the date. */
document.addEventListener('change', (c) => {
  const t = c.target as HTMLInputElement;
  if (t.form?.id !== 'newEv') return;
  const date = t.form.querySelector<HTMLInputElement>('[name=date]')!;
  if (t === date) { date.dataset.auto = ''; return; }
  if (t.name !== 'setup' || !date.dataset.auto) return;
  const cfg = t.value.startsWith('cfg:') ? t.value.slice(4) : null;
  const site = cfg ? listSites.find((x) => x.configs.some((k) => k.id === cfg)) : null;
  date.value = todayIn(site?.timeZone);
});

// ---------- people on an event (network mode) ----------
/** Local mode, operators and the event's leads can finish, reopen and manage people. */
function canLead(): boolean {
  return appMode === 'local' || me?.role === 'admin' || ev?.detail.event.myRole === 'lead';
}
let pplLast: AddPersonResponse | null = null;
const roleSel = (attr: string, role: EventRole) => `<select ${attr}><option value="official"${role === 'official' ? ' selected' : ''}>official</option><option value="lead"${role === 'lead' ? ' selected' : ''}>lead</option></select>`;

async function showPeopleDlg() {
  if (!ev) return;
  const d = $<HTMLDialogElement>('#ppl');
  let p: EventPeople;
  try {
    p = await api.people(ev.id);
  } catch (x) {
    toast(errText(x));
    return;
  }
  const lead = canLead();
  const last = pplLast;
  const result = last ? `<div class="panel linkbox${last.emailed ? '' : ' bad'}"><p>${last.added
    ? `${esc(last.added.displayName)} is on the event${last.emailed ? ' and has been told by email' : last.emailError ? `. The email to tell them couldn't be sent: ${esc(last.emailError)}` : ''}.`
    : last.invited ? (last.emailed
      ? `Invite emailed to <b>${esc(last.invited.email)}</b>. They join the event when they accept it, or make an account.`
      : `<b>The invite to ${esc(last.invited.email)} could not be emailed</b>: ${esc(last.emailError ?? '')}. ${last.invited.url ? 'Copy the link and send it another way.' : 'Ask an operator to send it again from the People page.'}`) : ''}</p>
    ${last.invited?.url ? `<div class="grp"><input readonly class="linkurl" value="${esc(last.invited.url)}" aria-label="Invite link"><button id="pplCopy">Copy link</button></div>` : ''}</div>` : '';
  $('#pplB').innerHTML = `
  <p class="q">Leads run the event and manage its people, and can finish and reopen it. Officials run the race sheet. Operators can open every event.</p>
  <table class="evlist acct"><thead><tr><th>Name</th><th>Email</th><th>Role</th>${lead ? '<th></th>' : ''}</tr></thead><tbody>
  ${p.people.map((x) => `<tr><td><b>${esc(x.displayName)}</b>${x.userId === me?.id ? ' <span class="pill">you</span>' : ''}</td><td>${esc(x.email)}</td>
    <td>${lead ? roleSel(`data-evrole="${esc(x.userId)}" aria-label="Role for ${esc(x.displayName)}"`, x.role) : x.role}</td>${lead ? `<td class="acts"><button data-evrm="${esc(x.userId)}">Take off</button></td>` : ''}</tr>`).join('') || `<tr><td colspan="4" class="q">No one yet.</td></tr>`}
  </tbody></table>
  ${p.invites.length ? `<h3 class="h3">Invited, not joined yet</h3><table class="evlist acct"><tbody>${p.invites.map((i) => `<tr><td>${esc(i.email)}</td><td>${i.role}</td><td class="q">invited by ${esc(i.invitedBy ?? 'an admin')}</td>${lead ? `<td class="acts"><button data-evinv="${esc(i.id)}">Cancel invite</button></td>` : ''}</tr>`).join('')}</tbody></table>` : ''}
  ${lead ? `<form id="pplAdd" class="panel invf"><b>Add someone</b>
    <select id="pplWho" aria-label="Person"><option value="">Someone new, by email…</option>${p.others.map((o) => `<option value="${esc(o.id)}">${esc(o.displayName)} (${esc(o.email)})</option>`).join('')}</select>
    <input id="pplEmail" type="email" maxlength="200" placeholder="their email address" aria-label="Email">
    ${roleSel('id="pplRole" aria-label="Role"', 'official')}<button class="on">Add</button>
    <span class="q">The list has people you've worked with on an event or uploader: they join straight away. Anyone else gets an email and joins when they accept.</span></form>` : ''}
  ${result}`;
  syncPplEmail();
  if (!d.open) d.showModal();
}

function syncPplEmail() {
  const who = document.getElementById('pplWho') as HTMLSelectElement | null;
  const email = document.getElementById('pplEmail') as HTMLInputElement | null;
  if (who && email) { email.hidden = !!who.value; email.required = !who.value; }
}

async function addPerson() {
  const who = $<HTMLSelectElement>('#pplWho').value, email = $<HTMLInputElement>('#pplEmail').value.trim();
  const role = $<HTMLSelectElement>('#pplRole').value as EventRole;
  try {
    pplLast = await api.addPerson(ev!.id, who ? { userId: who, role } : { email, role });
    void showPeopleDlg();
  } catch (x) {
    toast(errText(x));
  }
}

function pplAction(p: Promise<unknown>, done: string) {
  void p.then(() => { toast(done); void showPeopleDlg(); }, (x) => { toast(errText(x)); void showPeopleDlg(); });
}

// ---------- the open event ----------
interface Ev {
  id: string;
  detail: EventDetail;
  log: ActionEntry[];
  seen: Set<string>;
  imps: SheetImpulse[];
  raw: Map<string, Impulse>;
  /** Carries times on past midnight for overnight and multi-day events. */
  timeline: Timeline;
  state: SheetState;
  view: string | null;
  R: Replay | null;
  abort: AbortController;
  connected: boolean;
  /** The ledger went to sleep while this was open (nobody was using it). */
  asleep?: boolean;
  uploaders: UploaderWithKeys[];
  /** Uploaders live on events right now (for "also live on …"). */
  liveOn: LiveUploader[];
  /** Channel (uploader/channel) -> its newest device impulse and when it was received, for the ready check. */
  lastFired: Map<string, { seq: string; ms: number }>;
  /** Test impulses from uploaders' Test buttons: shown in the Activity view and the ready check, never on a sheet. */
  tests: Impulse[];
  /** Boats on the course when the live set went live (worked out once per change). */
  onCourse?: { key: string; starts: Crossing[] };
}
let ev: Ev | null = null;
let mode: 'sheet' | 'act' = 'sheet';
let sel: string | null = null;
let cellSel: { row: string; pt: string } | null = null;
let keyText = '', keyErr = '';
let showHidden = false;
let beep = false;
let actFrom = 0n;
const recent = new Map<string, number>();
let renderQueued = false;

function closeEvent() {
  ev?.abort.abort();
  ev = null;
  sel = null; cellSel = null; keyText = keyErr = ''; showHidden = false; mode = 'sheet';
}

async function openEvent(id: string) {
  $('#app').innerHTML = wideHeader('<p class="crumbs"><a href="#/">Dashboard</a> › <a href="#/events">Events</a></p><h1>Loading…</h1>');
  let detail: EventDetail, imps: Impulse[];
  try {
    [detail, imps] = await Promise.all([api.get(id), api.impulses(id)]);
  } catch (e) {
    $('#app').innerHTML = wideHeader('<p class="crumbs"><a href="#/">Dashboard</a> › <a href="#/events">Events</a></p><h1>Event</h1>') + `<p class="err">${esc(errText(e))}</p>`;
    return;
  }
  if (detail.archive) {
    const d = detail;
    showArchived($('#app'), d, `<p class="crumbs"><a href="#/">Dashboard</a> › <a href="#/events">Events</a> › ${esc(d.event.name)}${d.event.date ? ' · ' + esc(d.event.date) : ''}${d.event.siteId ? ` · <a href="#/sites/${esc(d.event.siteId)}">${esc(d.event.siteName ?? 'site')}</a>` : ''}</p>`, (t, l) => void copy(t, l));
    return;
  }
  const [uploaders, liveOn] = await Promise.all([
    ledger.listUploaders().catch(() => [] as UploaderWithKeys[]), api.liveUploaders().catch(() => [] as LiveUploader[]),
  ]);
  const e: Ev = {
    id, detail, log: [], seen: new Set(), imps: [], raw: new Map(), timeline: new Timeline(), state: foldLog([]), view: sessionStorage.getItem('console.view.' + id),
    R: null, abort: new AbortController(), connected: false, uploaders, liveOn, lastFired: new Map(), tests: [],
  };
  ev = e;
  addEntries(detail.actions, false);
  for (const i of imps) addImpulse(i, false);
  e.view = e.state.sets.some((s) => s.id === e.view) ? e.view : liveSetId(e.state) ?? e.state.sets[0]?.id ?? null;
  render();
  void follow(e);
}

/** Keep the event's live stream open, reconnecting from the last seqs seen. */
async function follow(e: Ev) {
  while (!e.abort.signal.aborted) {
    try {
      const imp = lastSeq(e) ?? e.detail.floorSeq;
      const act = e.log.at(-1)?.seq;
      e.connected = true;
      queueRender();
      await api.stream(e.id, { impulse: (i) => addImpulse(i, true), action: (a) => addEntries([a], true) },
        { impulseAfter: imp, actionAfter: act, signal: e.abort.signal });
    } catch (x) {
      // Taken off the event, or it's gone: stop following.
      if (x instanceof LedgerError && (x.status === 403 || x.status === 404) && !e.abort.signal.aborted) {
        toast(errText(x));
        location.hash = '#/';
        return;
      }
    }
    if (e.abort.signal.aborted) return;
    // Asleep: wait quietly without waking it (an open page mustn't keep it running for ever). An uploader
    // with times to deliver, or the Wake button, starts it again, and then this reconnects.
    if (await ledgerAsleep()) {
      e.connected = false;
      e.asleep = true;
      queueRender();
      while (!e.abort.signal.aborted && (await ledgerAsleep())) await new Promise((r) => setTimeout(r, 10_000));
      e.asleep = false;
      continue;
    }
    // Check access before reconnecting: a stream closed because you were taken off the event looks like a dropped connection.
    try { await api.get(e.id); } catch (x) {
      if (x instanceof LedgerError && (x.status === 403 || x.status === 404) && !e.abort.signal.aborted) {
        toast(errText(x));
        location.hash = '#/';
        return;
      }
    }
    e.connected = false;
    queueRender();
    await new Promise((r) => setTimeout(r, 2000));
  }
}

/** The newest impulse seen on this event, test or not. */
function lastSeq(e: Ev): string | undefined {
  const a = e.imps.at(-1)?.seq, b = e.tests.at(-1)?.seq;
  return a && b ? (BigInt(a) > BigInt(b) ? a : b) : a ?? b;
}

function addImpulse(i: Impulse, live: boolean) {
  if (!ev || ev.raw.has(i.seq)) return;
  ev.raw.set(i.seq, i);
  if (isTestImpulse(i)) {
    // Never on the sheet: not in imps, so no column, placement or Recover time ever sees it.
    ev.tests.push(i);
    ev.tests.sort((a, b) => (BigInt(a.seq) < BigInt(b.seq) ? -1 : 1));
    if (live) {
      recent.set(i.seq, performance.now());
      if (beep && mode === 'act') beepNow(i.channel);
      queueRender();
    }
    return;
  }
  const s = fromLedger(i, ev.timeline);
  insertBySeq(ev.imps, s);
  if (!i.flags.includes('keyed')) {
    const k = chanKey(i), ms = Date.parse(i.receivedAt), was = ev.lastFired.get(k);
    if (!was || BigInt(was.seq) < BigInt(i.seq)) ev.lastFired.set(k, { seq: i.seq, ms });
  }
  if (live) {
    recent.set(i.seq, performance.now());
    if (beep && mode === 'act') beepNow(i.channel);
    queueRender();
  }
}

/** The newest action this screen has: sent with every change, so the ledger can refuse one made on an out-of-date sheet. */
const seenSeq = (e: Ev) => e.log.at(-1)?.seq ?? '0';

/**
 * Someone else changed what this change was about first (the ledger's optimistic lock). Say who
 * and what, for long enough to read, and bring in their change now rather than waiting for the stream.
 */
function staleRefused(e: Ev, err: unknown): boolean {
  if (!(err instanceof LedgerError) || err.status !== 409) return false;
  const body = StaleConflict.safeParse(err.body);
  if (!body.success) return false;
  toast(body.data.message, 6000);
  void api.get(e.id).then((d) => { if (ev === e) { addEntries(d.actions, false); render(); } }).catch(() => {});
  return true;
}

function addEntries(list: ActionEntry[], live: boolean) {
  if (!ev) return;
  let added = false;
  for (const a of list) {
    if (ev.seen.has(a.seq)) continue;
    ev.seen.add(a.seq);
    ev.log.push(a);
    added = true;
  }
  if (!added) return;
  ev.log.sort((a, b) => (BigInt(a.seq) < BigInt(b.seq) ? -1 : 1));
  ev.state = foldLog(ev.log);
  if (live) queueRender();
}

function queueRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; if (ev) render(); });
}

/** Send one action. Its result also arrives on the stream; whichever comes first is applied. */
async function send(action: ActionInput, opts: { quiet?: boolean } = {}): Promise<ActionEntry[] | null> {
  const e = ev;
  if (!e) return null;
  if (e.state.finished && action.type !== 'status') { toast(FINISHED_MSG); return null; }
  try {
    const { entries, alsoFeeding } = await api.actFull(e.id, action, { seenSeq: seenSeq(e) });
    if (ev === e) { addEntries(entries, false); render(); }
    if (alsoFeeding.length) {
      toast(`Also feeding ${alsoFeeding.map((o) => `${o.name}${o.lead ? `, run by ${o.lead}` : ''}`).join('; ')}. Their race isn't affected; check you chose the right uploaders.`);
    }
    return entries;
  } catch (err) {
    if (staleRefused(e, err)) { if (ev === e) render(); return null; }
    if (err instanceof LedgerError && err.status === 409 && (err.body as LiveConflict | null)?.conflict) {
      const c = (err.body as LiveConflict).conflict;
      ask('Another of your events is live on this uploader', `<p><b>${esc(c.name)}</b> is live and gets the same uploader's impulses. An uploader feeds one of your live sets at a time.</p><p>Stop ${esc(c.name)} and make this set live?</p>`,
        `Stop ${c.name} and continue`, () => {
          void api.act(c.eventId, { type: 'live', setId: null })
            .then(() => send(action))
            .catch((x) => toast(errText(x)));
        });
      return null;
    }
    if (!opts.quiet) toast(errText(err));
    if (ev === e) render();
    return null;
  }
}

// ---------- derived values ----------
const viewSet = () => ev?.state.sets.find((s) => s.id === ev!.view) ?? null;

/**
 * Start times for the set you're looking at, from one boat on: set them from a first start and
 * an interval (a list pasted without times), or push them back (or forward) after a delay.
 * Boats already on the course and locked rows keep theirs. One change, so one Undo.
 */
function startTimesDlg(fromRowId: string | null, mode: 'set' | 'delay') {
  const e = ev, set = viewSet();
  if (!e || !set) return;
  if (e.state.finished) { toast(FINISHED_MSG); return; }
  if (!set.rows.length) { toast('Add the start list first.'); return; }
  const R = replay(e.state, set.id, e.imps);
  const started = (r: Row) => !!(R.start && R.cell(r.id, R.start.id));
  const firstWaiting = Math.max(0, set.rows.findIndex((r) => !r.locked && !started(r)));
  const from0 = fromRowId ? Math.max(0, set.rows.findIndex((r) => r.id === fromRowId)) : firstWaiting;
  const opt = (r: Row, i: number) => `<option value="${i}"${i === from0 ? ' selected' : ''}>Bib ${esc(r.bib)}${r.name ? ' · ' + esc(r.name) : ''}${r.sched ? ' · ' + esc(r.sched) : ''}${started(r) ? ' (started)' : ''}</option>`;
  ask('Start times', `
    <div class="stmode" role="radiogroup" aria-label="What to do">
      <label><input type="radio" name="stm" value="set"${mode === 'set' ? ' checked' : ''}> <span><b>Set start times</b> from a first start and an interval</span></label>
      <label><input type="radio" name="stm" value="delay"${mode === 'delay' ? ' checked' : ''}> <span><b>Delay</b>: push them back (or forward) by some minutes</span></label>
    </div>
    <label class="lab" for="stFrom">From</label>
    <select id="stFrom" class="stin">${set.rows.map(opt).join('')}</select>
    <div id="stSet" class="strow"${mode === 'set' ? '' : ' hidden'}>
      <label class="lab">First start <input id="stFirst" class="stin" autocomplete="off" inputmode="numeric" placeholder="10:00" value="${esc(set.rows[from0]?.sched.replace(/\.\d+$/, '') ?? '')}"></label>
      <label class="lab">Every <input id="stEvery" class="stin" autocomplete="off" inputmode="numeric" value="1:00"> min</label>
    </div>
    <div id="stDelay" class="strow"${mode === 'delay' ? '' : ' hidden'}>
      <label class="lab">By <input id="stBy" class="stin" autocomplete="off" inputmode="numeric" placeholder="10"> minutes</label>
      <span class="q">A minus number brings them forward.</span>
    </div>
    <p id="stPrev" class="q stprev"></p>
    <p class="q">That boat and every boat after it, in start order. Boats already on the course and locked rows keep their times. Undo puts them all back.</p>`,
  'Apply', () => {
    const c = changes();
    if (!c.length) return;
    const acts = c.map((x) => ({ type: 'row.update' as const, setId: set.id, rowId: x.rowId, patch: { sched: x.to } }));
    void send(acts.length === 1 ? acts[0]! : { type: 'many', actions: acts as never })
      .then((ok) => ok && toast(`${plural(c.length, 'start time')} ${modeNow() === 'delay' ? 'moved' : 'set'}, from bib ${c[0]!.bib} (${c[0]!.to}). Undo puts them back.`));
  });
  const d = $<HTMLDialogElement>('#ask');
  const okBtn = $<HTMLButtonElement>('#askOk');
  const val = (id: string) => $<HTMLInputElement>('#' + id).value;
  const modeNow = () => (document.querySelector<HTMLInputElement>('input[name="stm"]:checked')?.value === 'delay' ? 'delay' : 'set');
  const changes = (): SchedChange[] => {
    const from = Number(val('stFrom'));
    if (modeNow() === 'delay') {
      const by = parseMinutes(val('stBy'));
      return by === null || by === 0n ? [] : delayFrom(set.rows, from, by, started);
    }
    const first = parseClock(val('stFirst')), every = parseMinutes(val('stEvery'));
    return first === null || every === null || every < 0n ? [] : scheduleFrom(set.rows, from, first, every, started);
  };
  const update = () => {
    const m = modeNow();
    $('#stSet').hidden = m !== 'set';
    $('#stDelay').hidden = m !== 'delay';
    const c = changes();
    okBtn.disabled = !c.length;
    const show = (x: SchedChange) => `bib ${esc(x.bib)} ${m === 'delay' ? `${esc(x.from)} → ` : ''}<b>${esc(x.to)}</b>`;
    $('#stPrev').innerHTML = c.length
      ? `${plural(c.length, 'boat')}: ${(c.length > 4 ? [...c.slice(0, 3).map(show), '…', show(c.at(-1)!)] : c.map(show)).join(', ')}`
      : m === 'delay'
        ? (val('stBy').trim() ? 'Type the minutes, like 10, 1:30 or -5.' : 'How many minutes? For example 10.') + (delayFrom(set.rows, Number(val('stFrom')), 60_000_000n, started).length ? '' : ' None of these boats has a start time yet.')
        : 'Type the first start (like 10:00) and the gap between boats in minutes (1:00, 0:45, 1:30).';
  };
  d.querySelectorAll<HTMLElement>('input,select').forEach((el) => {
    el.oninput = update;
    el.onchange = update;
    // Enter would press the form's first button (Cancel): apply instead, once it's valid.
    el.onkeydown = (k) => { if (k.key === 'Enter') { k.preventDefault(); if (changes().length) d.close('ok'); } };
  });
  const done = d.onclose;
  d.onclose = (ev2) => { okBtn.disabled = false; done?.call(d, ev2); };
  update();
  $<HTMLInputElement>(mode === 'delay' ? '#stBy' : '#stFirst').focus();
}
/**
 * Number the bibs of the set you're looking at, from one boat on, in start order: from a first
 * bib, one apart, skipping bibs that have gone missing. Locked rows keep theirs. One Undo.
 */
function bibsDlg(fromRowId: string | null) {
  const e = ev, set = viewSet();
  if (!e || !set) return;
  if (e.state.finished) { toast(FINISHED_MSG); return; }
  if (!set.rows.length) { toast('Add the start list first.'); return; }
  const firstOpen = Math.max(0, set.rows.findIndex((r) => !r.locked));
  const from0 = fromRowId ? Math.max(0, set.rows.findIndex((r) => r.id === fromRowId)) : firstOpen;
  const opt = (r: Row, i: number) => `<option value="${i}"${i === from0 ? ' selected' : ''}>Bib ${esc(r.bib)}${r.name ? ' · ' + esc(r.name) : ''}${r.locked ? ' (locked)' : ''}</option>`;
  const startAt = (i: number) => (i === 0 ? 1 : nextBib(set.rows.slice(0, i)));
  ask('Bibs', `
    <label class="lab" for="bnFrom">From</label>
    <select id="bnFrom" class="stin">${set.rows.map(opt).join('')}</select>
    <div class="strow">
      <label class="lab">First bib <input id="bnFirst" class="stin" autocomplete="off" inputmode="numeric" value="${startAt(from0)}"></label>
      <label class="lab">Missing bibs <input id="bnMissing" class="stin wide" autocomplete="off" placeholder="for example 7, 12"></label>
    </div>
    <p id="bnPrev" class="q stprev"></p>
    <p class="q">That boat and every boat after it, in start order, one apart. Missing bibs are skipped, and so are the bibs of locked rows, which keep theirs. A competitor listed twice (two runs) gets one bib. Undo puts them all back.</p>`,
  'Apply', () => {
    const c = changes();
    if (!c?.length) return;
    const acts = c.map((x) => ({ type: 'row.update' as const, setId: set.id, rowId: x.rowId, patch: { bib: x.to } }));
    void send(acts.length === 1 ? acts[0]! : { type: 'many', actions: acts as never })
      .then((ok) => ok && toast(`${plural(c.length, 'bib')} changed. Undo puts them back.`));
  });
  const d = $<HTMLDialogElement>('#ask'), okBtn = $<HTMLButtonElement>('#askOk');
  const val = (id: string) => $<HTMLInputElement>('#' + id).value;
  let firstTyped = false;
  const changes = (): BibChange[] | null => {
    const f = parseFirstBib(val('bnFirst')), m = parseBibList(val('bnMissing'));
    return f === null || m === null ? null : renumber(set.rows, Number(val('bnFrom')), f, m);
  };
  const update = () => {
    const c = changes();
    okBtn.disabled = !c?.length;
    const show = (x: BibChange) => `${x.from ? esc(x.from) : '(none)'} → <b>${esc(x.to)}</b>`;
    $('#bnPrev').innerHTML = c === null
      ? '<span class="err">The first bib is a whole number, like 1; type missing bibs like 7, 12 or 20-25.</span>'
      : c.length ? `${plural(c.length, 'bib')}: ${(c.length > 4 ? [...c.slice(0, 3).map(show), '…', show(c.at(-1)!)] : c.map(show)).join(', ')}` : 'These boats already have those bibs.';
  };
  $<HTMLSelectElement>('#bnFrom').onchange = () => { if (!firstTyped) $<HTMLInputElement>('#bnFirst').value = String(startAt(Number(val('bnFrom')))); update(); };
  $<HTMLInputElement>('#bnFirst').oninput = () => { firstTyped = true; update(); };
  $<HTMLInputElement>('#bnMissing').oninput = update;
  d.querySelectorAll<HTMLInputElement>('input').forEach((el) => {
    // Enter would press the form's first button (Cancel): apply instead, once it's valid.
    el.onkeydown = (k) => { if (k.key === 'Enter') { k.preventDefault(); if (changes()?.length) d.close('ok'); } };
  });
  const done = d.onclose;
  d.onclose = (ev2) => { okBtn.disabled = false; done?.call(d, ev2); };
  update();
  $<HTMLInputElement>('#bnFirst').focus();
}
const rows = (): Row[] => viewSet()?.rows ?? [];
const rowOf = (id: string) => rows().find((r) => r.id === id);
const isLocked = (id: string) => !!rowOf(id)?.locked;
const colOf = (id: string) => ev?.R?.columns.find((c) => c.id === id);
const kindOf = (c: SheetColumn, m: { uploaderId: string; channel: string }) => {
  const i = c.channels.findIndex((x) => x.uploaderId === m.uploaderId && x.channel === m.channel);
  return i < 0 ? 'button' : KINDS[Math.min(i, 2)]!;
};
const srcName = (id: string) => ev?.uploaders.find((s) => s.id === id)?.name ?? id.slice(0, 8);
const multiUploader = () => new Set(ev?.imps.filter((m) => !m.keyed).map((m) => m.uploaderId)).size > 1 || (ev?.state.uploaders.length ?? 0) > 1;
const chLabel = (m: { uploaderId: string; channel: string }) => (multiUploader() ? `${srcName(m.uploaderId)} ` : '') + m.channel;
const isLive = () => !!ev && ev.view !== null && ev.view === liveSetId(ev.state);
/** Your actions, for Undo: by account when signed in (so your AI assistant's changes count too), else by name. */
const mine = (e: { actor: string; actorId?: string | null }) =>
  me ? e.actorId === me.id : e.actor === actor || (!!actor && e.actor.startsWith(`${actor} via `));
const hasData = (r: Row) => r.locked || !!r.status || (ev?.R?.columns.some((c) => ev!.R!.cell(r.id, c.id)) ?? false);
const elapsedText = (s: Crossing, f: Crossing) => formatSeconds(span(s, f));
/** Where "now" is on the event's running clock. */
const nowAt = () => {
  const d = new Date();
  const tod = BigInt(((d.getHours() * 60 + d.getMinutes()) * 60 + d.getSeconds()) * 1000 + d.getMilliseconds()) * 1000n;
  return ev ? ev.timeline.at(tod, d.getTime()) : tod;
};
/** "+1d" after a time on the set's second day, and so on. */
const dayTag = (R: Replay, g: Crossing) => { const d = R.day(g); return d > 0 ? `<span class="dtag" title="Day ${d + 1} of this set">+${d}d</span>` : ''; };
const pinsFor = (list: Row[], R: Replay = ev!.R!) => {
  const out: { seqs: string[]; row: string }[] = [];
  for (const r of list) for (const c of R.columns) { const g = R.cell(r.id, c.id); if (g) out.push({ seqs: g.imps.map((m) => m.seq), row: r.id }); }
  return out;
};
const seqsOf = (g: Crossing) => g.imps.map((m) => m.seq);

// ---------- render ----------
function render() {
  const e = ev;
  if (!e) return;
  const a = document.activeElement as HTMLInputElement | null;
  const key = a?.dataset?.key, ss = key ? a!.selectionStart : null, se = key ? a!.selectionEnd : null;
  const st = e.state;
  if (!e.view || !st.sets.some((s) => s.id === e.view)) e.view = liveSetId(st) ?? st.sets[0]?.id ?? null;
  e.R = e.view ? replay(st, e.view, e.imps) : null;
  const R = e.R;
  const live = st.sets.find((s) => s.id === liveSetId(st));
  const V = viewSet();
  const actV = mode === 'act';
  dueBoats = st.finished || !live ? [] : waitingWithTimes(e, live.id, live.id === e.view && R ? R : null);
  document.title = `${e.detail.event.name} · ${actV ? 'Activity' : V?.name ?? 'Race sheet'}`;

  let h = wideHeader(`<p class="crumbs"><a href="#/">Dashboard</a> › <a href="#/events">Events</a> › ${esc(e.detail.event.name)}${e.detail.event.date ? ' · ' + esc(e.detail.event.date) : ''}${zoneNote(e.detail.event.timeZone)}${canLead() && !st.finished ? ' <button id="evDetails" class="linkish" title="Rename, or change the date or time zone">Edit</button>' : ''}${e.detail.event.siteId ? ` · <a href="#/sites/${esc(e.detail.event.siteId)}">${esc(e.detail.event.siteName ?? 'site')}</a>` : ''} <span class="conn${e.connected ? '' : ' bad'}">${e.connected ? '● connected' : e.asleep ? '● the ledger is asleep <button id="wakeLedger" class="linkish" title="Nobody was using it, so it stopped. It takes about a minute to start.">Wake it</button>' : '● reconnecting…'}</span></p>
    <div class="top"><h1>${actV ? 'Activity' : 'Race sheet'}</h1><div class="views" role="group" aria-label="View"><button id="vSheet" class="${actV ? '' : 'on'}" aria-pressed="${!actV}">Race sheet</button><button id="vAct" class="${actV ? 'on' : ''}" aria-pressed="${actV}">Activity</button></div></div>`);

  const due = e.detail.event.archivesAt ? Date.parse(e.detail.event.archivesAt) : NaN;
  if (due - Date.now() < 14 * 86_400_000) {
    h += `<div class="banner"><span><b>This event will be archived on ${esc(new Date(due).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' }))}</b>, as nothing has changed on it for a while. After that only each boat's start, finish and elapsed time are kept (no splits or raw times), and it can't be changed. Any change before then puts it off.</span></div>`;
  }
  if (st.finished) h += `<div class="banner"><b>Finished.</b> This event is read-only.<span class="gap"></span>${canLead() ? '<button id="reopen">Reopen for corrections</button>' : '<span class="q">Its lead can reopen it.</span>'}</div>`;

  h += `<div class="panel"><div class="grp"><span class="lab">Clock</span><span class="clock" id="clock">--:--:--</span></div>
    <div class="grp"><span class="lab">Uploaders</span><button id="timys">${st.uploaders.length ? st.uploaders.map((s) => esc(srcName(s))).join(', ') : appMode === 'network' ? 'Choose…' : 'All uploaders'}</button>${st.uploaders.length && !st.finished ? '<button id="swap" title="Swap a failed uploader for a spare">Swap…</button>' : ''}</div>
    ${st.finished ? '' : `<div class="grp"><button id="readyT" class="${readyShown(e) ? 'on' : ''}" aria-pressed="${readyShown(e)}">Ready check</button></div>`}
    ${st.finished ? '' : `<div class="grp"><button id="cdbeeps" class="${beepsOn() ? 'on' : ''}" aria-pressed="${beepsOn()}" title="A beep each second for the last 5 seconds before a boat's scheduled start, and a long one at the start. This browser only.">Countdown beeps: ${beepsOn() ? 'on' : 'off'}</button></div>`}
    <div class="grp"><button id="undo"${lastUndoable(e.log, mine) && !st.finished ? '' : ' disabled'}>Undo</button></div>
    ${appMode === 'network' ? `<div class="grp"><button id="evPeople">People</button>${e.detail.event.myRole ? `<span class="q">You're ${e.detail.event.myRole === 'lead' ? 'a lead' : 'an official'}</span>` : ''}</div>` : ''}
    <span class="gap" style="flex:1"></span>${isOperator() ? '<button id="archiveEv" title="Operators: keep only start, finish and elapsed times, read-only for good. Events are archived automatically 3 months after they were last used.">Archive now…</button>' : ''}${st.finished || !canLead() ? '' : '<button id="finishEv">Finish event</button>'}</div>`;

  // Live bar
  h += `<div id="livebar" class="livebar${live ? '' : ' stopped'}">` + (live
    ? `<span><span class="dot"></span><b>${esc(live.name)} is live.</b> New times land on its sheet.${live.id === e.view && R && R.held.size ? ` <b class="pausednote">Paused: ${R.columns.filter((c) => R.held.has(c.id)).map((c) => esc(c.name)).join(', ')}</b> <span class="q">(click its marked cell to resume)</span>` : ''}</span><span class="gap"></span>${!actV && e.view !== live.id ? `<button data-set="${esc(live.id)}">Show ${esc(live.name)}</button>` : ''}<button id="stoplive" class="stop">Stop</button>`
    : `<span><span class="dot"></span><b>Stopped.</b> Nothing is live: impulses are kept in the ledger but don't go on any sheet.</span><span class="gap"></span>${!actV && V && !st.finished ? `<button id="golive" class="on">Make ${esc(V.name)} live</button>` : ''}`) + '</div>';

  const course = live && e.view === live.id && R ? onCourseNote(e, R, live.name) : '';
  if (course) h += course;

  if (!st.finished && readyShown(e)) h += readyHtml(e);

  if (actV) {
    h += renderAct();
    $('#app').innerHTML = h;
    tick();
    return;
  }

  h += `<div class="sets" id="sets">${st.sets.map((s) => `<button class="tab${s.id === e.view ? ' view' : ''}" data-set="${esc(s.id)}">${s.id === live?.id ? '<span class="dot" title="Live: new times go here"></span>' : ''}${esc(s.name)} <span class="q">${s.rows.length}</span></button>`).join('')}<button id="newset">+ New set</button><span class="gap"></span>${V && live && e.view !== live.id ? `<button id="golive">Make ${esc(V.name)} live</button>` : ''}${V ? `<button id="renameset">Rename</button>${e.view !== live?.id && canLead() ? '<button id="delset">Delete set…</button>' : ''}` : ''}</div>`;

  if (!V || !R) {
    h += `<div class="sheet empty">No sets yet. Press <b>+ New set</b> and paste a start list from Excel.</div>`;
    $('#app').innerHTML = h;
    tick();
    return;
  }

  const hid = R.columns.filter((c) => c.hidden);
  h += `<div class="panel" id="sheetPanel">
    <div class="grp"><button id="paste">Add to start list…</button><button id="addbib">Add bib</button><button id="bibs" title="Number the bibs in start order from a first bib, skipping any that have gone missing">Bibs…</button><button id="sttimes" title="Give the boats start times from a first start and an interval, or push them back after a delay">Start times…</button></div>
    <div class="grp"><span class="lab">Columns</span><button id="preset">Shed preset</button><button id="ungroup">One column per channel</button></div>
    <div class="grp"><button id="copyall">Copy all</button></div>
    <div class="grp"><button id="autohide" class="${st.autoHide ? 'on' : ''}" aria-pressed="${st.autoHide}">Auto-hide copied rows: ${st.autoHide ? 'on' : 'off'}</button><label class="lab" for="keepN">keep last</label><input id="keepN" type="number" min="0" max="20" value="${st.keep}" style="width:4em"><span class="lab">visible</span></div>
    ${hid.length ? `<div class="grp"><span class="lab">Hidden</span>${hid.map((c) => `<button data-show="${esc(c.id)}">Show ${esc(c.name)}</button>`).join('')}</div>` : ''}
  </div>`;
  h += selBar(R);
  h += `<div class="sheet scroll"><table id="t">${sheetTable(R)}</table></div>
    <p class="legend">A time from a backup channel says <span class="src">backup</span>, from a button or a tap <span class="src">manual</span>, typed in <span class="src">keyed in</span>, worked out by a camera that lost sight of someone at the line <span class="src">estimated</span> · <span class="sw wb"></span>Out of order <span class="sw wm"></span>Probably missed · right-click a cell to see every channel's time and pick another</p>`;
  $('#app').innerHTML = h;

  if (key) {
    const el = document.querySelector<HTMLInputElement>(`[data-key="${CSS.escape(key)}"]`);
    if (el) { el.focus(); try { el.setSelectionRange(ss, se); } catch { /* not a text input */ } }
  }
  tick();
}

function sheetTable(R: Replay): string {
  const e = ev!;
  const list = rows();
  const vis = R.columns.filter((c) => !c.hidden);
  const roles = (c: SheetColumn) => (['start', 'split', 'finish', 'ignored'] as const).map((r) => `<option${r === c.role ? ' selected' : ''}>${r}</option>`).join('');
  const runs = runLabels(list);
  const hasRuns = [...runs.values()].some(Boolean);
  const runPh = (id: string) => (runs.get(id) ?? '').replace(/^run /, '');
  const hasNames = list.some((r) => r.name);
  const live = isLive();
  let h = `<thead><tr><th>Bib</th>${hasNames ? '<th class="nmc">Name</th>' : ''}${hasRuns ? '<th class="runc">Run</th>' : ''}<th></th><th class="sch">Sched.</th>${vis.map((c) => `<th class="ch" data-pt="${esc(c.id)}"><div class="hd"><span class="grip" draggable="true" data-col="${esc(c.id)}" title="Drag to reorder">⋮⋮</span><input class="nm" data-key="nm-${esc(c.id)}" data-nm="${esc(c.id)}" value="${esc(c.name)}" aria-label="Column name"><button data-hide="${esc(c.id)}" title="Hide column" aria-label="Hide">×</button></div><div class="hd2"><button class="chl" data-chans="${esc(c.id)}" title="Channels, highest priority first. Click to change.">${c.channels.map((x) => esc(chLabel(x))).join(' › ') || 'none'}</button><select data-role="${esc(c.id)}" aria-label="Role">${roles(c)}</select><button data-mv="${esc(c.id)}" data-d="-1" aria-label="Move left">‹</button><button data-mv="${esc(c.id)}" data-d="1" aria-label="Move right">›</button></div></th>`).join('')}<th>Elapsed</th></tr></thead><tbody>`;
  const tnow = performance.now();
  const copiedIdx = list.map((r, i) => (r.copied && r.locked ? i : -1)).filter((i) => i >= 0);
  const hideIdx = new Set(e.state.autoHide ? copiedIdx.slice(0, Math.max(0, copiedIdx.length - e.state.keep)) : []);
  const ncols = 4 + (hasRuns ? 1 : 0) + (hasNames ? 1 : 0) + vis.length;
  if (hideIdx.size) h += `<tr class="hidrow"><td colspan="${ncols}">${showHidden ? `Showing ${hideIdx.size} copied row${hideIdx.size === 1 ? '' : 's'} that auto-hide would hide. <button id="showhid">Hide them again</button>` : `${hideIdx.size} copied row${hideIdx.size === 1 ? '' : 's'} hidden. <button id="showhid">Show all rows</button>`}</td></tr>`;
  if (!list.length) h += `<tr><td colspan="${ncols}" class="empty">No bibs in this set yet. Press <b>Add to start list…</b> and paste them from Excel.</td></tr>`;
  list.forEach((r, i) => {
    if (hideIdx.has(i) && !showHidden) return;
    const s = R.start && R.cell(r.id, R.start.id), f = R.finish && R.cell(r.id, R.finish.id);
    const dns = r.status === 'DNS' || R.dns.has(r.id), dnf = r.status === 'DNF';
    const course = !!s && !!R.finish && !f && !r.status;
    const L = r.locked || e.state.finished ? ' disabled' : '';
    h += `<tr data-rid="${esc(r.id)}" class="${course ? 'course' : dns || dnf ? 'out' : ''}${r.locked ? ' locked' : ''}"><td class="bibc" data-row="${esc(r.id)}">${r.locked || e.state.finished ? '<span class="rgrip off"></span>' : `<span class="rgrip" draggable="true" data-rowgrip="${esc(r.id)}" title="Drag to move this boat in the start order (times already on the sheet stay with their boats)" aria-hidden="true">⋮⋮</span>`}<input class="bib" data-key="bib-${esc(r.id)}" data-bib="${esc(r.id)}" value="${esc(r.bib)}" aria-label="Bib"${L}></td>${hasNames ? `<td class="nmc"><input class="pname" data-key="pn-${esc(r.id)}" data-pname="${esc(r.id)}" value="${esc(r.name)}" title="${esc(r.name)}" aria-label="Name"${e.state.finished ? ' disabled' : ''}></td>` : ''}${hasRuns ? `<td class="runc"><input class="runl" data-key="run-${esc(r.id)}" data-runl="${esc(r.id)}" value="${esc(r.label)}" placeholder="${esc(r.label ? '' : runPh(r.id))}" aria-label="Run label" title="Type a label such as Rerun; leave blank for automatic numbering"${L}></td>` : ''}<td class="stc"><select data-status="${esc(r.id)}" aria-label="Status"${L}><option value=""${r.status ? '' : ' selected'}>–</option><option${r.status === 'DNS' ? ' selected' : ''}>DNS</option><option${r.status === 'DNF' ? ' selected' : ''}>DNF</option></select></td><td class="sch"><input class="schi" data-key="sch-${esc(r.id)}" data-sch="${esc(r.id)}" value="${esc(r.sched)}" placeholder="–" inputmode="numeric" aria-label="Scheduled start" title="Scheduled start time, for example 10:02:00"${L}></td>`;
    const W = orderWarnings(R, r, vis);
    // "Missed?" only helps while times are arriving: once the set is stopped (or the event
    // finished), unfinished boats are marked DNF or DNS instead.
    if (!live || e.state.finished) for (const [k, w] of W) if (w.kind === 'missed') W.delete(k);
    for (const c of vis) {
      const w = W.get(c.id), wc = w ? (w.kind === 'missed' ? ' wmiss' : ' wbad') : '', wt = w ? esc(w.messages.join('. ')) : '';
      const g = R.cell(r.id, c.id);
      const nx = live && R.next.get(c.id) === i && !r.locked;
      const picked = cellSel?.row === r.id && cellSel.pt === c.id;
      const attrs = `data-row="${esc(r.id)}" data-pt="${esc(c.id)}"`;
      if (g) {
        const pl = R.placement.get(g.key);
        // Held in place by the ledger (a keep) isn't shown as pinned: nobody placed it by hand.
        const pinned = !!pl && 'row' in pl && pl.pinned && !pl.kept;
        const age = Math.min(...g.imps.map((m) => (recent.has(m.seq) ? (tnow - recent.get(m.seq)!) / 1000 : 9)));
        const how = g.hand ? `Keyed in by hand${g.used.note ? ': ' + esc(g.used.note) : ''}` : `From ${esc(chLabel(g.used))} (${KIND_WORD[g.kind] ?? g.kind})${isEst(g) ? ', estimated: the camera lost sight of them at the line' : ''}`;
        h += `<td class="c k-${g.kind}${wc}" ${attrs}${w ? ` data-warn="${wt}"` : ''}>${w ? `<span class="wico" title="${wt}" aria-label="${wt}">!</span>` : ''}<div class="cw"><span class="tm${pinned && !r.locked ? ' pin' : ''}${sel === g.key ? ' sel' : ''}${age < 3 ? ' new' : ''}" style="${age < 3 ? `animation-delay:-${age.toFixed(2)}s` : ''}" draggable="${r.locked || e.state.finished ? 'false' : 'true'}" data-g="${esc(g.key)}" title="${w ? wt + '. ' : ''}${how}${pinned ? ', pinned' : ''}">${g.time.text}${dayTag(R, g)}</span>${srcTag(g.kind)}${isEst(g) ? EST : ''}${r.locked || e.state.finished ? '' : `<button class="vx" data-void="${esc(g.key)}" aria-label="Void ${g.time.text}">×</button>`}</div></td>`;
      } else if (nx || picked) {
        const paused = nx && R.held.has(c.id), clr = !nx && R.cleared(r.id, c.id);
        h += `<td class="c next${paused ? ' paused' : ''}${clr ? ' cleared' : ''}${wc}" ${attrs} title="${w ? wt + '. ' : ''}${paused ? `${esc(c.name)} is paused: new times are kept but land on no boat. Click to resume.` : nx ? `The next ${esc(c.name)} time lands here. Click to pause ${esc(c.name)}.` : clr ? 'Cleared: no automatic time lands here. Key in the right time below.' : ''}"><span class="nx${paused ? ' paused' : clr ? ' clr' : ''}">${paused ? `${esc(c.name)} paused` : clr ? 'cleared: key in below' : `Next ${esc(c.name.toLowerCase())}`}</span>${w && !clr ? ' <span class="wtxt">missed?</span>' : ''}</td>`;
      } else {
        const clr = R.cleared(r.id, c.id) && !e.state.finished;
        h += `<td class="c${wc}${clr ? ' cleared' : ''}" ${attrs}${w || clr ? ` title="${clr ? 'Cleared: no automatic time lands here. Click to key in a time, or right-click for Recover time.' : ''}${w ? (clr ? ' ' : '') + wt : ''}"` : ''}>${w ? '<span class="wtxt">missed?</span>' : clr ? '<span class="clr">cleared</span>' : c === R.start && dns ? '<span class="q">DNS</span>' : c === R.finish && dnf ? '<span class="q">DNF</span>' : ''}</td>`;
      }
    }
    h += '<td class="elc">';
    if (s && f && f.at < s.at) h += `<span class="wtxt" title="The finish is earlier than the start, so there's no elapsed time. Fix the start or finish.">finish before start</span>`;
    else if (s && f) h += `<span class="el">${elapsedText(s, f)}</span> <button data-copy="${esc(r.id)}">Copy</button>`;
    else if (course) h += `<span class="run" data-s="${s!.at}"></span>`;
    else if (dnf) h += '<span class="q">DNF</span>';
    else if (f && !s && !dns) h += `<span class="wtxt" title="There is a finish but no start. Recover the start or key in the backup time.">no start</span>`;
    if (r.locked) h += ` <button class="lk" data-unlock="${esc(r.id)}" title="Locked after copying. Click to unlock." aria-label="Unlock row for bib ${esc(r.bib)}"><svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.5" fill="currentColor"/><path d="M5 7V5a3 3 0 0 1 6 0v2" fill="none" stroke="currentColor" stroke-width="1.6"/></svg></button>`;
    h += '</td></tr>';
  });
  return h + '</tbody>';
}

function selBar(R: Replay): string {
  // A finished event is read-only: nothing stays selected and there's nothing to key in.
  if (ev!.state.finished) { sel = null; cellSel = null; return ''; }
  const sg = sel !== null ? R.byKey.get(sel) : undefined;
  if (sg) {
    cellSel = null;
    const pl = R.placement.get(sg.key)!;
    const onRow = 'row' in pl ? pl.row : null;
    const detail = sg.hand ? 'keyed in' : sg.imps.map((m) => `${chLabel(m)} ${kindOf(sg.column, m)} ${m.time.text}`).join(', ');
    return `<div class="panel selbar" id="selbar"><span><b>${sg.time.text}</b> on ${esc(sg.column.name)} selected (${esc(detail)}). Click another boat's cell in that column to move it there; if that cell has a time, they swap.</span><div class="grp"><button data-void="${esc(sg.key)}" title="Void it and leave the cell empty for the right time">Clear (V)</button><button data-falsetime="${esc(sg.key)}" title="For a splash or a bird: void it and leave the cell open for this boat's real time">False time</button>${onRow ? `<button data-recover="${esc(onRow)}|${esc(sg.column.id)}">Recover time…</button><button data-keyat="${esc(onRow)}|${esc(sg.column.id)}">Key in backup time here</button>` : ''}<button id="desel">Cancel (Esc)</button></div></div>`;
  }
  sel = null;
  if (cellSel && rowOf(cellSel.row) && colOf(cellSel.pt)) {
    const r = rowOf(cellSel.row)!, c = colOf(cellSel.pt)!;
    const paused = R.held.has(c.id) && isLive(), clr = R.cleared(r.id, c.id) && !R.cell(r.id, c.id);
    return `<div class="panel selbar" id="selbar"><span>${clr ? `Bib <b>${esc(r.bib)}</b>'s <b>${esc(c.name)}</b> is cleared: no automatic time lands there. Key in the right time:` : paused ? `<b>${esc(c.name)} is paused</b>: new times are kept but land on no boat. Click the marked cell to resume. Key in a backup time for bib <b>${esc(r.bib)}</b>:` : `Next <b>${esc(c.name)}</b> time will land on bib <b>${esc(r.bib)}</b>. Nothing fired? Key in the backup stopwatch time:`}</span><div class="grp"><input class="key" id="keyin" data-key="keyin" value="${esc(keyText)}" placeholder="10:03:15.45" inputmode="decimal" autocomplete="off" aria-label="Backup time"><button id="keysave" class="on">Save</button><button data-recover="${esc(cellSel.row)}|${esc(cellSel.pt)}">Recover time…</button><button id="desel">Cancel (Esc)</button></div><span class="q">A time of day (10:03:15.45) or a run time (2:15.33 or 135.33).${keyErr ? ` <span class="err">${esc(keyErr)}</span>` : ''}</span></div>`;
  }
  cellSel = null;
  return '';
}

function renderAct(): string {
  const e = ev!;
  const imps = e.imps.filter((m) => BigInt(m.seq) > actFrom);
  const cols = effectiveColumns(e.state, e.imps);
  const colFor = (m: SheetImpulse) => m.keyed ? cols.find((c) => c.id === m.keyed!.pointId) : cols.find((c) => c.channels.some((x) => chanKey(x) === chanKey(m)));
  const chanInfo = (raw: SheetImpulse) => {
    if (raw.keyed) return `keyed in by hand${colFor(raw) ? ' (' + esc(colFor(raw)!.name) + ')' : ''}`;
    // A swapped-out uploader's impulses from before the swap count as the spare's, as on the sheet.
    const m = swapped(e.state, raw);
    const c = colFor(m);
    if (!c) return 'not in any column';
    return c.role === 'ignored' ? `${esc(c.name)} (ignored)` : `${esc(c.name)}${c.channels.length > 1 ? ' ' + kindOf(c, m) : ''}`;
  };
  // A tile for every channel seen, in channel order.
  const keys = new Map<string, SheetImpulse>();
  for (const m of e.imps) { const k = m.keyed ? 'hand' : chanKey(m); if (!keys.has(k)) keys.set(k, m); }
  const tnow = performance.now();
  const tiles = [...keys.entries()].sort(([, a], [, b]) => (a.keyed ? 1 : 0) - (b.keyed ? 1 : 0) || a.uploaderId.localeCompare(b.uploaderId) || a.channel.localeCompare(b.channel, undefined, { numeric: true })).map(([k, sample]) => {
    const on = imps.filter((m) => (m.keyed ? 'hand' : chanKey(m)) === k), last = on.at(-1), prev = on.at(-2);
    const hot = last && recent.has(last.seq) && tnow - recent.get(last.seq)! < 1200;
    return `<div class="tile${on.length ? '' : ' quiet'}${hot ? ' hit' : ''}"><div class="ch">${k === 'hand' ? 'Hand' : esc(chLabel(sample))}</div><div class="what">${k === 'hand' ? 'keyed in by hand' : chanInfo(last ?? sample)}${!sample.keyed && !e.state.uploaders.includes(sample.uploaderId) && e.state.swaps.some((w) => w.from === sample.uploaderId) ? ' · swapped out' : ''}</div><div class="last">${last ? last.time.text : '–'}</div><div class="n">${on.length} impulse${on.length === 1 ? '' : 's'}${prev && last ? ` · gap ${gapText(prev, last)}` : ''}</div></div>`;
  }).join('');
  const tests = e.tests.filter((t) => BigInt(t.seq) > actFrom);
  const testFrom = [...new Set(e.tests.map((t) => t.uploaderId))];
  const testTiles = testFrom.map((u) => {
    const on = tests.filter((t) => t.uploaderId === u), last = on.at(-1);
    const hot = last && recent.has(last.seq) && tnow - recent.get(last.seq)! < 1200;
    return `<div class="tile test${on.length ? '' : ' quiet'}${hot ? ' hit' : ''}"><div class="ch">${esc(chLabel({ uploaderId: u, channel: TEST_CHANNEL }))}</div><div class="what">test from the uploader app · never on a sheet</div><div class="last">${last ? esc(last.deviceTime) : '–'}</div><div class="n">${on.length} test${on.length === 1 ? '' : 's'}</div></div>`;
  }).join('');
  const prevAny = new Map<string, SheetImpulse>(), prevCh = new Map<string, SheetImpulse>(), lastBy = new Map<string, SheetImpulse>();
  imps.forEach((m, i) => {
    if (i) prevAny.set(m.seq, imps[i - 1]!);
    const k = chanKey(m);
    if (lastBy.has(k)) prevCh.set(m.seq, lastBy.get(k)!);
    lastBy.set(k, m);
  });
  const setName = (id: string | null) => id === null ? '<span class="q">not on a sheet (stopped)</span>' : esc(e.state.sets.find((x) => x.id === id)?.name ?? 'deleted set');
  const gap = (a: SheetImpulse | undefined, b: SheetImpulse) => (a ? gapText(a, b) : '');
  const testRows = tests.map((t) => [BigInt(t.seq), `<tr class="testrow"><td class="q">${t.seq}</td><td><b>${esc(chLabel({ uploaderId: t.uploaderId, channel: TEST_CHANNEL }))}</b></td><td class="lt">${esc(t.deviceTime)}</td><td></td><td></td><td>a test from ${esc(srcName(t.uploaderId))}</td><td><span class="q">never on a sheet</span></td></tr>`] as const);
  const sheetRows = imps.slice(-300).map((m) => [BigInt(m.seq), sheetRow(m)] as const);
  const rowsH = [...sheetRows, ...testRows].sort((a, b) => (a[0] < b[0] ? 1 : -1)).slice(0, 300).map((r) => r[1]).join('');
  function sheetRow(m: SheetImpulse): string {
    const v = e.state.voids.has(m.seq);
    const raw = e.raw.get(m.seq);
    const devFlags = raw?.flags.filter((f) => f !== 'keyed') ?? [];
    return `<tr class="${v ? 'v' : ''}"><td class="q">${m.seq}</td><td><b>${m.keyed ? 'Hand' : esc(chLabel(m))}</b></td><td class="lt">${m.time.text}</td><td>${gap(prevCh.get(m.seq), m)}</td><td>${gap(prevAny.get(m.seq), m)}</td><td>${chanInfo(m)}</td><td>${setName(setOf(m, e.state))}${v ? ' · voided' : ''}${devFlags.length ? ` · <span class="q">${esc(devFlags.join(', '))}</span>` : ''}</td></tr>`;
  }
  return `<div id="act"><div class="actbar"><span class="lab">Every impulse from this event's uploaders, whether or not a set is live. Use it to walk the course and test every sensor.</span><span class="gap"></span><button id="beep" class="${beep ? 'on' : ''}" aria-pressed="${beep}">Beep on impulse: ${beep ? 'on' : 'off'}</button><button id="actclear">Clear view</button></div>
  <div class="tiles">${tiles + testTiles || '<p class="q">No channels have fired yet.</p>'}</div>
  <div class="logwrap"><table class="log"><thead><tr><th>#</th><th>Channel</th><th>Device time</th><th>Since last on channel</th><th>Since last impulse</th><th>Column</th><th>Went to</th></tr></thead><tbody>${rowsH || '<tr><td colspan="7" class="q">Waiting for impulses. Make a channel fire: break a beam, press a button, cross a phone\'s line…</td></tr>'}</tbody></table></div></div>`;
}

// ---------- ready check ----------
/** Shown until a set first goes live, unless hidden; the Ready check button shows it again. */
function readyShown(e: Ev): boolean {
  const v = sessionStorage.getItem('console.ready.' + e.id);
  return v ? v === '1' : !e.state.live.length;
}
/** How long ago a beam test still counts. */
const BEAM_TEST_MS = 3 * 3600_000;

/**
 * Before racing: each uploader online and reaching its device, their clocks
 * agreeing, every beam and button fired (fire to identify: each lights up as
 * it fires), and which set goes live. Green means go; amber says what to do.
 */
function readyHtml(e: Ev): string {
  const st = e.state;
  type Item = { ok: boolean | null; html: string };
  const items: Item[] = [];
  const ups = st.uploaders.map((id) => e.uploaders.find((u) => u.id === id)).filter((u): u is UploaderWithKeys => !!u);
  if (!st.uploaders.length) {
    items.push(appMode === 'network'
      ? { ok: false, html: 'No uploaders chosen, so this event gets no times. Press <b>Uploaders</b> to choose them.' }
      : { ok: null, html: 'Every uploader on this network feeds this event. Choose them under <b>Uploaders</b> to check each one here.' });
  }
  for (const u of ups) {
    const s = u.status, n = `<b>${esc(u.name)}</b>`;
    if (!s) items.push({ ok: false, html: `${n}: hasn't checked in. Start its uploader${u.lastImpulseAt ? ` (or update it: older uploaders don't check in; last impulse ${esc(ago(u.lastImpulseAt))})` : ''}.` });
    else if (!s.online) items.push({ ok: false, html: `${n}: offline since ${esc(ago(s.checkedInAt))}. Check its power and network, or carry on without it.` });
    else if (s.deviceConnected === false) items.push({ ok: false, html: `${n}: online, but can't reach its device. Check the device is on and connected.` });
    else items.push({ ok: true, html: `${n}: online, heard from ${esc(ago(s.checkedInAt))}${s.queued ? `, ${plural(s.queued, 'impulse')} still to send` : ''}.` });
    const test = e.tests.filter((t) => t.uploaderId === u.id && Date.parse(t.receivedAt) > Date.now() - BEAM_TEST_MS).at(-1);
    if (test) items.push({ ok: true, html: `${n}: test impulse arrived ${esc(ago(test.receivedAt))}, so its route to this event works.` });
    const l = e.liveOn.find((x) => x.uploaderId === u.id && x.eventId !== e.id);
    if (l) items.push({ ok: null, html: `${n} is also live on ${esc(l.eventName)}${l.lead ? ` (${esc(l.lead)})` : ''}. Both events get its times; check it's the one in front of you (Identify, under Uploaders).` });
  }
  // Clocks: the two furthest apart must agree, or run times between them are wrong.
  const clocks = checkClocks(ups.map((u) => ({ id: u.id, name: u.name, online: !!u.status?.online, clockOffsetMs: u.status?.clockOffsetMs ?? null })));
  if (clocks.apart) {
    const { ahead, behind, ms } = clocks.apart;
    const names = clocks.compared.map((u) => `<b>${esc(u.name)}</b>`);
    items.push(clocks.agree
      ? { ok: true, html: `${names.slice(0, -1).join(', ')} and ${names.at(-1)} clocks agree within ${clockSecs(Math.max(ms, 10))}.` }
      : { ok: false, html: `<b>${esc(ahead.name)}</b> is ${clockSecs(ms)} ahead of <b>${esc(behind.name)}</b>: sync the clocks before racing.` });
  }
  const only = clocks.compared.length === 1 ? clocks.compared[0]! : null;
  if (only && Math.abs(only.clockOffsetMs!) > 1000) {
    items.push({ ok: null, html: `<b>${esc(only.name)}</b>'s clock is ${esc(clockWords(only.clockOffsetMs!))}. Run times are fine; sync it if the time of day matters.` });
  }
  for (const u of ups.filter((x) => x.status?.online && x.status.deviceConnected !== false && x.status.clockOffsetMs === null)) {
    items.push({ ok: null, html: `<b>${esc(u.name)}</b>: no clock check, because its device isn't sending its clock.` });
  }
  for (const u of ups) {
    const missed = missedText(u, esc, true);
    if (missed) items.push({ ok: null, html: `<b>${esc(u.name)}</b> never received its device's impulses ${missed}: they fired while the uploader wasn't running or connected. If they're from this race, find them in the device's memory or printout and key them in.` });
  }
  // Beams: every channel in a column should fire once. Each lights up as it does.
  const since = Date.now() - BEAM_TEST_MS, tnow = performance.now();
  const fired = new Map<string, string>();
  for (const [k, f] of e.lastFired) if (f.ms > since) fired.set(k, f.seq);
  const cols = effectiveColumns(st, e.imps).filter((c) => !c.hidden && c.role !== 'ignored' && c.channels.length);
  if (!cols.length) items.push({ ok: null, html: 'No columns yet. They appear as channels fire; name them and give them roles on the race sheet.' });
  for (const c of cols) {
    const chips = c.channels.map((h, i) => {
      const seq = fired.get(chanKey(h)), hot = seq && recent.has(seq) && tnow - recent.get(seq)! < 1500;
      return `<span class="beam${seq ? ' lit' : ''}${hot ? ' hit' : ''}" title="${seq ? 'Fired' : 'Not fired yet'}">${esc(chLabel(h))} <small>${KIND_WORD[KINDS[Math.min(i, 2)]!]}</small></span>`;
    }).join(' ');
    const all = c.channels.every((h) => fired.has(chanKey(h)));
    items.push({ ok: all, html: `<b>${esc(c.name)}</b> ${chips}${all ? '' : ' <span class="q">Make each channel fire (break the beam, press the button, cross the phone\'s line…); each lights up as it fires.</span>'}` });
  }
  // Which set goes live.
  const live = st.sets.find((x) => x.id === liveSetId(st));
  const next = st.sets.find((x) => x.id === e.view) ?? st.sets[0];
  if (live) items.push({ ok: true, html: `<b>${esc(live.name)}</b> is live.` });
  else if (!next) items.push({ ok: false, html: 'No start list yet. Press <b>+ New set</b> and paste it from Excel.' });
  else items.push({ ok: null, html: `<b>${esc(next.name)}</b> (${next.rows.length} starts) goes live when you press <b>Make ${esc(next.name)} live</b>.` });
  const go = items.every((i) => i.ok !== false);
  return `<div class="ready ${go ? 'go' : 'wait'}"><div class="rhead"><b>${go ? 'Ready to race' : 'Ready check'}</b><span class="q">${go ? 'Everything that can be checked looks right.' : 'Amber items say what to do.'}</span><span class="gap" style="flex:1"></span><button id="readyHide">Hide</button></div>
    <ul>${items.map((i) => `<li class="${i.ok === true ? 'ok' : i.ok === false ? 'no' : 'info'}">${i.html}</li>`).join('')}</ul></div>`;
}

/** Keep uploader statuses fresh while the ready check is showing. */
async function refreshUploaders(e: Ev) {
  try {
    const [u, l] = await Promise.all([bgLedger.listUploaders(), bgApi.liveUploaders().catch(() => e.liveOn)]);
    if (ev !== e) return;
    e.uploaders = u; e.liveOn = l;
    queueRender();
  } catch { /* next time */ }
}
setInterval(() => { const e = ev; if (e && !e.state.finished && readyShown(e)) void refreshUploaders(e); }, 10_000);

let actx: AudioContext | null = null;
function beepNow(channel: string) {
  try {
    actx ??= new AudioContext();
    const o = actx.createOscillator(), g = actx.createGain();
    o.frequency.value = 600 + 80 * ((parseInt(channel.replace(/\D/g, ''), 10) || 0) + 1);
    g.gain.value = 0.15;
    o.connect(g).connect(actx.destination);
    o.start();
    o.stop(actx.currentTime + 0.12);
  } catch { /* no audio */ }
}

const gapText = (a: SheetImpulse, b: SheetImpulse) => formatSeconds({ micros: atOf(b) - atOf(a), decimals: Math.max(a.time.decimals, b.time.decimals) });
const mss = (s: number) => (s >= 3600 ? Math.floor(s / 3600) + ':' + p2(Math.floor((s % 3600) / 60)) : Math.floor(s / 60)) + ':' + p2(Math.floor(s % 60));
/**
 * The live set's boats that haven't started and have a scheduled start: the countdown's
 * candidates (its dot and beeps; see countdown.ts). Worked out on each render.
 */
let dueBoats: Due[] = [];
function waitingWithTimes(e: Ev, setId: string, R0: Replay | null): Due[] {
  const set = e.state.sets.find((s) => s.id === setId);
  if (!set || !set.rows.some((r) => r.sched)) return [];
  const R = R0 ?? replay(e.state, setId, e.imps);
  return set.rows
    .filter((r) => r.sched && !r.locked && !r.status && !(R.start && R.cell(r.id, R.start.id)) && schedMs(r.sched) !== null)
    .map((r) => ({ rowId: r.id, bib: r.bib, sched: r.sched }));
}
/** The dot on a bib that's due to start, and the beeps. */
function countdownTick() {
  const e = ev;
  if (!e) return;
  const now = todMs(e.detail.event.timeZone ?? null);
  scheduleBeeps(dueBoats, now);
  const due = new Map(dueBoats.map((b) => [b.rowId, b]));
  document.querySelectorAll<HTMLElement>('td.bibc[data-row]').forEach((td) => {
    const b = due.get(td.dataset.row!);
    const s = b ? dueState(untilMs(schedMs(b.sched)!, now)) : null;
    td.classList.toggle('due', !!s?.dot);
    td.classList.toggle('due-go', !!s?.dot && s.counting);
    if (s?.dot) td.title = `Due to start at ${b!.sched}${s.left > 0 ? ` (in ${s.left} s)` : ''}`;
    else td.removeAttribute('title');
  });
}

function tick() {
  countdownTick();
  const d = new Date();
  const clock = document.getElementById('clock');
  if (clock) clock.textContent = `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
  const now = nowAt();
  document.querySelectorAll<HTMLElement>('.run').forEach((el) => {
    el.textContent = mss(Math.max(0, Number((now - BigInt(el.dataset.s!)) / 1000n) / 1000));
  });
}
setInterval(tick, 250);

// ---------- operations ----------
function currentColumns(): Column[] {
  return effectiveColumns(ev!.state, ev!.imps).map(({ auto: _a, ...c }) => ({ ...c, channels: c.channels.map((x) => ({ ...x })) }));
}
function editColumns(fn: (cols: Column[]) => void) {
  const cols = currentColumns();
  fn(cols);
  void send({ type: 'columns', columns: cols });
}

/**
 * Boats that were on the course when the live set went live: their split and
 * finish times may land on its first rows. Shown until that many finish times
 * have arrived on the set (voided ones count), or for 15 minutes of race time.
 */
function onCourseNote(e: Ev, R: Replay, setName: string): string {
  const period = e.state.live.at(-1);
  if (!period) return '';
  const key = `${period.afterSeq}|${e.log.length}`;
  if (e.onCourse?.key !== key) e.onCourse = { key, starts: boatsOnCourse(e.state, e.imps) };
  const starts = e.onCourse.starts;
  if (!starts.length || !R.finish) return '';
  const since = R.crossings.filter((g) => BigInt(g.key) > period.afterSeq);
  const finishes = since.filter((g) => g.column.id === R.finish!.id).length;
  const latest = since.reduce((a, g) => (g.at > a ? g.at : a), starts.at(-1)!.at);
  if (finishes >= starts.length || latest - starts.at(-1)!.at > ON_COURSE_WINDOW_MICROS) return '';
  const n = starts.length;
  return `<div class="banner oncourse"><span><b>${n === 1 ? 'A boat' : `${n} boats`} may still be on the course</b> from before ${esc(setName)} went live (started ${starts.map((g) => g.time.text).join(', ')}). ${n === 1 ? 'Its' : 'Their'} split and finish times may land on the first rows: void them there.</span></div>`;
}

/** The uploader to use for presets: the event's first, or whichever has sent impulses. */
function defaultUploader(): string | null {
  return ev!.state.uploaders[0] ?? ev!.imps.find((m) => !m.keyed)?.uploaderId ?? ev!.uploaders.find((s) => s.kind !== 'manual')?.id ?? null;
}

function shedPreset() {
  const src = defaultUploader();
  if (!src) { toast('No uploader yet. Choose the event\'s uploaders first.'); return; }
  const ch = (...n: number[]) => n.map((x) => ({ uploaderId: src, channel: 'C' + x }));
  void send({ type: 'columns', columns: [
    { id: 'start', name: 'Start', role: 'start', channels: ch(0, 1, 2), hidden: false },
    { id: 'split1', name: 'Split 1', role: 'split', channels: ch(3), hidden: false },
    { id: 'split2', name: 'Split 2', role: 'split', channels: ch(4), hidden: false },
    { id: 'finish', name: 'Finish', role: 'finish', channels: ch(5, 6, 7), hidden: false },
  ] }).then((ok) => ok && toast('Start C0 › C1 › C2, Split 1 C3, Split 2 C4, Finish C5 › C6 › C7'));
}

function ungroup() {
  const seen = new Map<string, { uploaderId: string; channel: string }>();
  for (const c of currentColumns()) for (const x of c.channels) seen.set(chanKey(x), x);
  for (const m of ev!.imps) if (!m.keyed) seen.set(chanKey(m), { uploaderId: m.uploaderId, channel: m.channel });
  const guess = (ch: string) => (ch === 'C0' ? 'start' : ch === 'C5' ? 'finish' : 'split') as Column['role'];
  const cols: Column[] = [...seen.values()]
    .sort((a, b) => a.uploaderId.localeCompare(b.uploaderId) || a.channel.localeCompare(b.channel, undefined, { numeric: true }))
    .map((x) => ({ id: channelColumnId('ch', x), name: chLabel(x), role: guess(x.channel), channels: [x], hidden: false }));
  void send({ type: 'columns', columns: cols }).then((ok) => ok && toast('One column per channel. Press Shed preset to group them again.'));
}

function setChans(colId: string, txt: string) {
  const cols = currentColumns();
  const c = cols.find((x) => x.id === colId);
  if (!c) return;
  const src = c.channels[0]?.uploaderId ?? defaultUploader();
  if (!src) { toast('No uploader yet.'); return; }
  const list = [...new Set((txt.toUpperCase().match(/C?\d+/g) ?? []).map((x) => 'C' + x.replace('C', '')))].map((ch) => ({ uploaderId: src, channel: ch }));
  if (!list.length) { toast('No channels recognised. Type them like C0, C1, C2.'); return; }
  const keys = new Set(list.map(chanKey));
  for (const o of cols) if (o !== c) o.channels = o.channels.filter((x) => !keys.has(chanKey(x)));
  c.channels = list;
  void send({ type: 'columns', columns: cols.filter((o) => o === c || o.channels.length) })
    .then((ok) => ok && toast(`${c.name} now listens to ${list.map((x, i) => `${x.channel} ${KIND_WORD[KINDS[Math.min(i, 2)]!]}`).join(', ')}`));
}

function moveCol(id: string, beforeId: string) {
  editColumns((cols) => {
    const i = cols.findIndex((x) => x.id === id);
    if (i < 0) return;
    const [c] = cols.splice(i, 1);
    const j = cols.findIndex((x) => x.id === beforeId);
    cols.splice(j < 0 ? cols.length : j, 0, c!);
  });
}

function moveTo(key: string, rowId: string, colId: string) {
  const R = ev!.R!;
  const g = R.byKey.get(key);
  if (!g) return;
  const from = R.placement.get(key)!;
  const fromRow = 'row' in from ? from.row : null;
  if (isLocked(rowId) || (fromRow && isLocked(fromRow))) { sel = null; toast(LOCKED_MSG); render(); return; }
  if (g.column.id !== colId) { toast(`That time belongs to ${g.column.name}; it can only go in its own column`); return; }
  const occ = R.cell(rowId, colId);
  sel = null;
  if (occ === g) { render(); return; }
  const acts: ActionInput[] = [];
  if (occ) acts.push(fromRow ? { type: 'pin', seqs: seqsOf(occ), row: fromRow } : { type: 'void', seqs: seqsOf(occ) });
  acts.push({ type: 'pin', seqs: seqsOf(g), row: rowId });
  // A click in the wrong place mustn't move a boat's time: say what will change first.
  const bib = (id: string) => `bib <b>${esc(rowOf(id)?.bib ?? '?')}</b>`, col = esc(g.column.name), tt = (x: Crossing) => `<b>${esc(x.time.text)}</b>`;
  const swap = !!(occ && fromRow);
  const title = swap ? `Swap ${g.column.name} times?` : occ ? `Replace ${g.column.name} time?` : `Move ${g.column.name} time?`;
  const html = swap
    ? `<p>${bib(fromRow!)} gets ${tt(occ!)} and ${bib(rowId)} gets ${tt(g)}.</p><p class="q">Use this when boats overtook or a time landed on the wrong boat. Undo swaps them back.</p>`
    : occ
      ? `<p>${tt(g)} goes in ${bib(rowId)}'s ${col}, and the time there now, ${tt(occ)}, is voided.</p><p class="q">Undo puts it back. Recover time can bring a voided time back later.</p>`
      : `<p>${tt(g)} moves${fromRow ? ` from ${bib(fromRow)}` : ''} to ${bib(rowId)}'s ${col}.${fromRow ? ` ${bib(fromRow)}'s ${col} is left empty.` : ''}</p><p class="q">Undo moves it back.</p>`;
  render();
  ask(title, html, swap ? 'Swap' : occ ? 'Replace' : 'Move', () => void send(acts.length === 1 ? acts[0]! : { type: 'many', actions: acts as never }));
}

/**
 * × on a time (and V or Delete): clear its cell. The time is voided and the cell kept empty, so
 * nothing else moves into it; the key-in box opens there for the right time (or Recover time).
 */
function voidKey(key: string) {
  const R = ev!.R!;
  const g = R.byKey.get(key);
  if (!g) return;
  const pl = R.placement.get(key);
  if (pl && 'row' in pl && isLocked(pl.row)) { toast(LOCKED_MSG); return; }
  if (sel === key) sel = null;
  if (!pl || !('row' in pl)) { void send({ type: 'void', seqs: seqsOf(g) }); return; }
  const row = pl.row, pt = g.column.id;
  void send({ type: 'many', actions: [{ type: 'void', seqs: seqsOf(g) }, { type: 'cell.clear', setId: ev!.view!, row, pt, on: true }] as never }).then((ok) => {
    if (!ok) return;
    cellSel = { row, pt };
    keyText = keyErr = '';
    render();
    document.getElementById('keyin')?.focus();
    toast(`${g.time.text} cleared. Key in the right time, or Recover time to pick one. Nothing else moved.`);
  });
}

/** Finish the event: lock every row in every set (pinning its times), then make it read-only. */
async function finishEvent(marks: Map<string, { m: EndMarks; R: Replay }>) {
  const e = ev!;
  const locks: ActionInput[] = [];
  for (const [setId, { m }] of marks) locks.push(...markActions(setId, m));
  for (const st of e.state.sets) {
    const open = st.rows.filter((r) => !r.locked);
    if (!open.length) continue;
    const R = replay(e.state, st.id, e.imps);
    for (let i = 0; i < open.length; i += 500) {
      const part = open.slice(i, i + 500);
      locks.push({ type: 'rows.lock', setId: st.id, rowIds: part.map((r) => r.id), copied: false, pins: pinsFor(part, R) });
    }
  }
  if (locks.length && !(await send(locks.length === 1 ? locks[0]! : { type: 'many', actions: locks } as ActionInput))) return;
  await send({ type: 'status', finished: true });
}

/** DNF and DNS for the boats a set leaves unfinished. Their times stay where they are (the ledger keeps them). */
function markActions(setId: string, m: EndMarks): ActionInput[] {
  const acts: ActionInput[] = [];
  for (const r of m.dnf) acts.push({ type: 'row.update', setId, rowId: r.id, patch: { status: 'DNF' } });
  for (const r of m.dns) acts.push({ type: 'row.update', setId, rowId: r.id, patch: { status: 'DNS' } });
  return acts;
}

const bibsText = (list: readonly Row[]) => {
  const b = list.map((r) => `<b>${esc(r.bib)}</b>`);
  const s = b.length <= 8 ? (b.length > 1 ? `${b.slice(0, -1).join(', ')} and ${b.at(-1)}` : b[0]!) : `${b.slice(0, 6).join(', ')} and ${b.length - 6} more`;
  return `${list.length === 1 ? 'Bib' : 'Bibs'} ${s}`;
};

/** The warning about unfinished boats: what will be marked, and what needs fixing first. */
function marksHtml(m: EndMarks, setName: string | null): string {
  const pre = setName ? `<b>${esc(setName)}:</b> ` : '';
  const one = (l: readonly Row[]) => l.length === 1;
  let h = '';
  if (m.dnf.length) h += `<p>${pre}${bibsText(m.dnf)} ${one(m.dnf) ? 'has' : 'have'} a start but no finish time: ${one(m.dnf) ? 'it' : 'they'}'ll be marked <b>DNF</b>.</p>`;
  if (m.dns.length) h += `<p>${pre}${bibsText(m.dns)} ${one(m.dns) ? 'has' : 'have'} no start or finish time: ${one(m.dns) ? 'it' : 'they'}'ll be marked <b>DNS</b>.</p>`;
  if (m.noStart.length) h += `<p class="err">${pre}${bibsText(m.noStart)} ${one(m.noStart) ? 'has' : 'have'} a finish but no start time, so no elapsed time. Key in or recover the start (right-click the cell).</p>`;
  return h;
}

const MARK_BOX = '<label class="markend"><input type="checkbox" id="markEnd" checked> <span><b>Mark them DNF and DNS.</b> Untick to stop for now and carry on later, for a hold-up partway through. Undo clears the marks.</span></label>';
const markChecked = () => document.querySelector<HTMLInputElement>('#markEnd')?.checked ?? false;

/** Stop the live set. Boats it leaves without times are marked DNF or DNS, after a warning. */
function stopLive() {
  const e = ev!, st = e.state.sets.find((s) => s.id === liveSetId(e.state));
  const stop = async (acts: ActionInput[], m?: EndMarks) => {
    if (acts.length && !(await send(acts.length === 1 ? acts[0]! : { type: 'many', actions: acts } as ActionInput))) return;
    if (!(await send({ type: 'live', setId: null }))) return;
    const marked = acts.length && m ? ` ${[m.dnf.length ? `${m.dnf.length} marked DNF` : '', m.dns.length ? `${m.dns.length} marked DNS` : ''].filter(Boolean).join(', ')} (Undo clears the marks).` : '';
    toast(`${st?.name ?? 'The live set'} stopped.${marked} Impulses are still recorded but won't go on any sheet until you make a set live.`);
  };
  if (!st) { void stop([]); return; }
  const R = replay(e.state, st.id, e.imps), m = endMarks(R, st.rows);
  const marks = m.dnf.length + m.dns.length;
  if (!marks && !m.noStart.length) { void stop([]); return; }
  ask(`Stop ${st.name}?`, `${marksHtml(m, null)}${marks ? MARK_BOX : ''}<p class="q">New impulses are still recorded but go on no sheet until you make a set live.</p>`, `Stop ${st.name}`, () => {
    void stop(markChecked() ? markActions(st.id, m) : [], m);
  });
}

/** Finish the event: the same marks for every set that has been live, then lock everything. */
function finishDlg() {
  const e = ev!;
  const all = new Map<string, { m: EndMarks; R: Replay }>();
  let html = '', marks = 0;
  const ran = e.state.sets.filter((st) => e.state.live.some((p) => p.setId === st.id));
  for (const st of ran) {
    const R = replay(e.state, st.id, e.imps), m = endMarks(R, st.rows);
    if (!m.dnf.length && !m.dns.length && !m.noStart.length) continue;
    all.set(st.id, { m, R });
    marks += m.dnf.length + m.dns.length;
    html += marksHtml(m, ran.length > 1 ? st.name : null);
  }
  ask('Finish this event?', `${html}${marks ? MARK_BOX : ''}<p>The event becomes read-only, any live set stops and every row in every set is locked, so its times stay where they are. You can reopen it later for corrections (unlock the rows you need to change); both are recorded in the history.</p>`, 'Finish event', () => {
    void finishEvent(markChecked() ? all : new Map());
  });
}

/**
 * A false time (a splash, a bird): void it. Nothing else moves (every time stays where it landed),
 * and the cell is left open, so this boat's real time can still land there when it comes.
 */
function falseTime(key: string) {
  const R = ev!.R!;
  const g = R.byKey.get(key);
  if (!g) return;
  const pl = R.placement.get(key);
  if (pl && 'row' in pl && isLocked(pl.row)) { toast(LOCKED_MSG); return; }
  if (sel === key) sel = null;
  void send({ type: 'void', seqs: seqsOf(g) }).then((ok) => ok && toast(`${g.time.text} voided as a false time. Nothing else moved; this boat's next ${g.column.name} time can land here.`));
}

async function keyIn() {
  if (!cellSel || !ev?.R) return;
  const R = ev.R, txt = keyText.trim(), r = rowOf(cellSel.row), c = colOf(cellSel.pt);
  if (!r || !c) return;
  const stT = R.start && R.cell(r.id, R.start.id), fiT = R.finish && R.cell(r.id, R.finish.id);
  const isStart = c === R.start;
  const timeline = ev.timeline;
  const k = keyedTime(txt, { isStart, start: stT, finish: fiT }, (m) => timeline.at(m, Date.now()));
  if ('error' in k) { keyErr = k.error; render(); return; }
  const { time, at } = k;
  if (ev.state.finished) { toast(FINISHED_MSG); return; }
  const target = { ...cellSel };
  cellSel = null; keyText = keyErr = '';
  // A time already in the cell is replaced (the ledger voids it in the same step); nothing else moves.
  try {
    const res = await api.keyIn(ev.id, { setId: ev.view!, pointId: c.id, time, rowId: target.row, typed: txt, happenedAt: new Date(ev.timeline.wallMs(at)).toISOString(), seenSeq: seenSeq(ev) });
    addImpulse(res.impulse, true);
    addEntries(res.entries, false);
    render();
    toast(`Backup time ${time} keyed in for bib ${r.bib}`);
  } catch (e) {
    if (ev && staleRefused(ev, e)) { render(); return; }
    toast(errText(e));
    render();
  }
}

/** Recover time lists this many times either side of the boat's own; "Show all" lists the rest. */
const RECOVER_AROUND = 25;

function openRecover(rowId: string, colId: string, all = false) {
  hideMenu();
  const R = ev!.R!, list = rows(), idx = list.findIndex((r) => r.id === rowId), r = list[idx], c = colOf(colId);
  if (!r || !c) return;
  const tAt = (i: number) => R.cell(list[i]!.id, colId) ?? null;
  let lo = -1n, hi = 1n << 62n;
  for (let i = idx - 1; i >= 0; i--) { const g = tAt(i); if (g) { lo = g.at; break; } }
  for (let i = idx + 1; i < list.length; i++) { const g = tAt(i); if (g) { hi = g.at; break; } }
  const st = R.start && c !== R.start ? R.cell(rowId, R.start.id) : undefined;
  if (st && st.at > lo) lo = st.at;
  const gs = R.crossings.filter((g) => g.column.id === colId).sort((a, b) => (a.at < b.at ? -1 : 1));
  $('#recT').textContent = `Recover a time for bib ${r.bib}${r.name ? ` (${r.name})` : ''}, ${c.name}`;
  const cur = R.cell(rowId, colId);
  // Where this boat's time most likely is: its nearest time plus the usual gap on the other boats.
  const p = probableTime(R, rowId, colId);
  const near = p ? nearestTo(p, gs) : null;
  const gapText = (us: bigint) => {
    const s = Number(us < 0n ? -us : us) / 1e6, sign = us < 0n ? '−' : '+';
    return `${sign} ${s >= 60 ? `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}` : `${s.toFixed(1)} s`}`;
  };
  const prob = p ? `<div class="recprob">Probable time ≈ <b>${p.text}</b> <span class="q">(${p.from === 'scheduled start' ? `its scheduled start ${esc(r.sched)}` : `its ${esc(p.from)} time`} ${gapText(p.gap)}, the usual gap on ${p.boats === 1 ? '1 other boat' : `${p.boats} other boats`})</span></div>` : '';
  $('#recCur').innerHTML = (cur ? `In this cell now: <b>${cur.time.text}</b> <span class="q">${cur.hand ? 'keyed in by hand' : `${esc(chLabel(cur.used))} ${KIND_WORD[cur.kind] ?? cur.kind}`}</span>` : '<span class="q">This cell is empty.</span>') + prob;
  $('#recP').textContent = `Every time recorded on ${c.channels.map(chLabel).join(' › ')} in this set, oldest first. Each crossing reads in priority order, primary first; the one in use is filled or outlined. Highlighted times fall between the neighbouring boats. Choosing one puts it in this cell: the time already there is voided, or swaps if the chosen time came from another row.`;
  const bibOf = new Map(list.map((x) => [x.id, x.bib]));
  const onRow = (g: Crossing) => { const pl = R.placement.get(g.key)!; return 'row' in pl ? pl.row : null; };
  const isLikely = (g: Crossing) => g.at > lo && g.at < hi && onRow(g) !== rowId;
  const near2 = (g: Crossing) => g === near;
  // A set live for days can hold thousands of times on a column: list the ones around this boat.
  let shown = gs;
  if (!all && gs.length > 2 * RECOVER_AROUND + 1) {
    let a = gs.findIndex((g) => onRow(g) === rowId || isLikely(g) || near2(g));
    if (a < 0) a = Math.max(0, gs.findIndex((g) => g.at > lo));
    if (a < 0) a = gs.length - 1;
    let b = a;
    for (let i = a + 1; i < gs.length && i <= a + 4 * RECOVER_AROUND; i++) if (onRow(gs[i]!) === rowId || isLikely(gs[i]!) || near2(gs[i]!)) b = i;
    shown = gs.slice(Math.max(0, a - RECOVER_AROUND), b + RECOVER_AROUND + 1);
  }
  const more = shown.length < gs.length
    ? `<p class="q recmore">Showing ${shown.length} of ${gs.length} times, those around this boat. <button class="linkish" data-recall="${esc(rowId)}|${esc(colId)}">Show all ${gs.length}</button></p>` : '';
  $('#recList').innerHTML = gs.length ? more + shown.map((g) => {
    const pl = R.placement.get(g.key)!;
    const on = 'row' in pl ? pl.row : null;
    const likely = isLikely(g);
    const isCur = on === rowId;
    const status = isCur ? '<span class="curtag">IN THIS CELL NOW</span>' : on ? `on bib ${esc(bibOf.get(on) ?? '?')}` : 'tray' in pl ? (pl.tray === 'voided' ? 'voided' : pl.tray === 'cleared on device' ? 'cleared on the device' : pl.tray === 'paused' ? 'arrived while paused' : 'not on any row') : '';
    const tag = g.kind === 'primary' ? '' : `<span class="ktag ${g.kind}">${KIND_WORD[g.kind] ?? g.kind}</span>`;
    const chans = g.hand ? `<button data-rec="${esc(g.key)}|hand|${esc(rowId)}|${esc(colId)}">Use keyed-in time <b>${g.time.text}</b></button>`
      : c.channels.map((x, ci) => {
        const m = g.imps.find((y) => y.uploaderId === x.uploaderId && y.channel === x.channel);
        const kind = KINDS[Math.min(ci, 2)]!;
        const lv = ` lv${Math.min(ci, 2)} k-${kind}`, arr = ci ? '<span class="harr" aria-hidden="true">›</span>' : '';
        const k = chanKey(x);
        return arr + (m ? `<button class="${g.used === m ? 'use' : ''}${lv}" data-rec="${esc(g.key)}|${esc(k)}|${esc(rowId)}|${esc(colId)}" title="${isCur && g.used === m ? 'In use now' : 'Use the ' + KIND_WORD[kind] + ' time'}">${esc(chLabel(x))} ${kind} <b>${m.time.text}</b></button>` : `<span class="miss${lv}">${esc(chLabel(x))} did not fire</span>`);
      }).join('');
    const off = g === near && p ? g.time.micros - p.micros : null;
    const probTag = off !== null ? `<span class="probtag">closest to probable (${gapText(off)})</span>` : '';
    return `<div class="ri k-${g.kind}${isCur ? ' cur' : ''}${likely ? ' likely' : ''}${g === near ? ' probable' : ''}${g.void ? ' vd' : ''}"><div class="rt"><b>${g.time.text}</b>${tag}<span class="q">${status}</span>${probTag}</div><div class="rc">${chans}</div></div>`;
  }).join('') + more : '<p class="q">Nothing has been recorded on these channels in this set yet.</p>';
  const d = $<HTMLDialogElement>('#rec');
  if (!d.open) d.showModal();
  (d.querySelector('.ri.cur') ?? d.querySelector('.ri.probable') ?? d.querySelector('.ri.likely'))?.scrollIntoView({ block: 'center' });
}

function recover(key: string, ch: string, rowId: string, colId: string) {
  $<HTMLDialogElement>('#rec').close();
  const R = ev!.R!;
  const g = R.byKey.get(key), occ = R.cell(rowId, colId), from = R.placement.get(key), r = rowOf(rowId);
  if (!g || !r || !from) return;
  const fromRow = 'row' in from ? from.row : null;
  if (r.locked) { toast(LOCKED_MSG); return; }
  if (fromRow && fromRow !== rowId && isLocked(fromRow)) { toast(`That time is on a locked row (bib ${rowOf(fromRow)?.bib}). Unlock it first.`); return; }
  if (occ === g && (ch === 'hand' || chanKey(g.used) === ch)) return;
  sel = null; cellSel = null;
  const acts: ActionInput[] = [];
  if (occ && occ !== g) acts.push(fromRow && fromRow !== rowId ? { type: 'pin', seqs: seqsOf(occ), row: fromRow } : { type: 'void', seqs: seqsOf(occ) });
  if (ch !== 'hand') acts.push({ type: 'choose', key, channel: ch });
  acts.push({ type: 'pin', seqs: seqsOf(g), row: rowId });
  const picked = g.imps.find((m) => chanKey(m) === ch) ?? g.used;
  void send({ type: 'many', actions: acts as never }).then((ok) => ok && toast(`${picked.time.text} recovered into bib ${r.bib}`));
}

function hideMenu() { $('#menu').hidden = true; }
function placeMenu(x: number, y: number) {
  const m = $('#menu');
  m.hidden = false;
  m.style.left = Math.min(x, innerWidth - m.offsetWidth - 8) + 'px';
  m.style.top = Math.min(y, innerHeight - m.offsetHeight - 8) + 'px';
  m.querySelector('button')?.focus();
}
function showMenu(x: number, y: number, rowId: string, colId: string) {
  const R = ev!.R!, g = R.cell(rowId, colId), pl = g && R.placement.get(g.key);
  $('#menu').innerHTML = isLocked(rowId) ? `<button data-unlock="${esc(rowId)}">Unlock row</button>`
    : `<button data-recover="${esc(rowId)}|${esc(colId)}">Recover time…</button><button data-keyat="${esc(rowId)}|${esc(colId)}">Key in backup time…</button>${g ? `<button data-void="${esc(g.key)}">Clear (key in or recover a time)</button><button data-falsetime="${esc(g.key)}" title="For a splash or a bird: void it and leave the cell open for this boat's real time">False time: void, the real time can land here</button>` : R.cleared(rowId, colId) ? `<button data-unclear="${esc(rowId)}|${esc(colId)}">Let automatic times land here again</button>` : ''}`;
  placeMenu(x, y);
}
function showRowMenu(x: number, y: number, rowId: string) {
  const r = rowOf(rowId);
  if (!r) return;
  $('#menu').innerHTML = `<button data-rerun="${esc(rowId)}">Add rerun for bib ${esc(r.bib)}</button>${r.locked ? `<button data-unlock="${esc(rowId)}">Unlock row</button>` : `<button data-lock="${esc(rowId)}">Lock row</button>`}<button data-sttimes="${esc(rowId)}|set">Start times from here…</button><button data-bibs="${esc(rowId)}">Bibs from here…</button><button data-sttimes="${esc(rowId)}|delay">Delay from here…</button><button data-rowmv="${esc(rowId)}|-1">Move row up</button><button data-rowmv="${esc(rowId)}|1">Move row down</button>${r.locked ? '' : `<button data-rowdel="${esc(rowId)}">Remove row</button>`}`;
  placeMenu(x, y);
}

function addRerun(rowId: string) {
  const R = ev!.R!, r = rowOf(rowId)!;
  const nx = R.start && isLive() ? R.next.get(R.start.id) ?? -1 : -1;
  void send({ type: 'rows.add', setId: ev!.view!, at: nx >= 0 ? nx : null, rows: [{ id: uuid(), bib: r.bib, name: r.name, sched: '', label: 'Rerun' }] })
    .then((ok) => ok && toast(`Rerun for bib ${r.bib} added ${nx >= 0 ? 'as the next start' : 'at the end'}. Rename it in the Run column, or move the row.`));
}

/**
 * The set dialog: a new set (paste a start list, or copy the competitors from another set),
 * adding to a set's start list, or renaming one. Rows without a bib are numbered from a first
 * bib, skipping missing ones, so every row the dialog saves has a bib.
 */
function setDialog(
  title: string, name: string, ok: (name: string, list: PastedRow[], mode: string) => void,
  opts: { nameOnly?: boolean; mode?: boolean; kept?: number; copy?: boolean; taken?: { all: readonly Row[]; kept: readonly Row[] } } = {},
) {
  $('#setT').textContent = title;
  $<HTMLInputElement>('#setName').value = name;
  const ta = $<HTMLTextAreaElement>('#setList');
  ta.value = '';
  $('#setInfo').textContent = '';
  const sets = opts.copy ? ev?.state.sets.filter((x) => x.rows.length) ?? [] : [];
  $('#srcMode').hidden = !sets.length;
  $<HTMLInputElement>('#srcMode input[value=paste]').checked = true;
  $<HTMLInputElement>('#srcCopy input[value=keep]').checked = true;
  $<HTMLSelectElement>('#cpOrder').value = 'start';
  const view = viewSet();
  $('#cpFrom').innerHTML = sets.map((x) => `<option value="${esc(x.id)}"${x.id === view?.id ? ' selected' : ''}>${esc(x.name)} (${plural(x.rows.length, 'row')})</option>`).join('');
  $('#pmode').hidden = !opts.mode;
  if (opts.mode) $<HTMLInputElement>('#pmode input[value=append]').checked = true;
  const first = $<HTMLInputElement>('#bibFirst'), missing = $<HTMLInputElement>('#bibMissing');
  missing.value = '';
  let firstTyped = false;
  first.oninput = () => { firstTyped = true; upd(); };
  const d = $<HTMLDialogElement>('#setDlg'), okBtn = $<HTMLButtonElement>('#setOk');
  const checked = (n: string) => document.querySelector<HTMLInputElement>(`input[name="${n}"]:checked`)?.value ?? '';
  const copying = () => !!sets.length && checked('src') === 'copy';
  /** Bibs the new rows mustn't take: the rows staying in the set. */
  const taken = () => (checked('pmode') === 'replace' ? opts.taken?.kept : opts.taken?.all) ?? [];
  /** What Save would add, with every bib filled in; or why it can't. */
  const result = (): { list: PastedRow[]; numbered: string[]; error?: string } => {
    let list: PastedRow[];
    if (copying()) {
      const from = ev!.state.sets.find((x) => x.id === $<HTMLSelectElement>('#cpFrom').value);
      if (!from) return { list: [], numbered: [] };
      const R = replay(ev!.state, from.id, ev!.imps);
      list = copyCompetitors(from.rows, (id) => elapsed(R, id), $<HTMLSelectElement>('#cpOrder').value as CopyOrder);
      if (checked('cpBibs') === 'fresh') list = list.map((x) => ({ ...x, bib: '' }));
    } else list = parseStartList(ta.value);
    const blanks = list.filter((x) => !x.bib).length;
    if (!blanks) return { list, numbered: [] };
    const f = parseFirstBib(first.value), m = parseBibList(missing.value);
    if (f === null) return { list, numbered: [], error: 'The first bib is a whole number, like 1.' };
    if (m === null) return { list, numbered: [], error: 'Type missing bibs as numbers, like 7, 12 or 20-25.' };
    const filled = fillBibs(list, f, m, copying() ? [] : taken());
    return { list: filled, numbered: filled.filter((_, i) => !list[i]!.bib).map((x) => x.bib) };
  };
  const upd = () => {
    if (opts.nameOnly) return;
    const cp = copying();
    $('#srcPaste').hidden = cp;
    $('#srcCopy').hidden = !cp;
    // Numbering carries on after the bibs already in the set, until the first bib is typed.
    if (!firstTyped) first.value = String(cp ? 1 : nextBib(taken()));
    const r = result(), l = r.list;
    $('#bibNum').hidden = !r.numbered.length && !r.error?.includes('bib');
    if (cp) {
      const shown = l.slice(0, 4).map((x) => `${esc(x.bib)}${x.name ? ' ' + esc(x.name) : ''}`);
      $('#setInfo').innerHTML = r.error ? `<span class="err">${esc(r.error)}</span>` : `${plural(l.length, 'competitor')}${l.length ? `: ${shown.join(', ')}${l.length > 4 ? ', …' : '.'}` : '.'}`;
    } else {
      const n = r.numbered, few = n.length <= 6;
      const numbered = n.length ? ` ${plural(n.length, 'competitor')} without a bib: ${n.length === 1 ? `bib ${n[0]}` : few ? `bibs ${n.slice(0, -1).join(', ')} and ${n.at(-1)}` : `bibs ${n[0]} to ${n.at(-1)}`}.` : '';
      $('#setInfo').innerHTML = (r.error ? `<span class="err">${esc(r.error)}</span> ` : '')
        + esc(`${plural(l.length, 'competitor')} read${l.length ? `: ${l.filter((x) => x.name).length} with names, ${l.filter((x) => x.sched).length} with start times` : ''}.${numbered}${opts.kept ? ` ${opts.kept} rows already have times or are locked; a paste never changes them.` : ''}`);
    }
    okBtn.disabled = !!r.error;
  };
  ta.hidden = !!opts.nameOnly;
  $('#setHelp').hidden = !!opts.nameOnly;
  if (opts.nameOnly) { $('#srcMode').hidden = true; $('#srcCopy').hidden = true; $('#bibNum').hidden = true; $('#srcPaste').hidden = false; }
  ta.oninput = upd;
  missing.oninput = upd;
  d.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input[type=radio],select').forEach((el) => { el.onchange = upd; });
  upd();
  d.returnValue = '';
  d.onclose = () => {
    okBtn.disabled = false;
    if (d.returnValue !== 'ok') return;
    const r = opts.nameOnly ? { list: [] } : result();
    ok($<HTMLInputElement>('#setName').value.trim() || 'Untitled', r.list, checked('pmode') || 'append');
  };
  d.showModal();
  (opts.mode ? ta : $('#setName')).focus();
}

/**
 * Choose the event's uploaders. The likely ones come first (already chosen,
 * used at this event's site, yours, your organisations', recently active), each with its status,
 * including "live on <event> (<lead>)" when it's in use elsewhere.
 */
let pickFilter = '';
async function chooseTimys(again = false) {
  const e = ev!;
  let live: LiveUploader[] = [], siteUps: string[] = [], orgIds: string[] = [];
  try {
    const [ups, lv, sd, os] = await Promise.all([
      ledger.listUploaders(), api.liveUploaders().catch(() => [] as LiveUploader[]),
      e.detail.event.siteId ? api.site(e.detail.event.siteId).catch(() => null) : Promise.resolve(null),
      appMode === 'network' ? api.organisations().catch(() => []) : Promise.resolve([]),
    ]);
    e.uploaders = ups; live = lv; siteUps = sd?.uploaderIds ?? []; orgIds = os.filter((o) => o.mine).map((o) => o.id);
  } catch (x) { toast(errText(x)); return; }
  if (!again) pickFilter = '';
  const f = pickFilter.toLowerCase();
  const all = likelyFirst(e.uploaders, me, { chosen: e.state.uploaders, site: siteUps, orgs: orgIds });
  const inMyOrg = (u: (typeof all)[number]) => u.organisations.find((o) => orgIds.includes(o.id));
  if (!all.length) { toast('No uploaders are registered yet. Register one on the Uploaders page.'); return; }
  const shown = all.filter((u) => e.state.uploaders.includes(u.id) || (f ? `${u.name} ${u.device ?? ''} ${u.organisations.map((o) => o.name).join(' ')}`.toLowerCase().includes(f) : siteUps.includes(u.id) || u.canManage && appMode === 'network' && u.admins.some((a) => a.id === me?.id) || !!inMyOrg(u) || isOnline(u) || recentlyActive(u, 86_400_000) || appMode === 'local'));
  const why = (u: (typeof all)[number]) => siteUps.includes(u.id) ? 'used at this site' : appMode === 'network' && u.admins.some((a) => a.id === me?.id) ? 'you look after it' : inMyOrg(u) ? esc(inMyOrg(u)!.name) : '';
  const line = (u: (typeof all)[number]) => {
    const l = live.find((x) => x.uploaderId === u.id && x.eventId !== e.id);
    return `<label data-up="${esc(u.id)}"><input type="checkbox" value="${esc(u.id)}"${e.state.uploaders.includes(u.id) ? ' checked' : ''}> <b>${esc(u.name)}</b> <span class="fired"></span> <span class="q">${esc(u.device ?? '')}${why(u) ? ' · ' + why(u) : ''}</span>
      <span>${statusHtml(u, esc, l)}</span></label>`;
  };
  ask('Uploaders for this event', `<p class="q">Choose the uploaders that feed this event.${appMode === 'network' ? ' With none chosen, it gets no times.' : ' With none chosen, every uploader does.'} Choosing someone else's only reads its times; it never affects their race.</p>
    <div class="grp" style="margin-bottom:8px"><input id="pickSearch" class="search" type="search" placeholder="Search all uploaders, by name, device or organisation" value="${esc(pickFilter)}" aria-label="Search uploaders" style="flex:1">
    <button type="button" id="pickIdentify" title="Make a channel fire: the uploader it belongs to is highlighted">Identify</button></div>
    <p class="q" id="pickIdHelp" hidden><b>Identifying:</b> make the device in front of you fire (break a beam, press a button, cross a phone\'s line…), or press <b>Send a test impulse</b> in Apturo Uploader. The uploader it belongs to is highlighted and ticked.</p>
    <div class="srcs">${shown.map(line).join('') || '<span class="q">No uploaders match. Search by name or device.</span>'}</div>`,
    'Save', () => {
      const ids = [...document.querySelectorAll<HTMLInputElement>('#askB input[type=checkbox]:checked')].map((x) => x.value);
      void send({ type: 'uploaders', uploaderIds: ids });
    });
  pickLine = (id) => { const u = all.find((x) => x.id === id); return u ? line(u) : null; };
}
/** Fire to identify in the uploader picker: the uploader that fired is highlighted, ticked and moved to the top. */
let pickLine: (id: string) => string | null = () => null;
function pickIdentify() {
  const dlg = $<HTMLDialogElement>('#ask');
  $('#pickIdHelp').hidden = false;
  $<HTMLButtonElement>('#pickIdentify').disabled = true;
  watchFired(bgLedger, (f) => {
    const list = dlg.querySelector('.srcs');
    if (!list) return;
    let row = list.querySelector<HTMLElement>(`label[data-up="${CSS.escape(f.uploaderId)}"]`);
    if (!row) {
      const h = pickLine(f.uploaderId);
      if (!h) return;
      list.insertAdjacentHTML('afterbegin', h);
      row = list.querySelector<HTMLElement>(`label[data-up="${CSS.escape(f.uploaderId)}"]`)!;
    }
    list.prepend(row);
    row.classList.remove('hitrow'); void row.offsetWidth; row.classList.add('hitrow');
    row.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked = true;
    row.querySelector('.fired')!.textContent = `fired ${f.channel}`;
  }, () => dlg.open);
}

/** Rename the event, or change its date or time zone (leads). */
function detailsDlg() {
  const e = ev!, d = e.detail.event;
  const zones = (Intl as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? [];
  const tz = d.timeZone ?? myZone;
  ask('Event details', `<p><label>Name<br><input id="edName" value="${esc(d.name)}" maxlength="120" style="width:100%"></label></p>
    <p><label>Date<br><input id="edDate" type="date" value="${esc(d.date ?? '')}"></label></p>
    <p><label>Time zone<br><input id="edZone" list="edZones" value="${esc(tz)}" maxlength="60" style="width:100%"></label>
    <datalist id="edZones">${zones.map((z) => `<option value="${esc(z)}">`).join('')}</datalist></p>
    <p class="q">The time zone decides when the event is "today" in the event list. Times on the race sheet are always shown exactly as the device reports them.</p>`, 'Save', () => {
    const name = $<HTMLInputElement>('#edName').value.trim(), date = $<HTMLInputElement>('#edDate').value || null, timeZone = $<HTMLInputElement>('#edZone').value.trim() || null;
    void api.update(e.id, { ...(name ? { name } : {}), date, timeZone }).then((s) => {
      if (ev !== e) return;
      e.detail = { ...e.detail, event: { ...e.detail.event, name: s.name, date: s.date, timeZone: s.timeZone } };
      render();
      toast('Saved');
    }, (x) => toast(errText(x)));
  });
}

/** Swap an uploader that's failed for a spare: its columns move to the spare's channels, in one step that Undo reverses. */
async function swapDlg() {
  const e = ev!;
  let live: LiveUploader[] = [];
  try { [e.uploaders, live] = await Promise.all([ledger.listUploaders(), api.liveUploaders().catch(() => [] as LiveUploader[])]); } catch (x) { toast(errText(x)); return; }
  const mine = e.state.uploaders;
  const spares = likelyFirst(e.uploaders, me).filter((u) => !mine.includes(u.id));
  const label = (u: UploaderWithKeys) => {
    const s = u.status, l = live.find((x) => x.uploaderId === u.id && x.eventId !== e.id);
    return `${u.name}${u.device ? ` (${u.device})` : ''} · ${!s ? 'never checked in' : s.online ? 'online' : `offline since ${ago(s.checkedInAt)}`}${l ? ` · live on ${l.eventName}` : ''}`;
  };
  ask('Swap an uploader', `<p class="q">If one fails mid-race, swap in a spare: its columns use the same channels on the spare from now on. Times already on the sheet stay where they are. Undo swaps back.</p>
    <p><label>Replace <select id="swapFrom" style="max-width:100%">${mine.map((id) => `<option value="${esc(id)}">${esc(srcName(id))}</option>`).join('')}</select></label></p>
    <p><label>with <select id="swapTo" style="max-width:100%">${spares.map((u) => `<option value="${esc(u.id)}">${esc(label(u))}</option>`).join('')}</select></label></p>
    ${spares.length ? '' : '<p class="err">No other uploaders are registered.</p>'}`, 'Swap', () => {
    const from = $<HTMLSelectElement>('#swapFrom').value, to = $<HTMLSelectElement>('#swapTo').value;
    if (!from || !to) return;
    const fromName = srcName(from), toName = e.uploaders.find((u) => u.id === to)?.name ?? 'the spare';
    void send({ type: 'swap', from, to }).then((ok) => ok && toast(`${fromName} swapped for ${toName}. ${fromName}'s earlier times stay where they are. Undo swaps back.`));
  });
}
document.addEventListener('click', (c) => { if ((c.target as HTMLElement).closest('#pickIdentify')) pickIdentify(); });
document.addEventListener('keydown', (k) => {
  const t = k.target as HTMLInputElement;
  if (t.id === 'pickSearch' && k.key === 'Enter') { k.preventDefault(); pickFilter = t.value; $<HTMLDialogElement>('#ask').close(); void chooseTimys(true); }
});

function copyAll() {
  const R = ev!.R!, list = rows();
  const vis = R.columns.filter((c) => !c.hidden && c.role !== 'ignored');
  const runs = runLabels(list), dup = [...runs.values()].some(Boolean), named = list.some((r) => r.name);
  const head = ['Bib', ...(named ? ['Name'] : []), ...(dup ? ['Run'] : []), ...vis.map((c) => c.name), 'Elapsed'].join('\t');
  const lines = list.map((r) => {
    const s = R.start && R.cell(r.id, R.start.id), f = R.finish && R.cell(r.id, R.finish.id);
    const el = s && f ? (f.at < s.at ? 'CHECK' : elapsedText(s, f)) : r.status || (R.dns.has(r.id) ? 'DNS' : '');
    return [r.bib, ...(named ? [r.name.replace(/\s+/g, ' ')] : []), ...(dup ? [(runs.get(r.id) ?? '').replace(/^run /, '')] : []), ...vis.map((c) => R.cell(r.id, c.id)?.time.text ?? ''), el].join('\t');
  });
  const done = list.filter((r) => !r.locked && (r.status || R.dns.has(r.id) || (R.start && R.finish && R.cell(r.id, R.start.id) && R.cell(r.id, R.finish.id))));
  void copy([head, ...lines].join('\n'), `${list.length} rows; ${done.length} finished rows locked`);
  if (done.length) void send({ type: 'rows.lock', setId: ev!.view!, rowIds: done.map((r) => r.id), copied: true, pins: pinsFor(done) });
}

// ---------- events ----------
document.addEventListener('contextmenu', (e) => {
  if (!ev?.R || mode !== 'sheet') return;
  const t = e.target as HTMLElement;
  const bc = t.closest<HTMLElement>('td.bibc');
  if (bc) { e.preventDefault(); if (!ev.state.finished) showRowMenu(e.clientX, e.clientY, bc.dataset.row!); return; }
  const td = t.closest<HTMLElement>('td.c');
  if (!td) return;
  e.preventDefault();
  if (ev.state.finished) { toast(FINISHED_MSG); return; }
  showMenu(e.clientX, e.clientY, td.dataset.row!, td.dataset.pt!);
});
document.addEventListener('scroll', hideMenu, true);

document.addEventListener('submit', (e) => {
  const f = e.target as HTMLFormElement;
  if (f.id === 'linkForm') { e.preventDefault(); void finishLink(f); return; }
  if (f.id === 'recoverForm') { e.preventDefault(); void requestRecovery(); return; }
  if (f.id === 'signupForm') { e.preventDefault(); void requestSignup(); return; }
  if (f.id === 'inviteForm') { e.preventDefault(); void invite(); return; }
  if (f.id === 'pplAdd') { e.preventDefault(); void addPerson(); return; }
  if (f.id === 'rkForm') { e.preventDefault(); void makeReadKey(); return; }
  if (f.id === 'aikForm') {
    e.preventDefault();
    const name = $<HTMLInputElement>('#aikName').value.trim();
    if (name) void makeAiKey(name, $<HTMLInputElement>('#aikRo').checked);
    return;
  }
  if (f.id === 'meForm') {
    e.preventDefault();
    const name = $<HTMLInputElement>('#meName').value.trim();
    if (name) void auth.updateMe(name).then((u) => { me = u; setActor(u.displayName, false); toast('Name saved'); void showAccount(); }, (x) => toast(errText(x)));
    return;
  }
  if (f.id === 'nameForm') {
    e.preventDefault();
    const name = $<HTMLInputElement>('#gateName').value.trim().slice(0, 60);
    if (!name) return;
    setActor(name);
    changingName = false;
    void route();
    return;
  }
  if (f.id !== 'newEv') return;
  e.preventDefault();
  const data = new FormData(f);
  const name = String(data.get('name') ?? '').trim();
  const date = String(data.get('date') ?? '') || undefined;
  const setup = String(data.get('setup') ?? '');
  const copyFrom = setup.startsWith('ev:') ? setup.slice(3) : undefined;
  const configId = setup.startsWith('cfg:') ? setup.slice(4) : undefined;
  void api.create({ name, date, copyFrom, configId }).then((d) => { location.hash = `#/events/${d.event.id}`; }).catch((x) => toast(errText(x)));
});

document.addEventListener('click', (e) => {
  const target = e.target as HTMLElement;
  if (!target.closest('#menu')) hideMenu();
  if (target.id === 'recClose') { $<HTMLDialogElement>('#rec').close(); return; }
  if (target.dataset.recall) { const [r, c] = target.dataset.recall.split('|'); openRecover(r!, c!, true); return; }
  if (target.id === 'chname') { changingName = true; void route(); return; }
  if (target.id === 'gateCancel') { changingName = false; void route(); return; }
  if (target.closest('#signout')) { void auth.logout().finally(() => { me = null; location.hash = '#/'; void route(); }); return; }
  if (target.id === 'signin') { void signIn(); return; }
  if (target.id === 'addkey') { void addPasskey(); return; }
  if (target.dataset.copyfrom) { void copy(document.getElementById(target.dataset.copyfrom)?.textContent ?? '', 'it'); return; }
  if (target.dataset.rmapp) {
    void api.endAppAccess(target.dataset.rmapp).then(() => { toast('Stopped. It asks you to sign in again if you want to change uploaders there.'); void showAccount(); }, (x) => toast(errText(x)));
    return;
  }
  if (target.dataset.rmaik) {
    const id = target.dataset.rmaik, name = target.dataset.aikname ?? 'this key';
    ask(`Revoke ${name}?`, '<p>Any assistant using it stops working straight away. Changes it already made stay.</p>', 'Revoke', () =>
      void api.revokePersonalKey(id).then(() => { toast(`${name} revoked`); void showAccount(); }, (x) => toast(errText(x))));
    return;
  }
  if (target.dataset.rmrk) {
    const id = target.dataset.rmrk, name = target.dataset.rkname ?? 'this key';
    ask(`Revoke ${name}?`, '<p>The app using it stops getting impulses straight away.</p>', 'Revoke', () =>
      void api.revokeReadKey(id).then(() => { toast(`${name} revoked`); void showApps(); }, (x) => toast(errText(x))));
    return;
  }
  if (target.id === 'delacct') { deleteAccount(); return; }
  if (target.id === 'evMine' || target.id === 'evAll') {
    allEvents = target.id === 'evAll';
    localStorage.setItem('console.allEvents', allEvents ? '1' : '0');
    void showList();
    return;
  }
  if (target.dataset.rmkey) { void removePasskey(target.dataset.rmkey); return; }
  if (target.id === 'auditMore') { void showAudit(true); return; }
  if (target.id === 'evPeople') { pplLast = null; void showPeopleDlg(); return; }
  if (target.id === 'pplCopy' && pplLast?.invited?.url) { void copy(pplLast.invited.url, 'the link'); return; }
  const inv = target.closest<HTMLElement>('[data-invyes],[data-invno]');
  if (inv) {
    const yes = !!inv.dataset.invyes;
    inv.closest('.inv')?.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    void api.answerInvitation((inv.dataset.invyes ?? inv.dataset.invno)!, yes).then((r) => {
      if (yes) location.hash = `#/events/${r.eventId}`;
      else { toast('Declined'); void route(); }
    }, (x) => { toast(errText(x)); void route(); });
    return;
  }
  if (target.dataset.evrm && ev) {
    const self = target.dataset.evrm === me?.id;
    pplAction(api.removePerson(ev.id, target.dataset.evrm), self ? "You're off the event" : 'Taken off the event. Add them again to undo.');
    return;
  }
  if (target.dataset.evinv && ev) { pplAction(api.cancelInvite(ev.id, target.dataset.evinv), 'Invite cancelled'); return; }
  if (target.id === 'copylink' && lastLink) { void copy(lastLink.sent.url, 'the link'); return; }
  if (target.id === 'hidelink') { lastLink = null; void showPeople(); return; }
  if (target.dataset.resend) {
    const id = target.dataset.resend;
    void auth.resendInvite(id).then((r) => { lastLink = { what: 'A new invite', to: r.invite.email, sent: r }; void showPeople(); }, (x) => toast(errText(x)));
    return;
  }
  if (target.dataset.revoke) { peopleAction(auth.revokeInvite(target.dataset.revoke), 'Invite cancelled. Its link no longer works.'); return; }
  if (target.dataset.restore) { peopleAction(auth.restoreUser(target.dataset.restore), 'Restored. They can sign in with their passkeys again.'); return; }
  if (target.dataset.sendrec) {
    const id = target.dataset.sendrec;
    void auth.sendRecovery(id).then((r) => {
      const u = $(`[data-sendrec="${esc(id)}"]`).closest('tr')?.querySelector('td:nth-child(2)')?.textContent ?? '';
      lastLink = { what: 'A recovery link', to: u, sent: r };
      void showPeople();
    }, (x) => toast(errText(x)));
    return;
  }
  if (target.dataset.rmuser) {
    const id = target.dataset.rmuser, name = target.closest('tr')?.querySelector('b')?.textContent ?? 'them';
    ask(`Remove ${name}?`, `<p>${esc(name)} is signed out everywhere and can't sign in. Their name stays on the changes they made. You can restore them later.</p>`, 'Remove',
      () => peopleAction(auth.removeUser(id), `${name} removed`));
    return;
  }
  if (target.dataset.endsess) { void auth.endSession(target.dataset.endsess).then(() => showAccount(), (x) => toast(errText(x))); return; }
  if (!ev) return;
  const R = ev.R;
  const b = target.closest<HTMLButtonElement>('button');
  if (b && !b.closest('form')) {
    const d = b.dataset;
    if (b.closest('#menu')) hideMenu();
    if (d.set) { ev.view = d.set; sessionStorage.setItem('console.view.' + ev.id, d.set); sel = null; cellSel = null; render(); return; }
    if (d.unlock) { const r = rowOf(d.unlock); if (r) void send({ type: 'row.unlock', setId: ev.view!, rowId: r.id }).then((ok) => ok && toast(`Bib ${r.bib} unlocked. Its times stay where they are.`)); return; }
    if (d.lock) { const r = rowOf(d.lock); if (r) void send({ type: 'rows.lock', setId: ev.view!, rowIds: [r.id], copied: false, pins: pinsFor([r]) }).then((ok) => ok && toast(`Bib ${r.bib} locked`)); return; }
    if (d.rerun) { addRerun(d.rerun); return; }
    if (d.sttimes) { const [rid, m] = d.sttimes.split('|'); startTimesDlg(rid!, m === 'delay' ? 'delay' : 'set'); return; }
    if (d.bibs) { bibsDlg(d.bibs); return; }
    if (d.rowmv) { const [rid, dd] = d.rowmv.split('|'); moveRow(rid!, Number(dd)); return; }
    if (d.rowdel) { const r = rowOf(d.rowdel); if (!r) return; if (r.locked) { toast(LOCKED_MSG); return; } if (R?.columns.some((c) => R.cell(r.id, c.id))) { toast(`Bib ${r.bib} has times on the sheet. Move or clear them first (× on each), then remove the row.`); return; } void send({ type: 'rows.remove', setId: ev.view!, rowIds: [r.id] }).then((ok) => ok && toast(`Row for bib ${r.bib} removed. Undo brings it back.`)); return; }
    if (d.recover) { const [rw, pd] = d.recover.split('|'); openRecover(rw!, pd!); return; }
    if (d.rec) { const [k, ch, rw, pd] = d.rec.split('|'); recover(k!, ch!, rw!, pd!); return; }
    if (d.keyat) { const [rw, pd] = d.keyat.split('|'); sel = null; cellSel = { row: rw!, pt: pd! }; keyText = keyErr = ''; render(); document.getElementById('keyin')?.focus(); return; }
    if (d.void) { voidKey(d.void); return; }
    if (d.falsetime) { falseTime(d.falsetime); return; }
    if (d.unclear) { const [rw, pt] = d.unclear.split('|'); void send({ type: 'cell.clear', setId: ev.view!, row: rw!, pt: pt!, on: false }); return; }
    if (d.hide) { const id = d.hide; editColumns((cols) => { const c = cols.find((x) => x.id === id); if (c) c.hidden = true; }); return; }
    if (d.show) { const id = d.show; editColumns((cols) => { const c = cols.find((x) => x.id === id); if (c) c.hidden = false; }); return; }
    if (d.chans) { const c = colOf(d.chans); if (c) textDialog(`Channels for ${c.name}`, c.channels.map((x) => x.channel).join(', '), 'Highest priority first: main (a beam, a phone\'s line…), then backup, then manual (a push button, a tap…). A split usually has just one channel. Channels listed here are taken out of any other column.', (txt) => setChans(c.id, txt)); return; }
    if (d.mv) {
      const id = d.mv, dir = Number(d.d);
      editColumns((cols) => {
        const vis = cols.filter((c) => !c.hidden), vi = vis.findIndex((c) => c.id === id), tgt = vis[vi + dir];
        if (!tgt) return;
        const i = cols.findIndex((c) => c.id === id), [c] = cols.splice(i, 1);
        cols.splice(cols.indexOf(tgt) + (dir > 0 ? 1 : 0), 0, c!);
      });
      return;
    }
    if (d.copy && R) {
      const r = rowOf(d.copy), s = r && R.start && R.cell(r.id, R.start.id), f = r && R.finish && R.cell(r.id, R.finish.id);
      if (!r || !s || !f) return;
      void copy(elapsedText(s, f), `bib ${r.bib}'s time; row locked`);
      if (!r.locked || !r.copied) void send({ type: 'rows.lock', setId: ev.view!, rowIds: [r.id], copied: true, pins: pinsFor([r]) });
      if (ev.state.autoHide) toast(`Bib ${r.bib} copied and locked. It hides once ${ev.state.keep} newer rows have been copied.`);
      return;
    }
    switch (b.id) {
      case 'vSheet': mode = 'sheet'; render(); return;
      case 'vAct': mode = 'act'; sel = null; cellSel = null; render(); return;
      case 'undo': {
        const last = lastUndoable(ev.log, mine);
        if (last) { sel = null; cellSel = null; void send({ type: 'undo', target: last.seq }); }
        return;
      }
      case 'desel': sel = null; cellSel = null; keyText = keyErr = ''; render(); return;
      case 'keysave': void keyIn(); return;
      case 'sttimes': startTimesDlg(null, 'set'); return;
      case 'bibs': bibsDlg(null); return;
      case 'addbib':
        void send({ type: 'rows.add', setId: ev.view!, at: null, rows: [{ id: uuid(), bib: String(nextBib(rows())), sched: '', label: '' }] });
        return;
      case 'preset': shedPreset(); return;
      case 'ungroup': ungroup(); return;
      case 'timys': void chooseTimys(); return;
      case 'swap': void swapDlg(); return;
      case 'evDetails': detailsDlg(); return;
      case 'wakeLedger': lastWake = 0; wakeLedger(); toast('Starting the ledger. This takes about a minute.'); return;
      case 'readyT': sessionStorage.setItem('console.ready.' + ev.id, readyShown(ev) ? '0' : '1'); if (readyShown(ev)) void refreshUploaders(ev); render(); return;
      case 'readyHide': sessionStorage.setItem('console.ready.' + ev.id, '0'); render(); return;
      case 'finishEv':
        finishDlg();
        return;
      case 'archiveEv': archiveDlg(); return;
      case 'reopen': void send({ type: 'status', finished: false }).then((ok) => ok && toast('Reopened for corrections. Rows stay locked: unlock the ones you need to change.')); return;
      case 'paste': {
        const st = viewSet();
        if (!st) return;
        const kept = st.rows.filter(hasData).length;
        setDialog(`Add to ${st.name}`, st.name, (name, list, how) => {
          const keep = how === 'replace' ? st.rows.filter(hasData) : st.rows;
          const add = newRowsOnly(keep, list), skipped = list.length - add.length;
          const acts: ActionInput[] = [];
          if (name !== st.name) acts.push({ type: 'set.rename', setId: st.id, name });
          const drop = how === 'replace' ? st.rows.filter((r) => !hasData(r)).map((r) => r.id) : [];
          if (drop.length) acts.push({ type: 'rows.remove', setId: st.id, rowIds: drop });
          if (add.length) acts.push({ type: 'rows.add', setId: st.id, at: null, rows: add.map((x) => ({ id: uuid(), ...x })) });
          if (!acts.length) { toast('Nothing new to add.'); return; }
          void send(acts.length === 1 ? acts[0]! : { type: 'many', actions: acts as never })
            .then((ok) => ok && toast(`${add.length} rows ${how === 'replace' ? 'now follow the rows with times' : 'added to the end'}${skipped ? `; ${skipped} already in the list were skipped` : ''}. Rows with times were not changed.`));
        }, { mode: true, kept, taken: { all: st.rows, kept: st.rows.filter(hasData) } });
        return;
      }
      case 'newset':
        setDialog('New set', '', (name, list) => {
          const id = uuid();
          void send({ type: 'set.add', setId: id, name, rows: list.map((x) => ({ id: uuid(), ...x })) }).then((ok) => {
            if (!ok || !ev) return;
            ev.view = id;
            sessionStorage.setItem('console.view.' + ev.id, id);
            render();
            toast(list.length && list.every((x) => !x.sched)
              ? `${name} added with ${plural(list.length, 'competitor')}. Press Start times… to give them start times, and Make live when it starts.`
              : `${name} added with ${plural(list.length, 'competitor')}. Press Make live when it starts.`);
          });
        }, { copy: true });
        return;
      case 'stoplive': stopLive(); return;
      case 'golive': {
        const st = viewSet();
        if (st) void send({ type: 'live', setId: st.id }).then((ok) => ok && toast(`${st.name} is live: new times land here`));
        return;
      }
      case 'renameset': { const st = viewSet(); if (st) setDialog(`Rename ${st.name}`, st.name, (name) => void send({ type: 'set.rename', setId: st.id, name }), { nameOnly: true }); return; }
      case 'delset': deleteSet(); return;
      case 'copyall': copyAll(); return;
      case 'autohide': showHidden = false; void send({ type: 'settings', autoHide: !ev.state.autoHide }); return;
      case 'showhid': showHidden = !showHidden; render(); return;
      case 'cdbeeps': setBeeps(!beepsOn()); if (beepsOn()) testBeep(); render(); toast(beepsOn() ? 'Countdown beeps on, in this browser.' : 'Countdown beeps off, in this browser. The dot still shows which boat is due.'); return;
      case 'beep': beep = !beep; if (beep) beepNow('C0'); render(); return;
      case 'actclear': actFrom = BigInt(lastSeq(ev) ?? 0); render(); toast('View cleared. Nothing was deleted; the ledger keeps every impulse.'); return;
    }
    return;
  }
  if (!R || mode !== 'sheet') return;
  const tm = target.closest<HTMLElement>('[data-g]');
  if (tm && tm.closest('tr.locked')) { toast(LOCKED_MSG); return; }
  if (tm) {
    const k = tm.dataset.g!, cell = tm.closest<HTMLElement>('td.c');
    // With a time selected, clicking another time in the same column swaps them.
    const selG = sel !== null ? R.byKey.get(sel) : undefined;
    if (selG && sel !== k && cell && selG.column.id === cell.dataset.pt && !ev.state.finished) { moveTo(sel!, cell.dataset.row!, cell.dataset.pt!); return; }
    sel = sel === k ? null : k; cellSel = null; render(); return;
  }
  const ic = target.closest('td.runc,td.sch,td.nmc');
  if (ic && !target.closest('input')) { ic.querySelector('input')?.focus(); return; }
  const td = target.closest<HTMLElement>('td.c');
  if (td && !target.closest('input,select')) {
    if (ev.state.finished) { toast(FINISHED_MSG); return; }
    const rowId = td.dataset.row!, colId = td.dataset.pt!, g = R.cell(rowId, colId);
    if (isLocked(rowId)) { toast(LOCKED_MSG); return; }
    if (sel !== null) { moveTo(sel, rowId, colId); return; }
    if (g) { sel = g.key; cellSel = null; render(); return; }
    // The cell the next time will land in: pause the column, or resume it.
    const ri = rows().findIndex((x) => x.id === rowId);
    if (isLive() && R.next.get(colId) === ri) {
      const c = colOf(colId)!, on = !R.held.has(colId);
      cellSel = { row: rowId, pt: colId };
      keyText = keyErr = '';
      void send({ type: 'hold', setId: ev.view!, pt: colId, on }).then((ok) => ok && toast(on
        ? `${c.name} paused: its new times are kept but won't land on a boat (Recover time finds them). Click the cell again to resume.`
        : `${c.name} receiving again: its next time lands on bib ${rows()[ri]!.bib}.`));
      return;
    }
    cellSel = { row: rowId, pt: colId };
    keyText = keyErr = '';
    // Show the key-in box straight away (focus is kept across later redraws), then move the marker.
    render();
    document.getElementById('keyin')?.focus();
    if (isLive()) void send({ type: 'pointer', setId: ev.view!, pt: colId, row: rowId });
  }
});

document.addEventListener('input', (e) => {
  const t = e.target as HTMLInputElement;
  if (t.id === 'keyin') keyText = t.value;
  if (t.id === 'evSearch') {
    listFilter = t.value;
    renderList();
    const s = $<HTMLInputElement>('#evSearch');
    s.focus();
    s.setSelectionRange(s.value.length, s.value.length);
  }
});

document.addEventListener('change', (e) => {
  const t = e.target as HTMLInputElement | HTMLSelectElement;
  if (t.dataset.pkname) {
    const name = t.value.trim();
    if (name) void auth.renamePasskey(t.dataset.pkname, name).then(() => toast('Passkey renamed'), (x) => toast(errText(x)));
    return;
  }
  if (t.id === 'pplWho') { syncPplEmail(); return; }
  if (t.dataset.evrole && ev) {
    const uid = t.dataset.evrole, role = t.value as EventRole;
    void api.setRole(ev.id, uid, role).then(async (p) => {
      toast(`${p.displayName} is now ${role === 'lead' ? 'a lead' : 'an official'}`);
      if (uid === me?.id && ev) { ev.detail = await api.get(ev.id); render(); }
      void showPeopleDlg();
    }, (x) => { toast(errText(x)); void showPeopleDlg(); });
    return;
  }
  if (t.dataset.urole) {
    const id = t.dataset.urole, role = t.value as 'admin' | 'user';
    void auth.updateUser(id, { role }).then(async (u) => {
      toast(`${u.displayName} is now a ${roleText(u.role)}`);
      if (id === me?.id) { me = (await auth.me()).user; if (me?.role !== 'admin') { location.hash = '#/'; return; } }
      void showPeople();
    }, (x) => { toast(errText(x)); void showPeople(); });
    return;
  }
  if (!ev) return;
  const d = t.dataset, v = t.value.trim(), setId = ev.view!;
  if (t.id === 'keepN') { const n = Math.max(0, Math.min(20, parseInt(v, 10) || 0)); void send({ type: 'settings', keep: n }); return; }
  if (d.nm) { const id = d.nm; editColumns((cols) => { const c = cols.find((x) => x.id === id); if (c) c.name = v.slice(0, 40); }); return; }
  if (d.role) { const id = d.role; editColumns((cols) => { const c = cols.find((x) => x.id === id); if (c) c.role = v as Column['role']; }); return; }
  if (d.bib) {
    if (!v) { toast('Every row needs a bib. To number them all, press Bibs…'); t.value = rowOf(d.bib)?.bib ?? ''; return; }
    void send({ type: 'row.update', setId, rowId: d.bib, patch: { bib: v } });
    return;
  }
  if (d.runl) { void send({ type: 'row.update', setId, rowId: d.runl, patch: { label: v } }); return; }
  if (d.pname !== undefined) { void send({ type: 'row.update', setId, rowId: d.pname, patch: { name: v.slice(0, 60) } }); return; }
  if (d.sch) {
    if (v && !tryParseTimeOfDay(v.length <= 5 ? v + ':00' : v)) toast('Start times look like 10:02:00');
    void send({ type: 'row.update', setId, rowId: d.sch, patch: { sched: v.length && v.length <= 5 ? v + ':00' : v } });
    return;
  }
  if (d.status) { void send({ type: 'row.update', setId, rowId: d.status, patch: { status: v as Row['status'] } }); }
});

document.addEventListener('keydown', (e) => {
  if (!ev) return;
  const el = (e.target instanceof HTMLElement ? e.target : document.body);
  if (el.id === 'keyin') { if (e.key === 'Enter') void keyIn(); if (e.key === 'Escape') { cellSel = null; keyText = keyErr = ''; render(); } return; }
  if (el.matches('input,select,textarea')) { if (e.key === 'Enter' && el.matches('input')) (el as HTMLInputElement).blur(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); document.getElementById('undo')?.click(); return; }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (sel !== null && ['v', 'V', 'Delete', 'Backspace'].includes(e.key)) { e.preventDefault(); voidKey(sel); return; }
  if (e.key === 'Escape' && !$('#menu').hidden) { hideMenu(); return; }
  if (e.key === 'Escape' && (sel !== null || cellSel)) { sel = null; cellSel = null; keyText = keyErr = ''; render(); }
});

/**
 * Move a boat in the start order (a held-up competitor going later, say). Times already on the
 * sheet stay with their boats; only times still to come follow the new order. One undo.
 */
function moveRow(rowId: string, delta: number) {
  const e = ev!, set = viewSet();
  if (!set || !delta) return;
  if (isLocked(rowId)) { toast(LOCKED_MSG); return; }
  const i = set.rows.findIndex((r) => r.id === rowId);
  if (i < 0) return;
  const j = Math.max(0, Math.min(set.rows.length - 1, i + delta));
  if (j === i) return;
  const acts = moveRowActions(e.log, e.imps, set.id, rowId, j - i);
  const bib = set.rows[i]!.bib;
  const rest = set.rows.filter((r) => r.id !== rowId);
  const where = j === 0 ? 'now first' : `now after bib ${rest[j - 1]!.bib}`;
  void send(acts.length === 1 ? acts[0]! : { type: 'many', actions: acts as never })
    .then((ok) => ok && toast(`Bib ${bib} moved: ${where}.${acts.length > 1 ? ' Times already on the sheet stayed with their boats.' : ''}`));
}

// Drag and drop: times between cells, columns by their grip, rows (boats) by theirs.
let drag: { col?: string; g?: string; row?: string } | null = null;
/** Where a dragged row would go: before or after the row under the pointer. */
const rowDrop = (e: DragEvent): { tr: HTMLElement; after: boolean } | null => {
  const tr = (e.target as HTMLElement).closest?.<HTMLElement>('tr[data-rid]');
  if (!tr) return null;
  const r = tr.getBoundingClientRect();
  return { tr, after: e.clientY > r.top + r.height / 2 };
};
const clearRowDrop = () => document.querySelectorAll('.rdrop-before,.rdrop-after').forEach((x) => x.classList.remove('rdrop-before', 'rdrop-after'));
document.addEventListener('dragstart', (e) => {
  const t = e.target as HTMLElement;
  const rg = t.closest?.<HTMLElement>('[data-rowgrip]');
  if (rg) {
    drag = { row: rg.dataset.rowgrip! };
    if (e.dataTransfer) {
      e.dataTransfer.setData('text/plain', JSON.stringify(drag));
      e.dataTransfer.effectAllowed = 'move';
      const tr = rg.closest('tr');
      if (tr) e.dataTransfer.setDragImage(tr, 20, 20);
    }
    return;
  }
  const g = t.closest?.<HTMLElement>('[data-col]'), s = t.closest?.<HTMLElement>('[data-g]');
  drag = g ? { col: g.dataset.col! } : s ? { g: s.dataset.g! } : null;
  if (drag && e.dataTransfer) { e.dataTransfer.setData('text/plain', JSON.stringify(drag)); e.dataTransfer.effectAllowed = 'move'; }
});
const dropTarget = (e: DragEvent) => drag && (drag.col ? (e.target as HTMLElement).closest<HTMLElement>('th.ch') : (e.target as HTMLElement).closest<HTMLElement>('td.c'));
document.addEventListener('dragover', (e) => {
  if (drag?.row) {
    const d = rowDrop(e);
    clearRowDrop();
    if (!d) return;
    e.preventDefault();
    d.tr.classList.add(d.after ? 'rdrop-after' : 'rdrop-before');
    return;
  }
  const t = dropTarget(e);
  if (!t) return;
  e.preventDefault();
  document.querySelectorAll('.over').forEach((x) => x !== t && x.classList.remove('over'));
  if (!t.matches('td')) t.classList.add('over');
});
document.addEventListener('dragend', () => { drag = null; clearRowDrop(); document.querySelectorAll('.over').forEach((x) => x.classList.remove('over')); });
document.addEventListener('drop', (e) => {
  if (drag?.row) {
    const d = rowDrop(e), from = drag.row;
    drag = null;
    clearRowDrop();
    if (!d) return;
    e.preventDefault();
    if (ev?.state.finished) { toast(FINISHED_MSG); return; }
    const rows = viewSet()?.rows ?? [];
    const i = rows.findIndex((r) => r.id === from), t = rows.findIndex((r) => r.id === d.tr.dataset.rid);
    if (i < 0 || t < 0) return;
    // Its new place in the list once it has been taken out of its old one.
    const j = d.after ? (t >= i ? t : t + 1) : (t > i ? t - 1 : t);
    moveRow(from, j - i);
    return;
  }
  const t = dropTarget(e);
  if (!t || !drag) return;
  e.preventDefault();
  const dg = drag;
  drag = null;
  document.querySelectorAll('.over').forEach((x) => x.classList.remove('over'));
  if (ev?.state.finished) { toast(FINISHED_MSG); return; }
  if (dg.col) { if (t.dataset.pt !== dg.col) moveCol(dg.col, t.dataset.pt!); return; }
  if (isLocked(t.dataset.row!)) { toast(LOCKED_MSG); return; }
  moveTo(dg.g!, t.dataset.row!, t.dataset.pt!);
});

void route();
