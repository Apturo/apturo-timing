/**
 * Apturo Slalom's web page: the races list and the timing shed's run sheet. Everything about times
 * works as on the ledger console's race sheet (markers, pause, ×, False time, drag to move or swap,
 * Recover time, key in, drag boats to reorder); slalom adds gates in section lanes, penalties,
 * Pen, Total and rank in class. The page keeps no state of its own: it fetches the event and
 * fetches it again whenever the app says something changed.
 */
import { assistantsPage } from './assistants.js';
import './style.css';
import { checkClocks, clockSecs, clockWords, looksMistyped, typedChannel, type FiredResponse, type ReadableSite, type ReadableUploader, type UploaderChannels } from '@apturo-timing/ledger-client';
import { comesLater, fitSections, MAX_SECTIONS, moveGate, sectionOf, sectionRanges, splitCourse } from '@apturo-timing/slalom-rules';
import {
  type EventDetail, type EventPeople, type EventSummary, type GateResult, type Me, type Marker, type PenaltyMark, type PenaltyValue, type RecoverList, type Run,
  type RunResult, type RunSet, type RunTime, SlalomClient, SlalomError, type TimingPoint,
} from '@apturo-timing/slalom-client';
import { eventPageSettings } from './eventpage.js';
import { entriesPage } from './entrieslist.js';
import { paddlersPage } from './paddlers.js';
import { startListPage } from './startlist.js';
import { fixPrivacyLinks, privacyPage } from './privacy.js';
import { eventPage, eventsList, previewPage } from './public.js';
import { enterRacePage } from './enterrace.js';
import { newRacePage } from './newrace.js';
import { racesPage } from './races.js';
import { leavePublicResults, leaveResults, resultsPage } from './results.js';
import { returnToPlace, signInHere } from './place.js';
import { leavePromote, promotePage } from './promote.js';
import { leaveLive, livePage } from './live.js';
import { closeMenu, countHtml, navHtml, publicFrame } from './nav.js';
import { initUploaders } from './uploaders.js';
import { judgePage, leaveJudge } from './judge.js';
import { judgingPanel } from './judging.js';
import { judgingTab, leaveJudgingTab } from './judgingtab.js';
import { allLocked, begun, LOCK, lockDialog, lockedBy, unlock } from './locks.js';
import { deleteRace, overviewHtml, setRaceType, typeText } from './overview.js';
import { askDelete, day, shell, type RaceTab } from './shell.js';

// ---------- small helpers ----------

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const app = $('app');

const lightQuery = matchMedia('(prefers-color-scheme: light)');
const followScheme = () => document.documentElement.classList.toggle('light', lightQuery.matches);
followScheme();
lightQuery.addEventListener('change', followScheme);

const NAME_KEY = 'apturo-slalom.name';
/** Local mode: the name typed on this device. */
let me = localStorage.getItem(NAME_KEY) ?? '';
let mode: 'local' | 'network' = 'local';
/** Network mode: who is signed in with Apturo. */
let person: Me['person'] = null;
/** "You", for your own marks: your account (network mode) or your name (local mode), as the app records it. */
const meId = () => (mode === 'network' ? person?.id ?? '' : me);
const api = () => new SlalomClient({ baseUrl: '', actor: mode === 'local' ? me : undefined, fetch: wakingFetch });
/**
 * For refreshes nobody asked for (a change arrived, so the sheet fetches again). They say so, so
 * a run sheet left open doesn't keep a hosted app awake: Apturo's sleeps when nobody uses it.
 */
const bgApi = () => new SlalomClient({ baseUrl: '', actor: mode === 'local' ? me : undefined, fetch: backgroundFetch });

// ---------- a hosted app that went to sleep ----------

/**
 * Apturo's hosted app stops when nobody has used it for a while; this page is served without
 * it. Then its address answers 502–504 with no JSON (the load balancer, not the app).
 */
const asleepAnswer = (r: Response) => [502, 503, 504].includes(r.status) && !(r.headers.get('content-type') ?? '').includes('json');
async function asleep(): Promise<boolean> {
  try {
    return asleepAnswer(await fetch('/v1/info', { headers: { 'x-apturo-background': '1' }, cache: 'no-store' }));
  } catch { return true; }
}
let lastWake = 0;
/** Ask it to start; at most once a minute. Self-hosted apps answer that they're awake. */
function wakeApp(): void {
  if (Date.now() - lastWake < 60_000) return;
  lastWake = Date.now();
  void fetch('/v1/wake', { method: 'POST' }).catch(() => undefined);
}
const startingHtml = (slow: boolean) => `<div class="starting panel"><h1 class="font-display text-2xl font-semibold"><span class="spin"></span> Starting Apturo Slalom</h1>
  <p class="q">Nobody had used it for a while, so it went to sleep. It takes about a minute to start, then carries on with what you were doing.</p>
  <p class="q">Timing doesn't stop: every time is kept and goes on its boat once it's up.</p>
  ${slow ? '<p class="q err">This is taking longer than usual. Keep this page open; it carries on trying.</p>' : ''}</div>`;
let waiting: Promise<void> | null = null;
/** Wake the app, with "Starting" over the page until it answers. Everything that finds it asleep waits on the same wake. */
function untilAwake(): Promise<void> {
  waiting ??= (async () => {
    const cover = document.createElement('div');
    cover.className = 'waking';
    cover.setAttribute('role', 'status');
    document.body.append(cover);
    const began = Date.now();
    try {
      lastWake = 0;
      for (;;) {
        cover.innerHTML = startingHtml(Date.now() - began > 180_000);
        wakeApp();
        await new Promise((res) => setTimeout(res, 3000));
        if (!(await asleep())) return;
      }
    } finally {
      cover.remove();
      waiting = null;
    }
  })();
  return waiting;
}
/** What people do: if the app has gone to sleep, wake it and send the request again once it's up. */
const wakingFetch: typeof fetch = async (input, init) => {
  const res = await fetch(input, init);
  if (!asleepAnswer(res)) return res;
  await untilAwake();
  return fetch(input, init);
};
const backgroundFetch: typeof fetch = (input, init) => {
  const headers = new Headers(init?.headers);
  headers.set('x-apturo-background', '1');
  return fetch(input, { ...init, headers });
};

interface Info { mode: 'local' | 'network'; ledger: { url: string; reachable: boolean; canRead: boolean; problem: string | null } }
let info: Info | null = null;
async function loadInfo() {
  try { info = await (await wakingFetch('/v1/info')).json() as Info; } catch { info = null; }
}

let noteTimer: ReturnType<typeof setTimeout> | undefined;
/** A calm note at the foot of the page: what happened, in words. */
function note(text: string, bad = false) {
  const n = $('note');
  n.className = `note${bad ? ' bad' : ''}`;
  n.innerHTML = `<span class="dot"></span><div>${esc(text)}</div>`;
  n.hidden = false;
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => { n.hidden = true; }, bad ? 9000 : 4000);
}

const DAY_MS = 86_400_000;
/** A time of day ("10:02:41.12" or "10:02") as milliseconds since midnight. */
function todMs(t: string): number | null {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/.exec(t);
  if (!m) return null;
  return ((Number(m[1]) * 60 + Number(m[2])) * 60 + Number(m[3] ?? 0)) * 1000 + Number(`0.${m[4] ?? '0'}`) * 1000;
}
const nowTodMs = () => { const d = new Date(); return ((d.getHours() * 60 + d.getMinutes()) * 60 + d.getSeconds()) * 1000 + d.getMilliseconds(); };
const clock = (ms: number) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

// ---------- routing ----------

window.addEventListener('hashchange', route);
// Once the whole module has loaded (start() fills in the shell with functions defined further down).
queueMicrotask(() => void start());

async function start() {
  Object.assign(shell, {
    api, bgApi, page, publicPage, racePage, note, errText, signedOut, dialog, menu: menuAt, route, mode: () => mode, person: () => person, me: () => me,
    sites: async () => { if (sites === null) await loadSites(false); return sites ?? []; },
  } satisfies typeof shell);
  await loadInfo();
  try {
    const m = await api().me();
    mode = m.mode;
    person = m.person;
  } catch { mode = info?.mode ?? 'local'; }
  if (person) returnToPlace();
  route();
}

/** The session ended (signed out elsewhere, or expired): back to signing in. */
function signedOut(e: unknown): boolean {
  if (mode !== 'network' || !(e instanceof SlalomError) || e.status !== 401) return false;
  person = null;
  route();
  return true;
}

function route() {
  closeAll();
  closeMenu();
  // A dialog belongs to the page it was opened on.
  const dlg = $<HTMLDialogElement>('dlg');
  if (dlg.open) dlg.close();
  const h = location.hash;
  const race = /^#\/events\/([0-9a-f-]{36})(?:\/(setup)(?:\/(overview|points|course|start-list|penalties|officials))?)?(?:\/sets\/([0-9a-f-]{36}))?$/.exec(h);
  const part = (race?.[3] ?? 'overview') as SetupPart;
  // The same race's run sheet and Setup: switch without fetching it again or dropping its live changes.
  if (race && ev && es && race[1] === evId && (mode === 'local' ? !!me : !!person)) {
    const wasSetup = showSetup;
    showSetup = race[2] === 'setup';
    if (showSetup && setupPart !== part) { setupPart = part; window.scrollTo(0, 0); }
    if (race[4] && ev.sets.some((s) => s.id === race[4])) { if (viewSet !== race[4]) course = null; viewSet = race[4]; }
    if (wasSetup !== showSetup) { sel = null; if (showSetup) crewFor = ''; else freshLink = null; }
    render();
    if (wasSetup !== showSetup) window.scrollTo(0, 0);
    return;
  }
  es?.close(); es = null;
  leaveResults();
  leavePromote();
  leaveLive();
  leavePublicResults();
  leaveJudge();
  leaveJudgingTab();
  // Nothing of a race is open unless the page below opens it (Undo and its keys follow ev).
  ev = null; evId = '';
  statusFor = null;
  document.title = 'Apturo Slalom';
  // The public side needs no sign-in (and no name typed): the events list and event pages.
  const enter = /^#\/e\/([A-Za-z0-9-]{1,80})\/enter(?:\/([1-3]))?$/.exec(h);
  if (enter) {
    if (mode === 'network' && person) void enterRacePage(enter[1]!.toLowerCase(), Number(enter[2] ?? 1));
    else location.replace(`#/e/${enter[1]}`);
    return;
  }
  const lv = /^#\/e\/([A-Za-z0-9-]{1,80})\/live$/.exec(h);
  if (lv) { void livePage(lv[1]!); return; }
  const jl = /^#\/judge(?:\/(jl_[A-Za-z0-9_-]{1,60})|-race\/([0-9a-f-]{36}))$/.exec(h);
  if (jl) { void judgePage(jl[1] ?? null, jl[2] ?? null); return; }
  const pub = /^#\/e\/([A-Za-z0-9-]{1,80})$/.exec(h);
  if (pub) { void eventPage(pub[1]!.toLowerCase()); return; }
  if (h === '#/privacy') { void privacyPage(publicPage); return; }
  if (h === '#/events' || (mode === 'network' && !person && (h === '' || h === '#/'))) { void eventsList(); return; }
  if (mode === 'network' && !person) { signInPage(); return; }
  if (h === '#/paddlers') { void paddlersPage(); return; }
  if (mode === 'local' && !me) { nameForm(); return; }
  void uploadersUi.count();
  if (uploadersUi.route(h)) return;
  if (h === '#/assistants') { void assistantsPage(); return; }
  const j = /^#\/join\/(sj_[A-Za-z0-9_-]+)$/.exec(location.hash);
  if (j && mode === 'network') { void joinEvent(j[1]!); return; }
  const pv = /^#\/preview\/([0-9a-f-]{36})$/.exec(h);
  if (pv) { void previewPage(pv[1]!); return; }
  const nr = /^#\/new-race(?:\/([0-9a-f-]{36})\/([1-9]))?$/.exec(h);
  if (nr) { void newRacePage(nr[1] ?? null, Number(nr[2] ?? 1)); return; }
  const ep = /^#\/events\/([0-9a-f-]{36})\/page$/.exec(h);
  if (ep) { void eventPageSettings(ep[1]!); return; }
  const en = /^#\/events\/([0-9a-f-]{36})\/entries$/.exec(h);
  if (en) { void entriesPage(en[1]!); return; }
  const rs = /^#\/events\/([0-9a-f-]{36})\/results$/.exec(h);
  if (rs) { void resultsPage(rs[1]!, bgApi, leadOf); return; }
  const jt = /^#\/events\/([0-9a-f-]{36})\/judging$/.exec(h);
  if (jt) { void judgingTab(jt[1]!, bgApi); return; }
  const th = /^#\/events\/([0-9a-f-]{36})\/results\/through\/([0-9a-f-]{36})$/.exec(h);
  if (th) { void promotePage(th[1]!, th[2]!, bgApi); return; }
  const sl = /^#\/events\/([0-9a-f-]{36})\/start-list$/.exec(h);
  if (sl) { void startListPage(sl[1]!); return; }
  if (race) { setupPart = part; void openEvent(race[1]!, race[4] ?? null, race[2] === 'setup'); }
  else if (/^#\/events\/[0-9a-f-]{36}/.test(h)) location.replace(`#/events/${h.slice(9, 45)}`);
  else void racesPage();
}

// ---------- the page frame: the app's nav at the side (as the ledger's), and a race's bar on top ----------

/** How many of your uploaders need looking at, in the nav. */
let problemCount = 0;
const uploadersUi = initUploaders({
  fetch: wakingFetch, background: backgroundFetch, me: () => me,
  onCount: (n) => { problemCount = n; const el = document.getElementById('upCount'); if (el) el.innerHTML = countHtml(n); },
  onSites: () => { sites = null; },
});

const nav = (compact: boolean) => navHtml({ mode, person, me, problems: problemCount }, compact);

/**
 * The frame every page sits in. Most pages: the nav beside them (above them on phones), and
 * a race's bar, if any, over the page. The run sheet ('wide'): the nav's bar above, so its
 * columns get the whole width.
 */
function frame(bar: string, body: string, wide = false): string {
  return wide
    ? `<div class="frame wide">${nav(true)}${bar ? `<header class="appbar"><div class="full">${bar}</div></header>` : ''}${body}</div>`
    : `<div class="frame">${nav(false)}<div class="framemain">${bar ? `<header class="appbar"><div class="wrap">${bar}</div></header>` : ''}${body}</div></div>`;
}

/** The race whose timing status the bar shows (null: not on a race's page). */
let statusFor: EventDetail | null = null;

/** Who can open the public page's settings: its leads (and operators); anyone in local mode. */
const leadOf = (d: EventDetail) => mode === 'local' || !!person?.operator || d.event.myRole === 'lead';

/** A race's own row: its name and date, its tabs, how its timing is, and Undo where it works. */
function raceBar(d: EventDetail, tab: RaceTab, undo: boolean): string {
  statusFor = d;
  if (person) person.organiser = true; // On this race, so public pages offer the way back.
  const id = d.event.id;
  const tabs: [RaceTab, string, string][] = [
    ['run', 'Run sheet', `#/events/${id}${tab === 'setup' && viewSet ? `/sets/${viewSet}` : ''}`],
    ['judging', 'Judging', `#/events/${id}/judging`],
    ['results', 'Results', `#/events/${id}/results`],
    ['entries', 'Entries', `#/events/${id}/entries`],
    ['setup', 'Setup', `#/events/${id}/setup`],
    ...(leadOf(d) ? [['page', 'Public page', `#/events/${id}/page`] as [RaceTab, string, string]] : []),
  ];
  return `<div class="racebar"><h1>${esc(d.event.name)}</h1>${d.event.date ? `<span class="text-sm text-muted">${esc(day(d.event.date))}</span>` : ''}
    <nav class="racetabs" aria-label="This race">${tabs.map(([k, label, href]) => `<a href="${href}" class="rtab"${k === tab ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</nav>
    <span class="flex-1"></span><span id="rstat">${statusHtml(d)}</span>${undo ? '<button id="undoB" title="Take back your own last change (Ctrl+Z)">Undo</button>' : ''}</div>`;
}

/** The uploaders a race's timing points use, as the ledger last said (null until they're known). */
function raceUploaders(d: EventDetail): ReadableUploader[] | null {
  const ids = [...new Set(d.points.flatMap((p) => p.channels.map((c) => c.uploaderId)))];
  if (!ids.length) return [];
  if (!uploaders?.length) return null;
  return ids.map((id) => uploaders!.find((u) => u.id === id)).filter((u): u is ReadableUploader => !!u);
}

/** Something wrong with a race's timing. `key` says what (not by how much), for noticing a change. */
interface TimingProblem { key: string; bad?: boolean; short: string; html: string; /** Not set up yet, rather than something gone wrong. */ setup?: true }

/** The start and finish, whichever the race doesn't have: without them no time can show. */
const noPoint = (d: EventDetail) => (['start', 'finish'] as const).filter((r) => !d.points.some((p) => p.role === r));

/** Timing that isn't set up: no start or finish, or one that no uploader sends times to. */
function setupGaps(d: EventDetail): TimingProblem[] {
  const none = noPoint(d), bad = !!d.event.liveSetId;
  if (none.length) {
    return [{ key: `none:${none}`, bad, setup: true, short: none.length === 2 ? 'Timing not set up' : `No ${none[0]} set up`,
      html: `<b>${none.length === 2 ? 'Timing isn\'t set up for this race.' : `This race has no ${none[0]} set up.`}</b> ${none.length === 2 ? 'It needs a start and a finish' : `It needs a ${none[0]}`} before any run can be timed.` }];
  }
  const typo = d.points.flatMap((p) => p.channels.filter((c) => looksMistyped(c.channel)).map((c) => ({ p, c })))[0];
  if (typo) {
    const right = typedChannel(typo.c.channel);
    return [{ key: `typo:${typo.p.id}`, bad, setup: true, short: `Check ${typo.p.name}'s channel`,
      html: `<b>${esc(typo.p.name)}'s channel has a letter O in it.</b> It's probably meant to be ${esc(right)}, with a zero. Edit ${esc(typo.p.name)}, take it off and choose ${esc(right)}.` }];
  }
  const bare = d.points.filter((p) => p.role !== 'split' && !p.channels.length).map((p) => p.name);
  if (!bare.length) return [];
  return [{ key: `bare:${bare}`, bad, setup: true, short: `${bare.join(' and ')} not connected`,
    html: `<b>${esc(bare.join(' and '))} ${bare.length === 1 ? 'has' : 'have'} no uploader.</b> Times there have to be keyed in until ${bare.length === 1 ? 'it has' : 'they have'} one.` }];
}

/** Whether the race is being timed: a run is live, or it's race day where it's held. Until then its uploaders can be off. */
function racing(d: EventDetail): boolean {
  if (d.event.liveSetId) return true;
  if (!d.event.date) return false;
  const today = new Date().toLocaleDateString('en-CA', d.event.timeZone ? { timeZone: d.event.timeZone } : {});
  return today >= d.event.date && today <= (d.page?.endDate ?? d.event.date);
}

/** What's wrong with the race's timing, worst first: not set up, the ledger out of reach, uploaders it uses offline or without their device, clocks that disagree. */
function timingProblems(d: EventDetail): TimingProblem[] {
  if (d.event.lockedAt) return []; // It's over.
  const led = info?.ledger, gaps = setupGaps(d);
  if (!led) return gaps;
  if (!led.canRead) return [...gaps, { key: 'ledger', bad: true, short: 'Ledger not connected', html: '<b>The ledger isn\'t connected.</b> New times won\'t show here until it is.' }];
  const ups = raceUploaders(d) ?? [];
  const out: TimingProblem[] = gaps;
  const names = (l: ReadableUploader[]) => l.map((u) => u.name).join(', ');
  const lost = lostTimes(d);
  if (lost) out.push(lost);
  const off = racing(d) ? ups.filter((u) => !u.online) : [];
  if (off.length) {
    const one = off.length === 1;
    out.push({ key: `off:${names(off)}`, short: one ? `${off[0]!.name} offline` : `${off.length} uploaders offline`,
      html: `<b>${esc(names(off))} ${one ? 'is' : 'are'} offline.</b> New times from ${one ? 'it' : 'them'} won't show here until ${one ? 'it\'s' : 'they\'re'} back.` });
  }
  for (const u of ups.filter((x) => racing(d) && x.online && x.deviceConnected === false)) {
    out.push({ key: `device:${u.id}`, short: `${u.name} can't reach its device`, html: `<b>${esc(u.name)} can't reach its device.</b> Check the device is on and connected.` });
  }
  const c = checkClocks(ups);
  if (c.apart && !c.agree) {
    out.push({ key: `clocks:${c.apart.ahead.id}:${c.apart.behind.id}`, short: `Clocks ${clockSecs(c.apart.ms)} apart`,
      html: `<b>${esc(c.apart.ahead.name)}'s clock is ${clockSecs(c.apart.ms)} ahead of ${esc(c.apart.behind.name)}'s.</b> Run times between them are out by that much. Sync the clocks.` });
  }
  return out;
}

/** While a run is live: when each of the race's uploaders last fired on a channel of its timing points, and on any other. */
const LOST_MS = 120_000;
const landed = new Map<string, number>(), missed = new Map<string, { channels: Set<string>; at: number }>();
let lostFor = '', lostSeq: string | null = null, lostTimer: number | undefined;

/** Times arriving from one of the race's uploaders, but only on channels no timing point uses: they go on no boat. */
function lostTimes(d: EventDetail): TimingProblem | null {
  if (!d.event.liveSetId || lostFor !== d.event.id) return null;
  const now = Date.now();
  // An uploader whose other channels do land is just wired with more than this race uses.
  const [id, m] = [...missed].find(([k, x]) => now - x.at < LOST_MS && now - (landed.get(k) ?? 0) > LOST_MS) ?? [];
  if (!id || !m) return null;
  const ch = [...m.channels].sort(natural), name = upName(id);
  return { key: `lost:${id}:${ch}`, bad: true, setup: true, short: `${name}'s times go nowhere`,
    html: `<b>${esc(name)} is sending times on ${esc(ch.join(' and '))}, but no timing point uses ${ch.length === 1 ? 'that channel' : 'those channels'}.</b> They're kept in the ledger but go on no boat.` };
}

/** Watch what fires while the run sheet is open with a run live, to say when it lands nowhere. */
function followLost() {
  if (lostFor !== evId) { lostFor = evId; lostSeq = null; landed.clear(); missed.clear(); }
  if (lostTimer !== undefined) return;
  const tick = async () => {
    lostTimer = undefined;
    if (!ev || showSetup || !ev.event.liveSetId || lostFor !== evId) { lostSeq = null; return; }
    const was = lostTimes(ev)?.key, id = evId;
    try {
      const r = await (await backgroundFetch(`/v1/info/fired${lostSeq ? `?after=${lostSeq}` : ''}`)).json() as FiredResponse;
      if (!ev || evId !== id) return;
      lostSeq = r.lastSeq;
      const chans = new Set(ev.points.flatMap((p) => p.channels.map(ck))), ups = new Set(ev.points.flatMap((p) => p.channels.map((c) => c.uploaderId)));
      for (const f of r.fired) {
        if (chans.has(ck(f))) { landed.set(f.uploaderId, Date.now()); missed.delete(f.uploaderId); } else if (ups.has(f.uploaderId)) {
          const m = missed.get(f.uploaderId) ?? { channels: new Set<string>(), at: 0 };
          m.channels.add(f.channel); m.at = Date.now();
          missed.set(f.uploaderId, m);
        }
      }
    } catch { /* try again next time */ }
    if (ev && !showSetup && lostTimes(ev)?.key !== was) render();
    if (lostTimer === undefined) lostTimer = window.setTimeout(() => void tick(), document.hidden ? 10_000 : 2500);
  };
  lostTimer = window.setTimeout(() => void tick(), 100);
}

/** The race bar's timing status: what's wrong, or that it's all working. */
function timingState(d: EventDetail): { tone: 'ok' | 'idle' | 'warn' | 'bad'; text: string; title: string } | null {
  if (d.event.lockedAt) return { tone: 'idle', text: 'Race locked', title: `Locked ${lockedBy(d.event.lockedAt, d.event.lockedBy, d.event.timeZone)}` };
  const led = info?.ledger;
  if (!led) return null;
  const p = timingProblems(d);
  if (p.length) return { tone: p[0]!.bad ? 'bad' : 'warn', text: p[0]!.short + (p.length > 1 ? ` (and ${p.length - 1} more)` : ''), title: p[0]!.bad && !p[0]!.setup ? led.problem ?? led.url : p.map((x) => x.short).join('; ') };
  const ups = raceUploaders(d);
  const on = ups?.filter((u) => u.online).length ?? 0;
  if (ups && on < ups.length) return { tone: 'idle', text: ups.length === 1 ? `${ups[0]!.name} is off` : `${on} of ${ups.length} uploaders on`, title: 'They need to be on by race day' };
  if (ups?.length) return { tone: 'ok', text: ups.length === 1 ? `${ups[0]!.name} online` : 'Uploaders online', title: `Ledger connected: ${led.url}` };
  return { tone: 'ok', text: 'Ledger connected', title: led.url };
}

/** In Setup: whether the race's uploaders' clocks agree. Nothing to say with one uploader, unless its clock is well out. */
function clocksHtml(d: EventDetail): string {
  const ups = raceUploaders(d) ?? [];
  if (!ups.length) return '';
  if (ups.length === 1) {
    const u = ups[0]!;
    if (!u.online || u.clockOffsetMs === null || Math.abs(u.clockOffsetMs) <= 1000) return '';
    return `<p class="q">${esc(u.name)}'s clock is ${clockWords(u.clockOffsetMs)}. Run times are still right, because it times everything; sync it if the time of day matters.</p>`;
  }
  const c = checkClocks(ups);
  const bits: string[] = [];
  if (c.apart) {
    const n = c.compared.map((u) => esc(u.name));
    bits.push(c.agree
      ? `<b>Clocks agree.</b> ${n.slice(0, -1).join(', ')} and ${n.at(-1)} are within ${clockSecs(Math.max(c.apart.ms, 10))} of each other.`
      : `<b>Clocks ${clockSecs(c.apart.ms)} apart.</b> ${esc(c.apart.ahead.name)} is ahead of ${esc(c.apart.behind.name)}, so run times between them are out by that much. Sync them before racing.`);
  }
  for (const u of c.silent) bits.push(`No clock check for ${esc(u.name)}: it isn't saying what its device's clock reads.`);
  for (const u of c.offline) bits.push(`${esc(u.name)}'s clock ${u.checkedInAt ? `hasn't been checked since ${clockOf(u.checkedInAt)}${Date.now() - Date.parse(u.checkedInAt) > 86_400_000 ? ` on ${day(u.checkedInAt.slice(0, 10))}` : ''}` : 'has never been checked'}: it's offline.`);
  const ok = c.agree && !c.silent.length && !c.offline.length;
  return `<div class="tbar clocks${ok ? ' ok' : c.agree === false ? ' warn' : ''}"${c.agree === false ? ' role="alert"' : ''}><span>${bits.join('<br>')}</span></div>`;
}

function statusHtml(d: EventDetail): string {
  const s = timingState(d);
  if (!s) return '';
  return `<span class="rstat ${s.tone}" title="${esc(s.title)}"><span class="dot"></span>${esc(s.text)}</span>`;
}

/** The bar's timing status again (the uploaders' list arrived or changed), without redrawing the page. */
function refreshStatus() {
  const el = document.getElementById('rstat');
  if (el && statusFor) el.innerHTML = statusHtml(statusFor);
}

let statusAt = 0;
/**
 * While a race's page is open, ask the ledger again now and then how its uploaders are: every minute,
 * or every 15 s on the Timing points page, where someone may be syncing a clock and watching it.
 */
setInterval(() => {
  if (!statusFor || document.hidden) return;
  const setup = !!document.getElementById('timing');
  if (!setup && Date.now() - statusAt < 60_000) return;
  statusAt = Date.now();
  void (async () => {
    try {
      const r = await backgroundFetch('/v1/info/uploaders');
      const list = r.ok ? await r.json() as ReadableUploader[] : null;
      if (!Array.isArray(list)) return;
      const race = statusFor;
      if (!race) return;
      const what = () => JSON.stringify([timingProblems(race).map((p) => p.key), (uploaders ?? []).map((u) => [u.id, u.online])]);
      const before = what();
      uploaders = list;
      refreshStatus();
      if (document.getElementById('timing')) renderTiming();
      else if (ev && what() !== before) render();
    } catch { /* next time */ }
  })();
}, 15_000);

/** A page in the app's frame: everything on one left edge, at most 1280 wide. */
const publicPage = (body: string) => {
  queueMicrotask(() => fixPrivacyLinks());
  return publicFrame({ mode, person }, body);
};

const page = (body: string, wide = false) => {
  // Not signed in: none of the organisers' menu.
  if (mode === 'network' && !person) return publicPage(body);
  queueMicrotask(() => fixPrivacyLinks());
  return frame('', `<main class="wrap py-8">${wide ? body : `<div class="max-w-3xl">${body}</div>`}</main>`);
};

/** One of a race's pages (its Entries, its event page's settings…), with the race's bar. */
const racePage = (d: EventDetail, tab: RaceTab, body: string) => {
  queueMicrotask(() => fixPrivacyLinks());
  if (uploaders === null && d.points.length) void loadUploaders();
  return frame(raceBar(d, tab, false), `<main class="wrap py-6">${body}</main>`);
};

function nameForm() {
  app.innerHTML = page(`<form id="nameF" class="panel flex flex-col gap-3">
    <h1 class="font-display text-2xl font-semibold">Type your name first</h1>
    <p class="q">It's recorded against every change you make, so the people you're racing with can see who changed what.</p>
    <input id="nameI" autocomplete="name" maxlength="60" placeholder="Your name" value="${esc(me)}">
    <div><button class="on">Go</button></div></form>`);
  $('nameI').focus();
  $('nameF').onsubmit = (e) => {
    e.preventDefault();
    const v = ($('nameI') as HTMLInputElement).value.trim();
    if (!v) return;
    me = v;
    localStorage.setItem(NAME_KEY, me);
    route();
  };
}

function signInPage() {
  const joining = /^#\/join\//.test(location.hash), paddlers = location.hash === '#/paddlers';
  app.innerHTML = page(`<div class="panel flex flex-col gap-3">
    <h1 class="font-display text-2xl font-semibold">Sign in with Apturo</h1>
    <p class="q">${paddlers ? 'To see and change your paddlers, use your Apturo account.' : joining ? 'You\'ve been asked to help run a race. Sign in with your Apturo account to join it.' : 'Use your Apturo account: the same account and passkey as the Apturo ledger.'} There's no password: you sign in with your passkey on the next page, then come straight back.</p>
    <div><button id="signInB" class="on">Sign in with Apturo</button></div></div>`);
}

/** An officials' link: join its race, then open it. */
async function joinEvent(token: string) {
  app.innerHTML = page('<p class="q">Joining…</p>');
  try {
    const r = await api().join(token);
    note(`You're on ${r.eventName} as an official.`);
    location.replace(`#/events/${r.eventId}`);
  } catch (e) {
    if (signedOut(e)) return;
    app.innerHTML = page(`<div class="panel flex flex-col gap-3"><h1 class="font-display text-2xl font-semibold">Can't join</h1><p>${esc(errText(e))}</p><div><a href="#/">Your races</a></div></div>`);
  }
}

document.addEventListener('click', (e) => {
  const t = e.target as HTMLElement;
  if (t.closest('#signOutB')) void api().signOut().catch(() => undefined).then(() => {
    person = null;
    // On a public page they stay there; the organisers' pages go back to the front.
    if (!/^#\/(e\/|events$|privacy$)/.test(location.hash)) history.replaceState(null, '', '#/');
    route();
  });
  if (t.closest('#chNameB')) { me = ''; nameForm(); }
  if (t.closest('#signInB')) signInHere();
  // The events list is the front page for people not signed in: they come back to it, not to the organisers' pages.
  if (t.closest('#pubSignInB')) signInHere(/^(#\/?)?$/.test(location.hash) ? '#/events' : location.hash);
});

// ---------- the event ----------

let ev: EventDetail | null = null;
let evId = '';
let viewSet: string | null = null;
let sel: { runId: string; pointId: string } | null = null;
let showSetup = false;
let uploaders: ReadableUploader[] | null = null;
let es: EventSource | null = null;
let dragging = false;
let renderWanted = false;
/** Cells someone else changed a moment ago (blue for a few seconds), and the ones you just changed. */
const just = new Map<string, number>();
const mine = new Map<string, number>();

async function openEvent(id: string, setId: string | null, setupTab = false) {
  evId = id;
  ev = null;
  viewSet = setId;
  sel = null;
  showSetup = setupTab;
  just.clear();
  app.innerHTML = page('<p class="q">Opening…</p>');
  await load();
  if (evId !== id) return;
  render();
  es = new EventSource(`/v1/events/${id}/changes`);
  let t: ReturnType<typeof setTimeout> | undefined;
  es.addEventListener('changed', () => { clearTimeout(t); t = setTimeout(() => void load(true), 120); });
  // A hosted app that went to sleep while the sheet was open: say so, and wake it on request
  // (anything you do wakes it too). The browser keeps retrying the stream by itself otherwise.
  es.onerror = () => {
    void asleep().then((yes) => {
      if (!yes || evId !== id || !es) return;
      es.close();
      es = null;
      sleepBar(id);
    });
  };
}

let loading: Promise<void> | null = null;
/** The run sheet's app is asleep: a bar over the sheet with Wake it. */
function sleepBar(id: string) {
  const b = document.createElement('div');
  b.className = 'note bad';
  b.setAttribute('role', 'status');
  b.innerHTML = `<span class="dot"></span><div>Nobody has used this for a while, so it went to sleep and this sheet isn't updating.</div><button class="on">Wake it</button>`;
  b.querySelector('button')!.onclick = async () => {
    b.remove();
    await untilAwake();
    if (evId === id && location.hash.includes(id)) route();
  };
  document.body.append(b);
}

async function load(background = false): Promise<void> {
  if (loading) { await loading; }
  loading = (async () => {
    try {
      const d = await (background ? bgApi() : api()).event(evId);
      diff(ev, d);
      ev = d;
      if (!viewSet || !d.sets.some((s) => s.id === viewSet)) viewSet = d.event.liveSetId ?? d.sets[0]?.id ?? null;
      render();
    } catch (e) {
      if (signedOut(e)) return;
      // Deleted while it was open here (or an old link to it): back to the list.
      if (e instanceof SlalomError && e.status === 404) {
        note('That race has been deleted, or you\'re not on it any more.', true);
        location.hash = '#/';
        return;
      }
      note(errText(e), true);
    }
  })();
  try { await loading; } finally { loading = null; }
}

/** Keys of everything a person can see change on the sheet, with a signature of its value. */
function signatures(d: EventDetail): Map<string, string> {
  const m = new Map<string, string>();
  for (const t of d.times) m.set(`t:${t.runId}:${t.pointId}`, String(t.version));
  for (const r of d.runs) for (const [f, v] of Object.entries(r.versions)) m.set(`r:${r.id}:${f}`, String(v));
  for (const g of d.gates) m.set(`g:${g.runId}:${g.gate}`, JSON.stringify([g.value, g.votes]));
  return m;
}

/** Light up what someone else changed since the last fetch. */
function diff(a: EventDetail | null, b: EventDetail) {
  if (!a) return;
  const was = signatures(a), now = signatures(b), t = Date.now();
  for (const [k, v] of now) {
    if (was.get(k) === v || (mine.get(k) ?? 0) > t) continue;
    if (!was.has(k) && k.startsWith('r:')) continue;
    just.set(k, t + 6000);
  }
  setTimeout(() => render(), 6100);
}
const isJust = (k: string) => (just.get(k) ?? 0) > Date.now();

function errText(e: unknown): string {
  if (e instanceof SlalomError) return e.message;
  return e instanceof Error ? e.message : String(e);
}

/**
 * Make a change. `keys` are the cells it touches, so they don't light up as someone else's. A
 * refusal (someone got there first) says so in words, and the sheet shows what's there now.
 */
async function act(keys: string[], fn: (c: SlalomClient) => Promise<unknown>, ok?: string): Promise<boolean> {
  const until = Date.now() + 5000;
  for (const k of keys) mine.set(k, until);
  try {
    await fn(api());
    if (ok) note(ok);
    await load();
    return true;
  } catch (e) {
    if (signedOut(e)) return false;
    note(e instanceof SlalomError && e.status === 409 ? `${e.message}` : errText(e), true);
    await load();
    return false;
  }
}

// ---------- rendering ----------

interface View {
  set: RunSet;
  runs: Run[];
  points: TimingPoint[];
  time: (runId: string, pointId: string) => RunTime | undefined;
  marker: (pointId: string) => Marker | undefined;
  result: (runId: string) => RunResult | undefined;
  elapsed: (runId: string) => { seconds: string; hand: boolean } | undefined;
  gate: (runId: string, gate: number) => GateResult | undefined;
  myMark: (runId: string, gate: number) => PenaltyMark | undefined;
  cls: (id: string | null) => string;
  start: TimingPoint | undefined;
  finish: TimingPoint | undefined;
}

function view(): View | null {
  if (!ev || !viewSet) return null;
  const set = ev.sets.find((s) => s.id === viewSet);
  if (!set) return null;
  const times = new Map(ev.times.map((t) => [`${t.runId}|${t.pointId}`, t]));
  const markers = new Map(ev.markers.filter((m) => m.setId === set.id).map((m) => [m.pointId, m]));
  const results = new Map(ev.results.map((r) => [r.runId, r]));
  const elapsed = new Map(ev.elapsed.map((e) => [e.runId, e]));
  const gates = new Map(ev.gates.map((g) => [`${g.runId}|${g.gate}`, g]));
  const marks = new Map(ev.marks.filter((m) => m.judge === meId() && m.value !== null).map((m) => [`${m.runId}|${m.gate}`, m]));
  const allMarks = new Map(ev.marks.filter((m) => m.judge === meId()).map((m) => [`${m.runId}|${m.gate}`, m]));
  const classes = new Map(ev.classes.map((c) => [c.id, c.name]));
  const points = [...ev.points].sort((a, b) => a.position - b.position);
  return {
    set, points,
    runs: ev.runs.filter((r) => r.setId === set.id),
    time: (r, p) => times.get(`${r}|${p}`),
    marker: (p) => markers.get(p),
    result: (r) => results.get(r),
    elapsed: (r) => elapsed.get(r),
    gate: (r, g) => gates.get(`${r}|${g}`),
    myMark: (r, g) => marks.get(`${r}|${g}`) ?? allMarks.get(`${r}|${g}`),
    cls: (id) => (id ? classes.get(id) ?? '' : ''),
    start: points.find((p) => p.role === 'start'),
    finish: points.find((p) => p.role === 'finish'),
  };
}

const chip = (g: GateResult | undefined, outstanding: boolean, mineV: PenaltyValue | null | undefined) => {
  const v = g?.value ?? null;
  const cls = v === 0 ? 'z' : v === 2 ? 't' : v === 50 ? 'm' : outstanding ? 'o' : '';
  const ring = g && !g.ruled && (g.split || g.tie) ? ' q' : '';
  const mineCls = mineV !== undefined && mineV !== null ? ' mine' : '';
  return `<span class="g ${cls}${ring}${mineCls}">${v === 2 || v === 50 ? v : ''}</span>`;
};
const crowd = () => !!ev?.event.crowdJudging;
const votesText = (g: GateResult | undefined) => (g && !crowd() ? `Penalty: ${g.value}` : g ? `Marks: ${([50, 2, 0] as const).filter((p) => g.votes[p]).map((p) => `${p} × ${g.votes[p]}`).join(', ')}${g.ruled ? `. An official ruled ${g.value}` : g.tie ? ' (a tie: the lower counts)' : ''}` : 'Not marked yet');

/**
 * What's been typed into boxes but not saved yet (a start list half pasted, a course being
 * changed), by the box's id. The page is redrawn whenever anything in the race changes (another
 * official, a time arriving), so this is put back afterwards.
 */
function typedIn(root: ParentNode): Map<string, string> {
  const m = new Map<string, string>();
  root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input[id], textarea[id]').forEach((el) => {
    if (el.type !== 'checkbox' && el.type !== 'radio' && el.value !== el.defaultValue) m.set(el.id, el.value);
  });
  root.querySelectorAll<HTMLSelectElement>('select[id]').forEach((el) => {
    const def = [...el.options].find((o) => o.defaultSelected)?.value ?? el.options[0]?.value;
    if (el.value !== def) m.set(el.id, el.value);
  });
  return m;
}
function putBack(typed: Map<string, string>) {
  for (const [id, value] of typed) {
    const el = document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null;
    if (el && 'value' in el) el.value = value;
  }
}

function render() {
  if (dragging) { renderWanted = true; return; }
  if (!ev) return;
  const y = window.scrollY;
  const wrap = document.querySelector<HTMLElement>('.sheet');
  const sx = wrap?.scrollLeft ?? 0;
  const v = view();
  const e = ev.event;
  // Keep typing undisturbed when the page is redrawn (live changes arrive at any moment).
  const focus = document.activeElement as HTMLInputElement | null;
  const focusId = focus?.id && app.contains(focus) && /^(INPUT|TEXTAREA)$/.test(focus.tagName) ? focus.id : null;
  const caret = focusId ? [focus!.selectionStart, focus!.selectionEnd] as const : null;
  const typed = typedIn(app);
  if (uploaders === null && ev.points.length) void loadUploaders();
  if (!showSetup && e.liveSetId) followLost();
  document.title = `${e.name} · Apturo Slalom`;
  app.innerHTML = showSetup
    ? frame(raceBar(ev, 'setup', true), `<main class="wrap py-6">${setup(v)}</main>`)
    : frame(raceBar(ev, 'run', true), `<main class="full flex flex-col gap-4 py-5">
        ${runsRow(v)}
        ${lockBar(v)}
        ${timingWarning()}
        ${v ? (isLocked(v) ? '' : strip(v) + selBar(v)) + table(v) + legend(v) : `<div class="panel flex flex-col gap-3"><p>${ev.sets.length ? 'Choose a run above.' : 'No runs yet.'} ${ev.points.length ? '' : 'Add the start and finish under Setup, then a run with its start list.'}</p><div><a class="btn on" href="#/events/${evId}/setup/${ev.points.length ? 'course' : 'points'}">Open Setup</a></div></div>`}
      </main>`, true);
  putBack(typed);
  window.scrollTo(0, y);
  if (focusId) {
    const b = document.getElementById(focusId) as HTMLInputElement | null;
    b?.focus({ preventScroll: true });
    if (b && caret && caret[0] !== null) try { b.setSelectionRange(caret[0], caret[1]); } catch { /* not a text box */ }
  }
  const w2 = document.querySelector<HTMLElement>('.sheet');
  if (w2) w2.scrollLeft = sx;
  tick();
}

const isLocked = (v: View | null) => !!v?.set.lockedAt;
const lockedNote = (v: View) => note(`${v.set.name} is locked.${ev && leadOf(ev) ? ev.event.lockedAt ? ' Unlock the race first, then the run.' : ' Unlock it to change it.' : ' One of the race\'s leads can unlock it.'}`, true);

/** Under the runs: this run (or the race) is locked, or every run is and the race could be. */
function lockBar(v: View | null): string {
  if (!ev || !v) return '';
  const lead = leadOf(ev), e = ev.event, s = v.set;
  const bar = (text: string, button: string) => `<div class="lockbar">${LOCK}<span class="flex-[1_1_320px]">${text}</span>${button}</div>`;
  if (e.lockedAt) return bar(`<b>This race is locked.</b> Its results are final. Locked ${esc(lockedBy(e.lockedAt, e.lockedBy, e.timeZone))}.`, lead ? '<button id="unlockRace">Unlock the race</button>' : '');
  if (!s.lockedAt) return '';
  return bar(`<b>${esc(s.name)} is locked.</b> Its penalties, times and start list can't be changed. Locked ${esc(lockedBy(s.lockedAt, s.lockedBy, e.timeZone))}.`,
    lead ? `<button id="unlockSet">Unlock ${esc(s.name)}</button>${allLocked(ev) ? '<button id="lockRace" class="on">Lock the race…</button>' : ''}` : '');
}

/** One row for the runs (the one shown, which is live) and Add a run, with Stop or Make live on the right. */
function runsRow(v: View | null): string {
  if (!ev) return '';
  const live = ev.event.liveSetId;
  const liveName = ev.sets.find((x) => x.id === live)?.name;
  const runs = ev.sets.map((x) => `<a href="#/events/${evId}/sets/${x.id}" class="tab no-underline${x.id === viewSet ? ' cur' : ''}"${x.id === viewSet ? ' aria-current="true"' : ''}>${x.id === live ? '<span class="dot" style="background:var(--ap-success)"></span>' : x.lockedAt ? LOCK : ''}${esc(x.name)}${x.id === live ? ' · live' : ''}${x.lockedAt ? '<span class="sr-only"> (locked)</span>' : ''}</a>`).join('');
  const right = !v || isLocked(v) ? (live && !ev.event.lockedAt ? `<span class="text-sm text-muted">${esc(liveName)} is live.</span>` : '')
    : live === v.set.id
      ? `<button id="stopB" class="stop" title="Times are still kept, but go on no boat">Stop ${esc(v.set.name)}…</button>`
      : `<span class="text-sm text-muted">${live ? `${esc(liveName)} is live.` : 'Nothing is live: new times are kept but go on no boat.'}</span><button id="liveB"${live || noPoint(ev).length ? '' : ' class="on"'}>Make ${esc(v.set.name)} live</button>`;
  return `<div class="flex flex-wrap items-center gap-2"><nav class="flex flex-wrap items-center gap-2" aria-label="Runs">${runs}${ev.event.lockedAt ? '' : '<button id="addSet" class="tab add">Add a run</button>'}</nav><span class="flex-1"></span>${v && leadOf(ev) && live !== v.set.id && !isLocked(v) ? `<button id="delSet" class="danger">Delete ${esc(v.set.name)}…</button>${begun(ev, v.set) ? `<button id="lockSet">Lock ${esc(v.set.name)}…</button>` : ''}` : ''}${right}</div>`;
}

/** Over the sheet while the race's timing is in trouble (timingProblems). */
function timingWarning(): string {
  if (!ev) return '';
  const p = timingProblems(ev);
  if (!p.length) return '';
  return `<div class="warnbar${p[0]!.bad ? ' bad' : ''}" role="alert"><span class="flex-[1_1_320px]">${p.map((x) => x.html).join('<br>')}</span><a class="btn no-underline${p[0]!.setup ? ' on' : ''}" href="#/events/${evId}/setup/points">${p[0]!.setup ? 'Set up timing' : 'Check timing points'}</a></div>`;
}

/** Boats on the course (started, not finished, within 15 minutes) and the next start with its countdown. */
function strip(v: View): string {
  if (!v.start) return '';
  const cards: string[] = [];
  const now = nowTodMs();
  for (const r of v.runs) {
    const st = v.time(r.id, v.start.id);
    if (!st?.time || r.status || (v.finish && v.time(r.id, v.finish.id)?.time)) continue;
    const ms = todMs(st.time);
    if (ms === null || (now - ms + DAY_MS) % DAY_MS > 15 * 60_000) continue;
    const chips = v.set.gates.map((g) => chip(v.gate(r.id, g.number), false, undefined)).join('');
    cards.push(`<div class="boat"><div class="flex items-baseline justify-between"><span class="k">On course</span><span class="big" data-run-from="${ms}"></span></div><div class="who">${esc(r.bib)} · ${esc(r.name)}</div><div class="flex flex-wrap gap-[3px]">${chips}</div></div>`);
  }
  const mk = v.marker(v.start.id);
  const nextRun = mk?.runId ? v.runs.find((r) => r.id === mk.runId) : undefined;
  if (nextRun) {
    const i = v.runs.indexOf(nextRun);
    const after = v.runs.slice(i + 1).find((r) => !r.status);
    const sched = nextRun.sched ? todMs(nextRun.sched) : null;
    cards.push(`<div class="boat"><div class="flex items-baseline justify-between"><span class="k">${mk!.paused ? 'Start paused' : 'Next start'}${nextRun.sched ? `, due ${esc(nextRun.sched)}` : ''}</span>${sched !== null && !mk!.paused ? `<span class="big" data-count-to="${sched}"></span>` : ''}</div><div class="who">${esc(nextRun.bib)} · ${esc(nextRun.name)}</div><div class="q">${after ? `Then ${esc(after.bib)} · ${esc(after.name)}${after.sched ? ` at ${esc(after.sched)}` : ''}` : 'The last boat in this run'}</div></div>`);
  }
  if (!cards.length) return '';
  return `<section class="grid gap-3.5" style="grid-template-columns:repeat(auto-fit,minmax(260px,1fr))" aria-label="On the course now">${cards.join('')}</section>`;
}

/** Running times and the countdown, updated ten times a second without redrawing the sheet. */
function tick() {
  const now = nowTodMs();
  document.querySelectorAll<HTMLElement>('[data-run-from]').forEach((el) => {
    el.textContent = (((now - Number(el.dataset.runFrom) + DAY_MS) % DAY_MS) / 1000).toFixed(1);
  });
  document.querySelectorAll<HTMLElement>('[data-count-to]').forEach((el) => {
    const left = Number(el.dataset.countTo) - now;
    el.textContent = left > 0 ? clock(left) : '0:00';
    el.style.color = left <= 30_000 ? 'var(--ap-success)' : '';
  });
}
setInterval(tick, 100);

function selBar(v: View): string {
  if (!sel) return '';
  const r = v.runs.find((x) => x.id === sel!.runId), p = v.points.find((x) => x.id === sel!.pointId);
  if (!r || !p) return '';
  const t = v.time(r.id, p.id);
  const what = t?.time ? `<b class="mono">${esc(t.time)}</b>${t.kind && t.kind !== 'primary' ? ` (${t.kind === 'hand' ? 'keyed in' : t.kind})` : ''}` : t?.cleared ? 'cleared (×): no automatic time lands here' : 'no time yet';
  return `<div class="panel flex flex-wrap items-center gap-3" id="selbar">
    <span>Bib <b>${esc(r.bib)}</b>'s <b>${esc(p.name)}</b>: ${what}.</span>
    <form id="keyF" class="flex items-center gap-2"><input id="keyI" class="mono" autocomplete="off" inputmode="decimal" placeholder="10:03:15.45 or 95.31" aria-label="Key in a time" style="width:190px"><button class="on">Key in</button></form>
    <button data-act="recover">Recover time…</button>
    ${t?.time ? '<button data-act="false">False time</button>' : ''}
    ${t?.time || !t?.cleared ? '<button data-act="clear" title="Empty this cell and keep automatic times out of it">×</button>' : ''}
    <button data-act="desel">Cancel (Esc)</button>
    <span class="q basis-full">Key in a time of day (10:03:15.45) or a run time (1:35.31 or 95.31). It replaces any time in the cell.</span>
  </div>`;
}

function table(v: View): string {
  const { set, points } = v;
  const showClass = (ev?.classes.length ?? 0) > 1;
  const n = set.gates.length;
  const secs = set.sections.length ? set.sections : n ? [{ number: 1, first: 1, last: n }] : [];
  const lanes = set.sections.length > 0;
  const two = n > 0;
  const rs = two ? ' rowspan="2"' : '';
  // The columns a race can't do without are always there, saying so when they aren't set up.
  const notSet = (name: string) => `<th${rs} class="notset">${name}<a href="#/events/${evId}/setup/points">not set up</a></th>`;
  const head1 = `<tr><th${rs}>Bib</th><th${rs}>Name</th>${showClass ? `<th${rs}>Class</th>` : ''}${v.start ? '' : notSet('Start')}${points.map((p) => `<th${rs}>${esc(p.name)}</th>`).join('')}${v.finish ? '' : notSet('Finish')}<th${rs} class="r">Elapsed</th>${secs.map((s) => `<th colspan="${s.last - s.first + 1}" class="sec first last">${lanes ? `Section ${s.number}` : 'Gates'}</th>`).join('')}${two ? `<th${rs} class="rest"><span class="sr-only">The rest clear</span></th>` : ''}<th${rs} class="r">Pen</th><th${rs} class="r">Total</th><th${rs} class="r"${showClass ? ' title="Rank in class"' : ''}>Rank</th></tr>`;
  const head2 = two ? `<tr class="gn">${secs.map((s) => Array.from({ length: s.last - s.first + 1 }, (_, i) => `<th class="gh${i === 0 ? ' first' : ''}${s.first + i === s.last ? ' last' : ''}">${s.first + i}</th>`).join('')).join('')}</tr>` : '';
  const firsts = new Set(secs.map((s) => s.first)), lasts = new Set(secs.map((s) => s.last));
  const rows = v.runs.map((r) => {
    const res = v.result(r.id);
    const started = !!(v.start && v.time(r.id, v.start.id)?.time);
    const finished = !!(v.finish && v.time(r.id, v.finish.id)?.time);
    const out = new Set(res?.outstanding ?? []);
    const cls = r.status ? 'out' : started && !finished ? 'on' : '';
    const cells = `${v.start ? '' : `<td class="unset">${esc(r.sched)}</td>`}${points.map((p) => timeCell(v, r, p)).join('')}${v.finish ? '' : '<td class="unset"></td>'}`;
    const el = v.elapsed(r.id);
    const elapsed = r.status ? `<span class="pill ${r.status.toLowerCase()}">${r.status}</span>` : el ? `<span class="num">${esc(el.seconds)}</span>${el.hand ? ' <span class="src" title="A keyed-in time is in it">keyed in</span>' : ''}` : '';
    const gates = set.gates.map((g) => {
      const gr = v.gate(r.id, g.number), my = crowd() ? v.myMark(r.id, g.number) : undefined;
      const k = `g:${r.id}:${g.number}`;
      return `<td class="gc${firsts.has(g.number) ? ' first' : ''}${lasts.has(g.number) ? ' last' : ''}${isJust(k) ? ' just' : ''}" data-gate="${g.number}" title="Gate ${g.number}. ${esc(votesText(gr))}${my?.value !== undefined && my.value !== null ? `. Your mark: ${my.value}` : ''}${out.has(g.number) ? '. Needs a mark: the boat has gone past and nobody has marked it' : ''}">${chip(gr, out.has(g.number), my?.value)}</td>`;
    }).join('');
    const marked = ev!.gates.some((g) => g.runId === r.id);
    // Penalties read out from a judge's paper: enter the touches, then the rest in one go.
    const left = set.gates.filter((g) => (v.gate(r.id, g.number)?.value ?? null) === null).length;
    const rest = !n ? '' : `<td class="rest">${left && !set.lockedAt && !r.status && (started || finished || marked) ? `<button type="button" data-rest="${r.id}" title="Mark the ${left === 1 ? 'gate' : `${left} gates`} with nothing entered as clear (0)" aria-label="Bib ${esc(r.bib)}: ${marked ? 'the rest of the gates' : 'all gates'} clear">${marked ? 'Rest clear' : 'All clear'}</button>` : ''}</td>`;
    const waiting = res?.waitingOn.length ? `Waiting on ${res.waitingOn.map((s) => (lanes ? `section ${s}` : 'gates')).join(', ')}` : 'Some gates aren\'t marked yet';
    const total = res?.total ? (res.provisional ? `<span class="prov" title="${esc(waiting)}">${esc(res.total)}…</span>` : esc(res.total)) : '';
    const rank = res?.rank ? (res.rank === 1 ? '<span class="rank1">1</span>' : String(res.rank)) : '';
    return `<tr data-run="${r.id}" class="${cls}"><th class="bib"${set.lockedAt ? '' : ' draggable="true" title="Drag to move this boat in the start order. Right-click for more."'}>${esc(r.bib)}</th><td${isJust(`r:${r.id}:name`) ? ' class="just"' : ''}>${esc(r.name)}${r.label ? ` <span class="q">${esc(r.label)}</span>` : ''}</td>${showClass ? `<td><span class="cl">${esc(v.cls(r.classId))}</span></td>` : ''}${cells}<td class="r">${elapsed}</td>${gates}${rest}<td class="r num">${marked || el ? res?.pen ?? '' : ''}</td><td class="r num">${total}</td><td class="r">${rank}</td></tr>`;
  }).join('');
  const empty = v.runs.length ? '' : `<p class="q mt-3">${comesLater(ev?.event.raceType, set.name) ? `Who's in ${esc(set.name)} depends on the results before it.` : `No boats in ${esc(set.name)} yet.`} ${comesLater(ev?.event.raceType, set.name) ? `<a href="#/events/${evId}/results/through/${set.id}">Choose who goes through</a>, or <a href="#/events/${evId}/setup/start-list/sets/${set.id}">add them yourself</a>` : `<a href="#/events/${evId}/setup/start-list/sets/${set.id}">Add them</a> under Setup`}.</p>`;
  return `<div class="sheet overflow-x-auto rounded-xl border border-line"><table class="rs${set.lockedAt ? ' locked' : ''}"><thead>${head1}${head2}</thead><tbody>${rows}</tbody></table></div>${empty}`;
}

/** Where a time came from, in words beside it (a main channel's time has none). */
const SOURCE: Record<string, string> = { backup: 'backup', button: 'manual', hand: 'keyed in' };

function timeCell(v: View, r: Run, p: TimingPoint): string {
  const t = v.time(r.id, p.id);
  const mk = v.marker(p.id);
  const k = `t:${r.id}:${p.id}`;
  const cls = ['t'];
  const shut = !!v.set.lockedAt, marked = mk?.runId === r.id && !shut;
  if (marked) cls.push(mk.paused ? 'paused' : 'next');
  if (t?.cleared) cls.push('cleared');
  if (sel?.runId === r.id && sel.pointId === p.id) cls.push('sel');
  if (isJust(k)) cls.push('just');
  let text = '';
  const src = t?.time && t.kind && SOURCE[t.kind] ? ` <span class="src">${SOURCE[t.kind]}</span>` : '';
  const est = t?.time && t.estimated ? ' <span class="src">estimated</span>' : '';
  if (t?.time) text = `${esc(t.time)}${src}${est}`;
  else if (marked) {
    const due = p.role === 'start' && r.sched ? `, due ${esc(r.sched)}` : '';
    text = mk.paused ? `<span class="mk paused">${esc(p.name)} paused</span>` : `<span class="mk">${p.role === 'start' ? `Next${due || ' start'}` : `Next ${esc(p.name.toLowerCase())}`}</span>`;
  } else if (t?.cleared) text = '×';
  else if (p.role === 'start' && r.sched) { cls.push('sched'); text = esc(r.sched); }
  const title = t?.time ? `${t.kind === 'hand' ? 'Keyed in' : t.kind === 'primary' ? 'Main' : t.kind === 'backup' ? 'Backup' : 'Manual'}${t.how && t.how !== 'auto' ? `, ${t.how}` : ''}${t.estimated ? ', estimated: the camera lost sight of the boat at the line and worked the time out from how it was moving' : ''}. Drag to another boat to move it; right-click for more.` : marked ? (mk.paused ? 'Paused: new times are kept but land on no boat. Click to resume.' : 'The next time lands here. Click to pause.') : 'Click to make the next time land here. Right-click for more.';
  return `<td class="${cls.join(' ')}" data-pt="${p.id}"${t?.time && !shut ? ' draggable="true"' : ''} title="${esc(shut ? `${v.set.name} is locked` : title)}">${text}</td>`;
}

/** The key: the gate marks only, on one line. */
function legend(v: View): string {
  if (!v.set.gates.length) return `<p class="q">No gates yet, so no penalties. <a href="#/events/${evId}/setup/course/sets/${v.set.id}">Add them</a> once the course is set.</p>`;
  return `<div class="legend"><span><span class="g z"></span>clear</span><span><span class="g t">2</span>touch</span><span><span class="g m">50</span>missed</span><span><span class="g"></span>not there yet</span><span><span class="g o"></span>needs a mark</span>${crowd() ? '<span><span class="g z q"></span>judges disagree</span>' : ''}</div>`;
}

// ---------- setup ----------

type SetupPart = 'overview' | 'points' | 'course' | 'start-list' | 'penalties' | 'officials';
/** Which part of Setup is open. */
let setupPart: SetupPart = 'overview';

/**
 * Setup, on its own page: a side menu (timing points, the run's course and start list, officials)
 * and the part chosen. Course and start list belong to one run, named in their heading, with the
 * runs to switch between above them.
 */
function setup(v: View | null): string {
  if (!ev) return '';
  if (uploaders === null) void loadUploaders();
  if (sites === null) void loadSites();
  followFired();
  if (setupPart === 'officials' && mode !== 'network') setupPart = 'overview';
  const shut = isLocked(v) && (setupPart === 'course' || setupPart === 'start-list');
  const body = shut ? `<div class="flex flex-col gap-4">${runPicker()}<div class="lockbar">${LOCK}<span class="flex-[1_1_320px]"><b>${esc(v!.set.name)} is locked</b>, so its ${setupPart === 'course' ? `course${v!.set.gates.length ? ` of ${v!.set.gates.length} gates` : ''}` : `start list of ${v!.runs.length} boat${v!.runs.length === 1 ? '' : 's'}`} can't be changed.</span><a class="btn no-underline" href="#/events/${evId}/sets/${v!.set.id}">Open the run sheet</a></div></div>`
    : setupPart === 'overview' ? overviewHtml(ev)
    : setupPart === 'course' ? courseHtml(v)
    : setupPart === 'start-list' ? startListHtml(v)
      : setupPart === 'officials' ? `<div class="flex max-w-3xl flex-col gap-4"><h2 class="part-title">Officials</h2>${peopleHtml()}</div>`
        : setupPart === 'penalties' ? penaltiesHtml()
          : timingSetup();
  return `<div class="setup">${setupNav(v)}<div class="spart">${body}</div></div>`;
}

function setupNav(v: View | null): string {
  if (!ev) return '';
  const all = ev.points.flatMap((p) => p.channels);
  const left = all.filter((c) => !freshFire(c)).length;
  const set = v?.set;
  const sets = (k: SetupPart) => (k === 'course' || k === 'start-list') && viewSet ? `/sets/${viewSet}` : '';
  const items: [SetupPart, string, string, string][] = [
    ['overview', 'Overview', typeText(ev), ev.event.raceType || ev.sets.length < 2 ? '' : 'attn'],
    ['points', 'Timing points', !ev.points.length ? 'None yet' : left ? `${left} channel${left === 1 ? '' : 's'} to check` : 'All channels checked', !ev.points.length || left ? 'attn' : 'ok'],
    ['course', 'Course', set ? courseText(set.gates.length, set.sections.length) : 'No runs yet', set && !set.gates.length ? 'attn' : ''],
    ['start-list', 'Start list', set ? `${v!.runs.length} boat${v!.runs.length === 1 ? '' : 's'} in ${set.name}` : 'No runs yet', ''],
    ['penalties', 'Penalties', crowd() ? 'Crowd judging' : 'The last entry counts', ''],
    ...(mode === 'network' ? [['officials', 'Officials', 'People and the officials\' link', ''] as [SetupPart, string, string, string]] : []),
  ];
  return `<nav class="snav" aria-label="Setup">${items.map(([k, label, sub, tone]) => `<a href="#/events/${evId}/setup/${k}${sets(k)}"${k === setupPart ? ' aria-current="true"' : ''}><b>${label}</b><span class="${tone}">${esc(sub)}</span></a>`).join('')}</nav>`;
}

/** How a gate's penalty is decided, for the whole race: the last entry (usual), or crowd judging. */
function penaltiesHtml(): string {
  const on = crowd(), lead = leadOf(ev!);
  const opt = (value: boolean, title: string, text: string) => `<label class="panel jopt${on === value ? ' cur' : ''}"><input type="radio" name="judging" value="${value ? 'crowd' : 'last'}"${on === value ? ' checked' : ''}${lead ? '' : ' disabled'}><span class="flex flex-col gap-1"><b>${title}</b><span class="text-muted">${text}</span></span></label>`;
  return `<div class="flex max-w-3xl flex-col gap-4">
    <div><h2 class="part-title">Penalties</h2><p class="text-muted">When a gate's penalty is entered more than once, which one counts?</p></div>
    <div class="flex flex-col gap-3" role="radiogroup" aria-label="Which penalty counts">
      ${opt(false, 'The last entry counts', 'The usual way. Whoever enters or changes a gate last sets its penalty.')}
      ${opt(true, 'Crowd judging', 'Any number of people can mark the same gate, and what most of them marked counts. On a tie the lower penalty counts, and the gate is flagged.')}
    </div>
    <p class="q">${lead ? 'This is for every run in the race. You can change it at any time: everyone\'s entries are kept, and penalties and totals are worked out again.' : 'Only the race\'s leads can change this.'}</p>
    ${judgingPanel(evId, lead, on, render)}
  </div>`;
}

function setJudging(on: boolean) {
  if (!ev || on === crowd()) return;
  const save = () => act([], (c) => c.changeEvent(evId, { field: 'crowdJudging', value: on, version: ev!.event.crowdVersion }), on ? 'Crowd judging is on: the majority decides.' : 'The last entry counts.');
  if (!ev.marks.length) { void save().then(() => render()); return; }
  render(); // The choice stays as it was until it's confirmed.
  dialog(on ? 'Turn on crowd judging?' : 'Turn off crowd judging?', `<p>This race has penalties already. Every gate is worked out again from ${on ? 'what most people marked' : 'the last entry'}, so penalties, totals and ranks can change. No entries are lost, and you can change it back.</p>`, on ? 'Turn on' : 'Turn off', save);
}

const courseText = (gates: number, sections: number) => !gates ? 'No gates yet' : `${gates} gate${gates === 1 ? '' : 's'}${gates ? `, ${sections || 'no'} section${sections === 1 ? '' : 's'}` : ''}`;

/** The runs to choose between, for the parts that belong to one run, and adding one. */
function runPicker(): string {
  if (!ev) return '';
  return `<div class="flex flex-wrap items-center gap-2" role="group" aria-label="Which run">${ev.sets.map((x) => `<a href="#/events/${evId}/setup/${setupPart}/sets/${x.id}" class="tab no-underline${x.id === viewSet ? ' cur' : ''}"${x.id === viewSet ? ' aria-current="true"' : ''}>${x.id === ev!.event.liveSetId ? '<span class="dot" style="background:var(--ap-success)"></span>' : ''}${esc(x.name)}${x.id === ev!.event.liveSetId ? ' · live' : ''}</a>`).join('')}<button id="addSet" class="tab add">Add a run</button>${ev.sets.some((x) => x.id === viewSet && !x.lockedAt) ? '<button id="nameSet">Rename…</button>' : ''}</div>`;
}

/** A course being changed and not saved yet (its gates, and the first gate of each section), for one run. */
let course: { setId: string; n: number; starts: number[]; before?: number[] } | null = null;
/** Give the course to the runs with no gates yet as well. */
let courseToo = true;
const MAX_GATES = 40;

const savedCourse = (set: RunSet) => ({ n: set.gates.length, starts: set.sections.map((x) => x.first) });
/** The run's course as it's shown: with the changes not saved yet. */
const courseNow = (set: RunSet) => (course?.setId === set.id ? course : { setId: set.id, ...savedCourse(set) });
function editCourse(set: RunSet, n: number, starts: readonly number[], before?: number[]) {
  course = { setId: set.id, n, starts: [...starts], ...(before ? { before } : {}) };
  render();
}

/** The number of gates, typed. The sections are fitted from what they were before typing: "21" is "2" on the way. */
function typeGates(i: HTMLInputElement) {
  const v = view();
  if (!v) return;
  i.value = i.value.replace(/\D/g, '').slice(0, 2);
  if (Number(i.value) > MAX_GATES) i.value = String(MAX_GATES);
  const d = courseNow(v.set), n = Number(i.value), before = course?.setId === v.set.id && course.before ? course.before : [...d.starts];
  editCourse(v.set, n, fitSections(n, before), before);
}

/** The other runs with no gates yet. */
const noCourse = (set: RunSet) => (ev?.sets ?? []).filter((x) => x.id !== set.id && !x.gates.length && !x.lockedAt);

/** The numbers of sections to choose from: none, or 1 to 10 (never more than there are gates). */
function sectionOptions(gates: number, chosen: number): string {
  return Array.from({ length: Math.max(MAX_SECTIONS, chosen) + 1 }, (_, i) => `<option value="${i}"${i === chosen ? ' selected' : ''}${i > gates ? ' disabled' : ''}>${i === 0 ? 'No sections' : `${i} section${i === 1 ? '' : 's'}`}</option>`).join('');
}

function courseHtml(v: View | null): string {
  if (!v) return `<div class="flex flex-col gap-4"><h2 class="part-title">Course</h2><p class="q">No runs yet. Add one: each run has its own course and start list.</p><div><button id="addSet" class="on">Add a run</button></div></div>`;
  const set = v.set;
  const was = savedCourse(set), d = courseNow(set);
  const k = d.starts.length;
  const changed = d.n !== was.n || d.starts.join() !== was.starts.join();
  const lanes = sectionRanges(d.n, d.starts).map((x, i) => `<div role="group" aria-label="Section ${i + 1}" class="csec" data-sec="${i}"><span>Section ${i + 1}</span><div class="flex flex-wrap gap-1.5">${Array.from({ length: x.last - x.first + 1 }, (_, j) => {
    const g = x.first + j;
    return k > 1 ? `<button type="button" class="gbtn move mono" data-movegate="${g}" aria-label="Gate ${g}, in section ${i + 1}. Up and down arrows move it to another section.">${g}</button>` : `<span class="gbtn mono">${g}</span>`;
  }).join('')}</div></div>`).join('');
  const all = `<div class="flex flex-wrap gap-1.5">${Array.from({ length: d.n }, (_, i) => `<span class="gbtn mono">${i + 1}</span>`).join('')}</div>`;
  return `<div class="flex flex-col gap-4">${ev!.sets.length > 1 ? runPicker() : ''}
    <div><h2 class="part-title">${esc(set.name)}'s course</h2><p class="text-muted">A section is the gates one judge can see.</p></div>
    <div class="panel flex flex-col gap-5">
      <div class="flex flex-wrap items-center gap-x-8 gap-y-3">
        <div class="flex items-center gap-3"><span class="font-semibold">Gates</span><button type="button" class="sq" data-gates="-1" aria-label="One gate fewer"${d.n ? '' : ' disabled'}>−</button><input id="gateN" class="mono" inputmode="numeric" autocomplete="off" maxlength="2" aria-label="Number of gates" placeholder="0" value="${d.n || ''}"><button type="button" class="sq" data-gates="1" aria-label="One gate more"${d.n >= MAX_GATES ? ' disabled' : ''}>+</button></div>
        <label class="flex items-center gap-3"><span class="font-semibold">Sections</span><select data-sections${d.n ? '' : ' disabled'}>${sectionOptions(d.n, k)}</select></label>
      </div>
      ${k > 1 ? '<p class="text-muted" id="dragHint">Drag a gate to the section it belongs in. The gates between go with it, so sections stay in course order.</p>' : ''}
      ${!d.n ? '<p class="q">No gates yet. Type how many once the course is set. Until then the run sheet has times only.</p>' : k ? `<div class="csecs">${lanes}</div>` : all}
    </div>
    ${d.n && noCourse(set).length ? `<label class="flex items-center gap-2.5"><input type="checkbox" id="courseToo"${courseToo ? ' checked' : ''}><span>Use this course for ${esc(noCourse(set).map((x) => x.name).join(', ').replace(/, ([^,]*)$/, ' and $1'))} too</span></label>` : ''}
    <div class="flex flex-wrap items-center gap-3.5"><button id="courseSave" class="on"${changed ? '' : ' disabled'}>Save course</button>${changed ? '<button id="courseUndo">Put it back</button>' : ''}<span class="q">${changed ? 'Not saved yet.' : 'The run sheet shows the gates in these sections.'}</span></div>
    ${ev!.sets.length > 1 ? '' : `<div>${runPicker()}</div>`}
  </div>`;
}

/** So many sections: every gate goes in the first, but one for each of the others, to be dragged from there. */
function chooseSections(count: number) {
  const v = view();
  if (!v) return;
  const d = courseNow(v.set);
  editCourse(v.set, d.n, splitCourse(d.n, count));
}

function courseClick(b: HTMLElement): boolean {
  const v = view();
  if (!v) return false;
  const d = courseNow(v.set);
  if (b.dataset.movegate) return true;
  if (b.dataset.gates) {
    const n = Math.max(0, Math.min(MAX_GATES, d.n + Number(b.dataset.gates)));
    editCourse(v.set, n, fitSections(n, d.starts));
  } else if (b.id === 'courseUndo') {
    course = null;
    render();
  } else if (b.id === 'courseSave') {
    const to = [v.set, ...(d.n && courseToo ? noCourse(v.set) : [])];
    void act([], async (c) => { for (const x of to) await c.setCourse(x.id, { gates: d.n, sections: sectionRanges(d.n, d.starts) }, x.courseVersion); }, to.length > 1 ? `Course saved for ${to.map((x) => x.name).join(', ').replace(/, ([^,]*)$/, ' and $1')}.` : `${v.set.name}'s course saved.`)
      .then((ok) => { if (ok) { course = null; render(); } });
  } else return false;
  return true;
}

// Dragging a gate to another section: with pointer events, so it works with a finger or a pen as
// well as a mouse. The gates that would go along light up, and a line says so.
let gateDrag: { gate: number; x: number; y: number; id: number; ghost: HTMLElement | null; to: number | null } | null = null;

app.addEventListener('pointerdown', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-movegate]');
  if (!b || e.button !== 0 || gateDrag) return;
  gateDrag = { gate: Number(b.dataset.movegate), x: e.clientX, y: e.clientY, id: e.pointerId, ghost: null, to: null };
});
window.addEventListener('pointermove', (e) => {
  const g = gateDrag;
  if (!g || e.pointerId !== g.id) return;
  if (!g.ghost) {
    if (Math.hypot(e.clientX - g.x, e.clientY - g.y) < 5) return;
    dragging = true; // The page isn't redrawn under the finger.
    g.ghost = document.createElement('div');
    g.ghost.className = 'gbtn mono gghost';
    g.ghost.textContent = String(g.gate);
    document.body.append(g.ghost);
  }
  g.ghost.style.left = `${e.clientX}px`;
  g.ghost.style.top = `${e.clientY}px`;
  const sec = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-sec]');
  aimGate(sec ? Number(sec.dataset.sec) : null);
});
window.addEventListener('pointerup', (e) => { if (gateDrag && e.pointerId === gateDrag.id) dropGate(true); });
window.addEventListener('pointercancel', (e) => { if (gateDrag && e.pointerId === gateDrag.id) dropGate(false); });

/** Show what dropping the gate on this section would do. */
function aimGate(to: number | null) {
  const v = view(), g = gateDrag;
  if (!v || !g || to === g.to) return;
  g.to = to;
  const d = courseNow(v.set);
  const after = to === null ? null : moveGate(d.n, d.starts, g.gate, to);
  const goes = (n: number) => !!after && sectionOf(after, n) !== sectionOf(d.starts, n);
  app.querySelectorAll<HTMLElement>('[data-movegate]').forEach((el) => {
    const n = Number(el.dataset.movegate);
    el.classList.toggle('going', n === g.gate || goes(n));
  });
  app.querySelectorAll<HTMLElement>('[data-sec]').forEach((el) => {
    const here = Number(el.dataset.sec) === to;
    el.classList.toggle('drop', here && !!after);
    el.classList.toggle('nodrop', here && !after);
  });
  const hint = $('dragHint');
  if (!hint) return;
  const moved = Array.from({ length: d.n }, (_, i) => i + 1).filter(goes);
  hint.textContent = to === null ? `Gate ${g.gate}: drop it on a section.`
    : !after ? `Gate ${g.gate} can't go to section ${to + 1}: every section needs a gate.`
      : !moved.length ? `Gate ${g.gate} is in section ${to + 1}.`
        : moved.length === 1 ? `Gate ${moved[0]} goes to section ${to + 1}.`
          : `Gates ${moved[0]} to ${moved.at(-1)} move, with gate ${g.gate} in section ${to + 1}.`;
}

function dropGate(ok: boolean) {
  const v = view(), g = gateDrag;
  gateDrag = null;
  if (!g?.ghost) return;
  g.ghost.remove();
  dragging = false;
  renderWanted = false;
  const d = v && courseNow(v.set);
  const after = ok && d && g.to !== null ? moveGate(d.n, d.starts, g.gate, g.to) : null;
  if (v && d && after && after.join() !== d.starts.join()) editCourse(v.set, d.n, after);
  else render();
}

/** The same from the keyboard: up and down (or left and right) move the gate to the section before or after. */
function gateKey(e: KeyboardEvent): boolean {
  const el = (e.target as HTMLElement).closest<HTMLElement>('[data-movegate]');
  const by = ['ArrowUp', 'ArrowLeft'].includes(e.key) ? -1 : ['ArrowDown', 'ArrowRight'].includes(e.key) ? 1 : 0;
  const v = view();
  if (!el || !by || !v) return false;
  e.preventDefault();
  const gate = Number(el.dataset.movegate), d = courseNow(v.set);
  const after = moveGate(d.n, d.starts, gate, sectionOf(d.starts, gate) + by);
  if (!after) return true;
  editCourse(v.set, d.n, after);
  app.querySelector<HTMLElement>(`[data-movegate="${gate}"]`)?.focus();
  return true;
}

function startListHtml(v: View | null): string {
  if (!v) return `<div class="flex flex-col gap-4"><h2 class="part-title">Start list</h2><p class="q">No runs yet. Add one: each run has its own course and start list.</p><div><button id="addSet" class="on">Add a run</button></div></div>`;
  // An empty run can take the paddlers of one that has them: a club race's second run, say.
  const from = v.runs.length ? [] : ev!.sets.filter((x) => ev!.runs.some((r) => r.setId === x.id));
  const waits = comesLater(ev!.event.raceType, v.set.name);
  const take = `<form id="takeF" class="flex flex-col gap-3"><h2 class="part-title">${waits ? `Who's in ${esc(v.set.name)}?` : `Same paddlers as another run`}</h2>
      ${waits ? `<p class="text-muted">It depends on the results before it. <a href="#/events/${evId}/results/through/${v.set.id}">Choose who goes through</a>, or paste them below in start order. Or, if everyone goes through, take them all from another run.</p>` : ''}
      <div class="flex flex-wrap items-end gap-3"><label class="f">Take them from<select name="from">${from.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select></label>
        <label class="f">Order<select name="order"><option value="start">Same start order</option><option value="reverse">Reversed</option></select></label>
        <button${waits ? '' : ' class="on"'}>Add them to ${esc(v.set.name)}</button></div>
      <p class="q">They keep their bibs. Set the start times afterwards: right-click a bib on the run sheet.</p></form>`;
  return `<div class="flex max-w-3xl flex-col gap-4">${runPicker()}
    ${from.length ? take : waits && !v.runs.length ? `<p class="text-muted">Who's in ${esc(v.set.name)} depends on the results before it, so it stays empty until then.</p>` : ''}
    <form id="pasteF" class="flex flex-col gap-3"><h2 class="part-title">Add to ${esc(v.set.name)}'s start list</h2>
      <p class="text-muted">${v.runs.length} boat${v.runs.length === 1 ? '' : 's'} in it now. Paste from Excel with a header row: <b>Bib, Name, Club, Class, Start</b> (and Run for a label such as Rerun). Bibs are optional: boats without one are numbered after the highest bib. Lines already in the list are skipped. A paddler racing two classes is two lines.</p>
      <label class="f">Start list<textarea id="pasteT" placeholder="Bib	Name	Club	Class	Start&#10;11	Aroha Ngata	Hutt	K1W	10:12"></textarea></label>
      <div><button class="on">Add</button></div></form>
    ${ev!.classes.length ? `<div class="text-sm"><span class="q">Classes:</span> ${ev!.classes.map((c) => `<span class="cl">${esc(c.name)}</span>`).join(' ')}</div>` : ''}
  </div>`;
}

// ---------- people (network mode) ----------

let crew: EventPeople | null = null;
let crewFor = '';
/** The officials' link just made: shown until the setup closes, as it can't be shown again. */
let freshLink: string | null = null;

async function loadCrew() {
  crewFor = evId;
  try { crew = await api().people(evId); } catch (e) { if (signedOut(e)) return; crew = null; note(errText(e), true); }
  render();
}

function peopleHtml(): string {
  if (crewFor !== evId) { crew = null; freshLink = null; void loadCrew(); }
  if (!crew) return '<div class="flex flex-col gap-2"><h3 class="font-semibold">People</h3><p class="q">Loading…</p></div>';
  const lead = crew.myRole === 'lead' || crew.operator;
  const leads = crew.people.filter((p) => p.role === 'lead').map((p) => p.name);
  const rows = crew.people.map((p) => {
    const you = p.personId === person?.id;
    const acts = lead && !you
      ? `<button data-crew="role" data-person="${p.personId}" data-role="${p.role === 'lead' ? 'official' : 'lead'}">Make ${p.role === 'lead' ? 'an official' : 'a lead'}</button><button data-crew="remove" data-person="${p.personId}" data-name="${esc(p.name)}">Take off</button>`
      : you && !(p.role === 'lead' && leads.length === 1) ? `<button data-crew="remove" data-person="${p.personId}" data-name="you">Leave this race</button>` : '';
    return `<li class="flex flex-wrap items-center gap-2 text-sm"><b>${esc(p.name)}</b>${you ? ' <span class="q">(you)</span>' : ''} <span class="q">${p.role}</span><span class="flex-1"></span>${acts}</li>`;
  }).join('');
  const link = !lead
    ? `<p class="q">Only the race's leads (${leads.map(esc).join(', ') || 'none'}) can add people.</p>`
    : `<div class="flex flex-col gap-2">
      <p class="q">Anyone signed in who opens the officials' link joins this race as an official, with the run sheet and everything on it: send it to the timing shed. Judges have their own link, in Penalties, that only lets them enter penalties.${crew.link ? ` There's a link now, made by ${esc(crew.link.madeBy)}${freshLink ? '' : '. It\'s only shown when it\'s made: make a new one to send it again (the old one then stops working)'}.` : ''}</p>
      ${freshLink ? `<div class="flex flex-wrap items-center gap-2"><input id="linkI" class="mono grow" readonly value="${esc(freshLink)}" aria-label="The officials' link"><button data-crew="copy" class="on">Copy</button></div><p class="q">Copy it now: it isn't shown again once you leave Setup.</p>` : ''}
      <div class="flex flex-wrap gap-2"><button data-crew="link"${crew.link ? '' : ' class="on"'}>${crew.link ? 'Make a new link' : 'Make an officials\' link'}</button>${crew.link ? '<button data-crew="unlink">Stop the link</button>' : ''}</div></div>`;
  return `<div class="flex flex-col gap-2"><h3 class="font-semibold">People</h3><ul class="flex flex-col gap-1">${rows}</ul>${link}</div>`;
}

async function crewAction(b: HTMLElement) {
  const what = b.dataset.crew, pid = b.dataset.person ?? '';
  /** Do it, then show the list as it is now; a refusal says why. */
  const run = async (f: () => Promise<unknown>): Promise<boolean> => {
    try {
      await f();
      await loadCrew();
      return true;
    } catch (e) {
      if (!signedOut(e)) note(errText(e), true);
      return false;
    }
  };
  if (what === 'copy') { void navigator.clipboard.writeText(freshLink ?? '').then(() => note('Link copied.')); return; }
  if (what === 'link' && crew?.link) {
    dialog('Make a new officials\' link?', '<p>The old link stops working. People who already joined stay on the race.</p>', 'Make a new link',
      () => run(async () => { freshLink = (await api().newLink(evId)).url; }));
  } else if (what === 'link') {
    void run(async () => { freshLink = (await api().newLink(evId)).url; });
  } else if (what === 'unlink') {
    void run(async () => { await api().removeLink(evId); freshLink = null; note('The officials\' link no longer works. People already on the race stay on it.'); });
  } else if (what === 'role') {
    void run(() => api().setRole(evId, pid, b.dataset.role as 'lead' | 'official'));
  } else if (what === 'remove' && pid === person?.id) {
    dialog('Leave this race?', '<p>You need the officials\' link to come back.</p>', 'Leave', async () => {
      try { await api().removePerson(evId, pid); location.hash = '#/'; return true; } catch (e) { if (!signedOut(e)) note(errText(e), true); return false; }
    });
  } else if (what === 'remove') {
    dialog(`Take ${b.dataset.name ?? 'them'} off this race?`, '<p>They can come back with the officials\' link, if it still works. Their changes and marks stay.</p>', 'Take off',
      () => run(() => api().removePerson(evId, pid)));
  }
}

/** Make the run shown live. If clocks disagree, say by how much first: it's a warning, not a block. */
async function makeLive() {
  const set = viewSet;
  const none = ev ? noPoint(ev) : [];
  const go = () => act([], (c) => c.setLive(evId, set, ev!.event.liveVersion));
  const apart = () => { const c = ev && checkClocks(raceUploaders(ev) ?? []); return c?.apart && !c.agree ? c.apart : null; };
  if (none.length) {
    dialog(`Make ${ev!.sets.find((x) => x.id === set)?.name ?? 'this run'} live without a ${none.join(' or ')}?`, `<p>This race has no ${none.join(' or ')} set up, so its boats can't be timed. Set up the timing points first, under Setup.</p>`, 'Make live anyway', go);
    return;
  }
  // They may have just synced them: look again before warning.
  if (apart()) await fetchUploaders();
  const a = apart();
  if (!a) { await go(); return; }
  const name = ev?.sets.find((x) => x.id === set)?.name ?? 'this run';
  dialog(`Make ${name} live with clocks ${clockSecs(a.ms)} apart?`,
    `<p><b>${esc(a.ahead.name)}</b>'s clock is ${clockSecs(a.ms)} ahead of <b>${esc(a.behind.name)}</b>'s. A run started on one and finished on the other will be out by that much.</p><p class="q">Sync the clocks first if you can. It takes up to a minute to show here.</p>`,
    'Make live anyway', go);
}

/** The ledger's uploaders again; keeps the list there was if it can't be read. */
async function fetchUploaders() {
  try {
    const l = await (await fetch('/v1/info/uploaders')).json() as unknown;
    if (Array.isArray(l)) uploaders = l as ReadableUploader[];
  } catch { /* keep the last ones */ }
}

async function loadUploaders() {
  uploaders = [];
  try { uploaders = await (await fetch('/v1/info/uploaders')).json() as ReadableUploader[]; if (!Array.isArray(uploaders)) uploaders = []; } catch { uploaders = []; }
  render();
  refreshStatus();
}

// ---------- timing points: a site's setup, fire to identify, your uploaders first ----------

/** Sites in the ledger with their saved setups (null until fetched). */
let sites: ReadableSite[] | null = null;
async function loadSites(andRender = true) {
  sites = [];
  try { const r = await fetch('/v1/info/sites'); if (r.ok) sites = await r.json() as ReadableSite[]; } catch { /* none offered */ }
  if (!Array.isArray(sites)) sites = [];
  if (andRender) render();
}

type PointRole = 'start' | 'split' | 'finish';
type Chan = { uploaderId: string; channel: string };
const ROLE_NAME: Record<PointRole, string> = { start: 'Start', split: 'Split', finish: 'Finish' };
/**
 * What each channel of a timing point is, in priority order, whatever the device: main (a beam, a
 * phone's line…), backup (a second sensor), manual (a push button, a tap…).
 */
const KIND_LABEL = ['Main', 'Backup', 'Manual'];
const KIND_HINT = ['A beam, a phone\'s line or any sensor: the time used first', 'A second sensor, used if the main one misses', 'A push button or a tap, used if both miss'];
const MAX_CHANNELS = 3;
/** A channel ticks off if it fired this recently. */
const CHECK_MS = 3 * 3600_000;
/** Listening for a channel to fire stops after this long with nothing new. */
const LISTEN_MS = 120_000;

/** The timing point being added or edited in the side panel (null: nothing chosen yet). */
interface Draft {
  pointId: string | null; role: PointRole; name: string; channels: Chan[];
  /** Asked for another channel: listen, and show the free ones, again. */
  more: boolean;
  /** A split: the timing point it comes after (null: where a new split goes, before the finish). */
  after: string | null;
}
/** After a channel is caught, listen this much longer only: a backup firing with it is filled in too. */
const WITH_MS = 3000;
let td: Draft | null = null;
/** Listening for fires (to fill the draft) until this time. */
let armedUntil = 0;
/** When each uploader's channel last fired: `${uploaderId}|${channel}` → ISO time. */
const lastFired = new Map<string, string>();
/** The race and seq the fired poll is following. */
let firedFor = '';
let firedSeq: string | null = null;
let firedTimer: number | undefined;
/** Channels each uploader has sent on lately, from the ledger (missing: not asked yet). */
const chanCache = new Map<string, string[]>();
/** Uploaders found with "Find another uploader", shown as cards too. */
const extraUps = new Set<string>();
let finding = false;
let findText = '';
/** The uploader card whose "Other…" box is open. */
let otherFor: string | null = null;

const ck = (c: Chan) => `${c.uploaderId}|${c.channel}`;
const upName = (id: string) => uploaders?.find((u) => u.id === id)?.name ?? `${id.slice(0, 8)}…`;
const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
const pointOf = (c: Chan) => ev?.points.find((p) => p.channels.some((x) => ck(x) === ck(c)));
const freshFire = (c: Chan) => { const t = lastFired.get(ck(c)); return !!t && Date.now() - Date.parse(t) < CHECK_MS; };
const clockOf = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour12: false, ...(ev?.event.timeZone ? { timeZone: ev.event.timeZone } : {}) });

function defaultName(role: PointRole, except: string | null = null): string {
  const same = (ev?.points ?? []).filter((p) => p.role === role && p.id !== except).length;
  return role === 'split' ? `Split ${same + 1}` : same ? `${ROLE_NAME[role]} ${same + 1}` : ROLE_NAME[role];
}
/** What to add next: a start, then a finish, then splits. */
const nextRole = (): PointRole => (!ev?.points.some((p) => p.role === 'start') ? 'start' : !ev.points.some((p) => p.role === 'finish') ? 'finish' : 'split');
function startAdd(role: PointRole) {
  const keep = td && !td.pointId ? td.channels : [];
  const named = td && !td.pointId && td.name !== defaultName(td.role) ? td.name : defaultName(role);
  td = { pointId: null, role, name: named, channels: keep, more: false, after: null };
  arm();
}
function arm() { armedUntil = Date.now() + LISTEN_MS; }
const armed = () => !!td && Date.now() < armedUntil;

/** The uploaders shown as cards (and listened to): this race's and found ones, then those that are on: yours, the site's, or in local mode any. The rest are under Find another uploader. */
function cardUploaders(): ReadableUploader[] {
  const all = uploaders ?? [];
  const inRace = new Set((ev?.points ?? []).flatMap((p) => p.channels.map((c) => c.uploaderId)));
  for (const c of td?.channels ?? []) inRace.add(c.uploaderId);
  const siteId = ev?.event.siteId;
  const show = all.filter((u) => u.kind !== 'manual' && (inRace.has(u.id) || extraUps.has(u.id) || (u.online && (u.yours || mode !== 'network' || (siteId && u.siteIds.includes(siteId))))));
  const rank = (u: ReadableUploader) => (inRace.has(u.id) ? 0 : u.yours ? 1 : extraUps.has(u.id) ? 2 : 3);
  return show.sort((a, b) => rank(a) - rank(b) || natural(a.name, b.name));
}

function channelsOf(u: ReadableUploader): string[] {
  if (!chanCache.has(u.id)) { chanCache.set(u.id, []); void loadChannels(u.id); }
  const set = new Set(chanCache.get(u.id));
  for (const p of ev?.points ?? []) for (const c of p.channels) if (c.uploaderId === u.id) set.add(c.channel);
  for (const s of sites ?? []) for (const cfg of s.configs) for (const col of cfg.columns) for (const c of col.channels) if (c.uploaderId === u.id) set.add(c.channel);
  for (const c of td?.channels ?? []) if (c.uploaderId === u.id) set.add(c.channel);
  for (const k of lastFired.keys()) { const [id, ch] = k.split('|'); if (id === u.id && ch) set.add(ch); }
  set.delete('TEST');
  return [...set].sort(natural);
}
async function loadChannels(id: string) {
  try {
    const r = await fetch(`/v1/info/uploaders/${id}/channels`);
    if (r.ok) chanCache.set(id, ((await r.json()) as UploaderChannels).channels.map((c) => c.channel));
  } catch { /* offered once it fires */ }
  renderTiming();
}

/** Follow what fires while Setup is open: ticks the race's channels, and fills the draft while listening. */
function followFired() {
  if (firedFor !== evId) {
    firedFor = evId; firedSeq = null; lastFired.clear(); td = null; armedUntil = 0; extraUps.clear(); chanCache.clear(); finding = false; otherFor = null;
    const id = evId;
    void fetch(`/v1/events/${id}/points/fired`).then((r) => (r.ok ? r.json() : [])).then((list: { uploaderId: string; channel: string; lastAt: string }[]) => {
      if (firedFor !== id) return;
      for (const f of list) if (!lastFired.has(ck(f))) lastFired.set(ck(f), f.lastAt);
      renderTiming();
    }).catch(() => undefined);
  }
  if (firedTimer !== undefined) return;
  const tick = async () => {
    firedTimer = undefined;
    // Closed: start afresh next time, rather than catching up on what fired meanwhile.
    if (!showSetup || !ev || firedFor !== evId) { firedSeq = null; return; }
    try {
      const r = await (await backgroundFetch(`/v1/info/fired${firedSeq ? `?after=${firedSeq}` : ''}`)).json() as FiredResponse;
      if (firedSeq !== null && r.fired.length) onFired(r.fired);
      firedSeq = r.lastSeq;
    } catch { /* try again next time */ }
    if (td && armedUntil && Date.now() >= armedUntil) { armedUntil = 0; renderTiming(); }
    firedTimer = window.setTimeout(() => void tick(), document.hidden ? 5000 : 1200);
  };
  firedTimer = window.setTimeout(() => void tick(), 300);
}

function onFired(fired: FiredResponse['fired']) {
  let changed = false;
  const shown = new Set(cardUploaders().map((u) => u.id));
  const added: string[] = [];
  for (const f of fired) {
    if (f.channel === 'TEST') continue;
    lastFired.set(ck(f), f.receivedAt);
    if (shown.has(f.uploaderId)) changed = true;
    const used = pointOf(f);
    if (used && used.id !== td?.pointId) continue;
    if (!armed() || !shown.has(f.uploaderId) || !td) continue;
    if (td.channels.some((c) => ck(c) === ck(f)) || td.channels.length >= MAX_CHANNELS) continue;
    td.channels.push({ uploaderId: f.uploaderId, channel: f.channel });
    added.push(`${KIND_LABEL[td.channels.length - 1]}: ${upName(f.uploaderId)} ${f.channel}`);
    td.more = false;
    armedUntil = Date.now() + WITH_MS;
  }
  if (added.length) note(`Got it. ${added.join('; ')}.`);
  if (changed) renderTiming();
}

/** Redraw just the timing section, keeping the focus and the caret where they were. */
function renderTiming() {
  const nav = document.querySelector('.snav');
  if (nav && ev) nav.outerHTML = setupNav(view());
  const el = document.getElementById('timing');
  if (!el || !ev) return;
  const a = document.activeElement as HTMLInputElement | null;
  const id = a?.id && el.contains(a) ? a.id : null;
  const caret = id ? [a!.selectionStart, a!.selectionEnd] as const : null;
  const typed = typedIn(el);
  el.outerHTML = timingSetup();
  putBack(typed);
  if (id) {
    const b = document.getElementById(id) as HTMLInputElement | null;
    b?.focus();
    if (b && caret && caret[0] !== null) try { b.setSelectionRange(caret[0], caret[1]); } catch { /* not a text box */ }
  }
}

function tchip(c: Chan, i: number, opts: { fired?: boolean; remove?: boolean } = {}): string {
  const k = Math.min(i, 2);
  const fired = opts.fired ?? freshFire(c);
  return `<span class="tchip${fired ? '' : ' wait'}" title="${esc(KIND_HINT[k]!)}. ${esc(upName(c.uploaderId))}">${KIND_LABEL[k]} <b class="mono">${esc(c.channel)}</b>${opts.remove ? '' : fired ? '<span class="ok" aria-label="fired">✓</span>' : '<span class="nf">not fired yet</span>'}${opts.remove ? `<button type="button" class="x" data-td-rm="${esc(ck(c))}" aria-label="Take ${esc(c.channel)} off">×</button>` : ''}</span>`;
}

function timingSetup(): string {
  if (!ev) return '';
  followFired();
  const e = ev.event;
  const pts = ev.points;
  const sub = e.siteName
    ? `${esc(e.siteName)}${e.configName ? `, using its “${esc(e.configName)}” setup (version ${e.configVersion})` : ''}`
    : pts.length ? 'Set up by hand' : '';
  const all = pts.flatMap((p) => p.channels.map((c) => ({ c, p })));
  const done = all.filter((x) => freshFire(x.c));
  const left = all.filter((x) => !freshFire(x.c));
  const bar = !all.length ? '' : left.length
    ? `<div class="tbar"><b class="mono">${done.length}/${all.length}</b><span>channels have fired. Still to check: ${left.map((x) => `${esc(x.p.name)} ${esc(x.c.channel)}`).join(', ')}. Make each one fire and it ticks off here.</span></div>`
    : `<div class="tbar ok"><b class="mono">${all.length}/${all.length}</b><span>Every channel has fired in the last three hours.</span></div>`;
  const rows = pts.map((p) => {
    const last = p.channels.map((c) => lastFired.get(ck(c))).filter((t): t is string => !!t).sort().at(-1);
    const ups = [...new Set(p.channels.map((c) => upName(c.uploaderId)))].map(esc).join(' + ');
    const editing = td?.pointId === p.id;
    const roleTag = p.role === 'split' || !p.name.toLowerCase().startsWith(p.role) ? `<span class="q">${ROLE_NAME[p.role]}</span>` : '';
    return `<li class="trow${editing ? ' editing' : ''}"><span class="tmark ${p.role === 'split' ? 'ci' : 'sq'}" aria-hidden="true"></span>
      <div class="tname"><b>${esc(p.name)}</b>${roleTag}</div>
      <div class="tchs"><div class="flex flex-wrap gap-2">${p.channels.map((c, i) => tchip(c, i)).join('') || '<span class="q">No channels yet</span>'}</div>
        ${p.channels.length ? `<div class="q">${ups}${last ? ` · last fired ${clockOf(last)}` : ''}</div>` : ''}</div>
      <button type="button" class="tedit" data-td-edit="${p.id}" aria-pressed="${editing}" aria-label="${editing ? 'Stop editing' : 'Edit'} ${esc(p.name)}">${editing ? 'Editing' : 'Edit'}</button></li>`;
  }).join('');
  const setups = (sites ?? []).filter((s) => s.configs.length);
  const fromSite = pts.length ? '' : sites === null ? '<p class="q">Looking for sites in the ledger…</p>' : setups.length
    ? `<form id="siteF" class="panel flex flex-col gap-3"><b>Use a site's setup</b><div class="flex flex-wrap items-end gap-3"><select id="siteSel" class="grow" aria-label="Site's setup">${setups.map((s) => `<optgroup label="${esc(s.name)}">${s.configs.map((c) => `<option value="${s.id}|${c.id}"${e.siteId === s.id && e.configId === c.id ? ' selected' : ''}>${esc(s.name)} · ${esc(c.name)}</option>`).join('')}</optgroup>`).join('')}</select><button class="on">Use it</button></div><p class="q">Brings the start, splits and finish with their uploaders and channels, as saved under Sites. Or add them one at a time.</p></form>`
    : '<p class="q">No site has a saved setup yet. Add the timing points one at a time.</p>';
  const list = pts.length
    ? `${bar}<ol class="tlist">${rows}</ol><p class="q">In the order boats reach them. If the main channel misses a boat, the backup's time is used, then the manual one.</p>`
    : `<p class="q">No timing points yet: a start and a finish, and any splits between them.</p>${fromSite}`;
  return `<section id="timing" class="tgrid" aria-label="Timing points">
    <div class="flex min-w-0 flex-col gap-4">
      <div class="flex flex-wrap items-end gap-4"><div class="flex min-w-[260px] flex-1 flex-col gap-1"><h2 class="part-title">Timing points</h2>${sub ? `<p class="text-muted">${sub}</p>` : ''}</div>${td ? '' : `${pts.length ? '<button type="button" data-td-save title="Keep these timing points for the next race at this place">Save as a site\'s setup</button>' : ''}<button type="button" class="on" data-td-add>Add a timing point</button>`}</div>
      ${clocksHtml(ev)}${list}
    </div>
    <aside class="flex min-w-0 flex-col gap-4">${panel()}${!td || !td.channels.length || td.more ? cards(!!td) : ''}</aside>
  </section>`;
}

/** Where a split goes when it comes after a timing point: between it and the next one. */
function positionAfter(afterId: string, selfId: string | null): number | null {
  const pts = [...(ev?.points ?? [])].filter((p) => p.id !== selfId).sort((a, b) => a.position - b.position);
  const i = pts.findIndex((p) => p.id === afterId);
  if (i < 0) return null;
  const a = pts[i]!, b = pts[i + 1];
  return b ? (a.position + b.position) / 2 : a.position + 1;
}
/** The timing point a split comes after now (editing), or would by default (adding: before the first finish). */
function afterNow(selfId: string | null): string | null {
  const pts = [...(ev?.points ?? [])].sort((a, b) => a.position - b.position);
  if (selfId) { const i = pts.findIndex((p) => p.id === selfId); return i > 0 ? pts[i - 1]!.id : null; }
  const f = pts.findIndex((p) => p.role === 'finish');
  return (f < 0 ? pts.at(-1) : pts[f - 1])?.id ?? null;
}

function panel(): string {
  const editing = td?.pointId ? ev?.points.find((p) => p.id === td!.pointId) : undefined;
  if (td?.pointId && !editing) td = null;
  if (!td) return '';
  const has = (r: PointRole) => !!ev?.points.some((p) => p.role === r && p.id !== td?.pointId);
  const tabs = (['start', 'split', 'finish'] as PointRole[]).map((r) => {
    const set = !editing && r !== 'split' && has(r);
    return `<button type="button" class="seg${td?.role === r ? ' cur' : ''}" data-td-role="${r}" aria-pressed="${td?.role === r}"${set ? ' title="This race has one already: add another only if you need it"' : ''}>${ROLE_NAME[r]}${set ? ' <span class="set">(set)</span>' : ''}</button>`;
  }).join('');
  const head = `<div class="flex items-center justify-between gap-3"><h3 class="font-display text-xl font-bold">${editing ? `Edit ${esc(editing.name)}` : 'Add a timing point'}</h3><button type="button" data-td-cancel>Cancel</button></div>`;
  const full = td.channels.length >= MAX_CHANNELS;
  const listening = !full && (!td.channels.length || td.more);
  const listen = !listening ? ''
    : armed()
      ? `<div class="tlisten" role="status"><span class="pulse" aria-hidden="true"></span><b>${td.channels.length ? `Make its ${KIND_LABEL[td.channels.length]!.toLowerCase()} channel fire` : 'Break the beam, press the button or cross the phone\'s line'}</b><span class="q">Listening to every uploader below. If a backup fires with it, both are filled in.</span></div>`
      : `<div class="tlisten off"><b>Not listening</b><span class="q">Nothing is picked up until you ask.</span><button type="button" data-td-listen>Listen for a channel</button></div>`;
  const chans = td.channels.length
    ? `<div class="flex flex-col gap-2"><span class="lab">Channels</span>${td.channels.map((c, i) => `<div class="tdch"><div class="flex min-w-0 flex-1 flex-col gap-0.5"><span class="text-xs text-muted">${KIND_LABEL[Math.min(i, 2)]}</span><b class="truncate">${esc(upName(c.uploaderId))} <span class="mono">${esc(c.channel)}</span></b></div>${i > 0 ? `<button type="button" data-td-main="${esc(ck(c))}">Make main</button>` : ''}<button type="button" class="x" data-td-rm="${esc(ck(c))}" aria-label="Take ${esc(c.channel)} off">×</button></div>`).join('')}
      ${!full && !td.more ? '<button type="button" data-td-more>Add another channel</button>' : ''}</div>`
    : '';
  const changed = !!editing && (td.name.trim() !== editing.name || td.role !== editing.role || JSON.stringify(td.channels) !== JSON.stringify(editing.channels) || (td.role === 'split' && td.after !== afterNow(editing.id)));
  const after = td.role === 'split' ? (() => {
    const cur = td.after ?? afterNow(td.pointId);
    const opts = [...(ev?.points ?? [])].sort((a, b) => a.position - b.position).filter((p) => p.id !== td!.pointId && p.role !== 'finish');
    return opts.length ? `<div role="group" aria-label="Comes after" class="flex flex-col gap-2"><span class="lab">Comes after</span><div class="flex flex-wrap gap-2">${opts.map((p) => `<button type="button" class="seg${p.id === cur ? ' cur' : ''}" data-td-after="${p.id}" aria-pressed="${p.id === cur}">${esc(p.name)}</button>`).join('')}</div></div>` : '';
  })() : '';
  const at = editing ? ev!.points.findIndex((p) => p.id === editing.id) : -1;
  const order = editing && td.role !== 'split' && ev!.points.length > 1
    ? `<div class="flex flex-wrap gap-2"><button type="button" data-td-move="-1"${at > 0 ? '' : ' disabled'} title="Boats reach it sooner">↑ Earlier</button><button type="button" data-td-move="1"${at < ev!.points.length - 1 ? '' : ' disabled'} title="Boats reach it later">↓ Later</button></div>` : '';
  const save = editing
    ? `<button class="on big"${changed ? '' : ' disabled'}>Save ${esc(td.name.trim() || editing.name)}</button><button type="button" class="danger" data-td-remove title="Not while a boat has a time here">Remove this timing point</button>`
    : `<button class="on big"${td.channels.length ? '' : ' disabled'}>Add ${esc(td.name.trim() || defaultName(td.role))}</button>`;
  return `<form id="tdF" class="panel tpanel flex flex-col gap-4" aria-label="${editing ? `Edit ${esc(editing.name)}` : 'Add a timing point'}">${head}<div class="segs" role="group" aria-label="What it times">${tabs}</div>${listen}${chans}
    <label class="f">Name<input id="tdName" maxlength="40" value="${esc(td.name)}" placeholder="${esc(defaultName(td.role, td.pointId))}" autocomplete="off"></label>${after}${order}${save}</form>`;
}

function cards(adding: boolean): string {
  const ups = cardUploaders();
  const cell = (u: ReadableUploader, ch: string) => {
    const c = { uploaderId: u.id, channel: ch };
    const mine = td?.channels.some((x) => ck(x) === ck(c));
    const p = pointOf(c);
    const elsewhere = p && p.id !== td?.pointId;
    const label = mine ? (td?.pointId ? esc(td.name.trim() || 'This one') : 'Adding') : p ? esc(p.name) : 'Free';
    return `<button type="button" class="chc ${mine ? 'sel' : elsewhere ? 'used' : p ? 'used' : 'free'}" data-td-pick="${esc(ck(c))}"${elsewhere ? ` disabled title="${esc(p!.name)}'s"` : ''}><span class="mono">${esc(ch)}</span><span class="truncate">${label}</span></button>`;
  };
  const card = (u: ReadableUploader) => {
    const chs = channelsOf(u);
    const other = otherFor === u.id
      ? `<form class="chc other" data-td-other="${u.id}"><input id="tdOther" maxlength="8" placeholder="C9" aria-label="Channel" autocomplete="off"></form>`
      : `<button type="button" class="chc add" data-td-otherb="${u.id}"><span class="mono">+</span><span>Other…</span></button>`;
    return `<div class="panel flex flex-col gap-3"><div class="flex items-center justify-between gap-2"><b class="truncate" title="${esc(u.device ?? '')}">${esc(u.name)}</b><span class="flex items-center gap-2 text-sm ${u.online ? 'text-success' : 'text-subtle'}"><span class="dot" style="background:${u.online ? 'var(--ap-success)' : 'var(--ap-ink-subtle)'}"></span>${u.online ? 'Online' : 'Offline'}</span></div>
      ${u.online && u.deviceConnected === false ? '<p class="text-sm text-amber">Can\'t reach its device. Check it\'s on and connected.</p>' : u.online && u.clockOffsetMs !== null ? `<p class="q">Clock ${clockWords(u.clockOffsetMs)}</p>` : ''}
      ${chs.length ? '' : '<p class="q">No channels sent yet. Make it fire, or type one.</p>'}
      <div class="grid grid-cols-3 gap-2">${chs.map((ch) => cell(u, ch)).join('')}${other}</div>${!td && ev?.points.some((p) => p.channels.some((c) => c.uploaderId === u.id)) ? `<button type="button" class="w-full" data-td-drop="${u.id}">Remove from this race</button>` : ''}</div>`;
  };
  const f = findText.trim().toLowerCase();
  const shown = new Set(ups.map((u) => u.id));
  const found = finding ? (uploaders ?? []).filter((u) => u.kind !== 'manual' && !shown.has(u.id) && (!f || `${u.name} ${u.device ?? ''} ${u.description ?? ''}`.toLowerCase().includes(f)))
    .sort((a, b) => (b.lastImpulseAt ?? '').localeCompare(a.lastImpulseAt ?? '')).slice(0, 12) : [];
  const find = finding
    ? `<div class="panel flex flex-col gap-2"><input id="tdFind" placeholder="Name or device" value="${esc(findText)}" aria-label="Find an uploader" autocomplete="off"><div id="tdFound" class="flex flex-col gap-2">${foundList(found)}</div><button type="button" data-td-find>Close</button></div>`
    : `<button type="button" class="w-full" data-td-find>Find another uploader</button>${mode === 'network' ? '<button type="button" class="w-full" data-td-pair title="Type in the pairing code a new uploader is showing">Add an uploader</button>' : ''}`;
  const none = uploaders !== null && !uploaders.length ? `<p class="q">${esc(info?.ledger.problem ?? (mode === 'network' ? 'No uploaders yet. Start one beside its device, then add it with the code it shows.' : 'No uploaders yet. Start one on this network and it appears here.'))}</p>` : '';
  return `${ups.length ? `<h3 class="font-display text-xl font-bold">${adding ? 'Or pick a free channel' : 'Uploaders'}</h3>` : ''}${ups.map(card).join('')}${none}${find}`;
}
const foundList = (found: ReadableUploader[]) => found.map((u) => `<button type="button" class="found" data-td-found="${u.id}"><b>${esc(u.name)}</b>${u.device ? ` <span class="q">${esc(u.device)}</span>` : ''}${u.online ? ' <span class="text-sm text-success">● online</span>' : ''}</button>`).join('') || '<p class="q">None found.</p>';

async function saveDraft() {
  if (!td || !ev) return;
  const d = td;
  const name = d.name.trim() || defaultName(d.role, d.pointId);
  const moveTo = d.role === 'split' && d.after && d.after !== afterNow(d.pointId) ? positionAfter(d.after, d.pointId) : null;
  if (!d.pointId) {
    const ok = await act([], async (c) => {
      const made = await c.addPoint(evId, { name, role: d.role, channels: d.channels });
      if (moveTo !== null) await c.changePoint(made.id, { field: 'position', value: moveTo, version: made.version });
    }, `${name} added.`);
    if (ok) { td = null; armedUntil = 0; render(); }
    return;
  }
  const p = ev.points.find((x) => x.id === d.pointId);
  if (!p) return;
  const ok = await act([], async (c) => {
    let v = p.version;
    if (name !== p.name) v = (await c.changePoint(p.id, { field: 'name', value: name, version: v })).version;
    if (d.role !== p.role) v = (await c.changePoint(p.id, { field: 'role', value: d.role, version: v })).version;
    if (JSON.stringify(d.channels) !== JSON.stringify(p.channels)) v = (await c.changePoint(p.id, { field: 'channels', value: d.channels, version: v })).version;
    if (moveTo !== null) await c.changePoint(p.id, { field: 'position', value: moveTo, version: v });
  }, `${name} saved.`);
  if (ok) { td = null; armedUntil = 0; render(); }
}

/** Take an uploader off every timing point of the race. The race keeps its timing points and the times already on it. */
function dropUploader(id: string) {
  const used = (ev?.points ?? []).filter((p) => p.channels.some((c) => c.uploaderId === id));
  if (!used.length) return;
  const list = (l: string[]) => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} and ${l.at(-1)}`);
  const bare = used.filter((p) => p.channels.every((c) => c.uploaderId === id)).map((p) => p.name);
  const name = upName(id);
  dialog(`Remove ${name} from this race?`, `<p>${esc(name)} is used for ${esc(list(used.map((p) => p.name)))}. New times from it won't go on this race's boats. Times already there stay.</p>
    ${bare.length ? `<p><b>${esc(list(bare))} will have no uploader</b> until you choose another.</p>` : ''}`, 'Remove from this race', async () => {
    const ok = await act([], async (c) => {
      for (const p of used) await c.changePoint(p.id, { field: 'channels', value: p.channels.filter((x) => x.uploaderId !== id), version: p.version });
    }, `${name} removed from this race.${bare.length ? ` Choose another uploader for ${list(bare)}.` : ''}`);
    if (ok) { extraUps.delete(id); render(); }
  });
}

/** Clicks in the timing section. True if it was one. */
function timingClick(btn: HTMLElement): boolean {
  const d = btn.dataset;
  if (d.tdRole) {
    const role = d.tdRole as PointRole;
    if (td?.pointId) { td.role = role; arm(); } else startAdd(role);
  } else if (btn.hasAttribute('data-td-add')) startAdd(nextRole());
  else if (btn.hasAttribute('data-td-cancel')) { td = null; armedUntil = 0; }
  else if (btn.hasAttribute('data-td-more') && td) { td.more = true; arm(); }
  else if (d.tdMain && td) { const c = td.channels.find((x) => ck(x) === d.tdMain); if (c) td.channels = [c, ...td.channels.filter((x) => x !== c)]; }
  else if (d.tdAfter && td) td.after = d.tdAfter;
  else if (btn.hasAttribute('data-td-listen')) arm();
  else if (d.tdEdit) {
    const p = ev?.points.find((x) => x.id === d.tdEdit);
    if (!p) return true;
    td = td?.pointId === p.id ? null : { pointId: p.id, role: p.role, name: p.name, channels: p.channels.map((c) => ({ ...c })), more: false, after: afterNow(p.id) };
    if (td) arm(); else armedUntil = 0;
  } else if (d.tdRm && td) { td.channels = td.channels.filter((c) => ck(c) !== d.tdRm); arm(); }
  else if (d.tdPick) {
    const [uploaderId, channel] = d.tdPick.split('|') as [string, string];
    if (!td) startAdd(nextRole());
    const t = td!;
    if (t.channels.some((c) => c.uploaderId === uploaderId && c.channel === channel)) t.channels = t.channels.filter((c) => !(c.uploaderId === uploaderId && c.channel === channel));
    else if (t.channels.length >= MAX_CHANNELS) { note('A timing point has at most three channels: main, backup and manual. Take one off first.', true); return true; }
    else { t.channels.push({ uploaderId, channel }); t.more = false; }
    arm();
  } else if (d.tdOtherb) { otherFor = d.tdOtherb; renderTiming(); document.getElementById('tdOther')?.focus(); return true; }
  else if (btn.hasAttribute('data-td-find')) { finding = !finding; findText = ''; renderTiming(); if (finding) document.getElementById('tdFind')?.focus(); return true; }
  else if (btn.hasAttribute('data-td-save')) { if (ev) void uploadersUi.saveSetup(ev); return true; }
  else if (btn.hasAttribute('data-td-pair')) {
    uploadersUi.add(async (u) => {
      await fetchUploaders();
      if (uploaders?.some((x) => x.id === u.id)) { extraUps.add(u.id); note(`${u.name} added. Make it fire to choose its channels.`); }
      else note(`${u.name} added, but this app's key can't read it yet. An operator can add it to the key under Connected apps in the ledger.`, true);
      if (td || showSetup) renderTiming();
    });
    return true;
  } else if (d.tdFound) { extraUps.add(d.tdFound); finding = false; findText = ''; }
  else if (d.tdMove && td?.pointId && ev) {
    // Between its new neighbours, in the order boats reach them.
    const pts = ev.points;
    const i = pts.findIndex((p) => p.id === td!.pointId);
    const j = i + Number(d.tdMove);
    const p = pts[i];
    if (!p || j < 0 || j >= pts.length) return true;
    const a = pts[j]!, b = pts[j + Number(d.tdMove)];
    const position = b ? (a.position + b.position) / 2 : a.position + Number(d.tdMove);
    void act([], (c) => c.changePoint(p.id, { field: 'position', value: position, version: p.version }), `${p.name} moved ${Number(d.tdMove) < 0 ? 'earlier' : 'later'}.`).then(() => renderTiming());
    return true;
  } else if (d.tdDrop) { dropUploader(d.tdDrop); return true;
  } else if (btn.hasAttribute('data-td-remove')) {
    const p = td?.pointId ? ev?.points.find((x) => x.id === td!.pointId) : undefined;
    if (p) void act([], (c) => c.removePoint(p.id, p.version), `${p.name} removed.`).then((ok) => { if (ok) { td = null; render(); } });
    return true;
  } else return false;
  renderTiming();
  return true;
}

/** Typing in the timing section. True if it was there. */
function timingInput(t: HTMLInputElement): boolean {
  if (t.id === 'tdName' && td) {
    td.name = t.value;
    // Only the Add button's label changes: keep typing undisturbed.
    const b = document.querySelector<HTMLButtonElement>('#tdF button.on.big');
    if (b && !td.pointId) b.textContent = `Add ${t.value.trim() || defaultName(td.role)}`;
    if (b && td.pointId) {
      const p = ev?.points.find((x) => x.id === td!.pointId);
      b.textContent = `Save ${t.value.trim() || p?.name || ''}`;
      b.disabled = !!p && t.value.trim() === p.name && td.role === p.role && JSON.stringify(td.channels) === JSON.stringify(p.channels) && (td.role !== 'split' || td.after === afterNow(p.id));
    }
    return true;
  }
  if (t.id === 'tdFind') {
    findText = t.value;
    const f = findText.trim().toLowerCase();
    const shown = new Set(cardUploaders().map((u) => u.id));
    const found = (uploaders ?? []).filter((u) => u.kind !== 'manual' && !shown.has(u.id) && (!f || `${u.name} ${u.device ?? ''} ${u.description ?? ''}`.toLowerCase().includes(f)))
      .sort((a, b) => (b.lastImpulseAt ?? '').localeCompare(a.lastImpulseAt ?? '')).slice(0, 12);
    const box = document.getElementById('tdFound');
    if (box) box.innerHTML = foundList(found);
    return true;
  }
  return false;
}

/** Forms in the timing section. True if it was one. */
function timingSubmit(f: HTMLFormElement): boolean {
  if (f.id === 'tdF') { void saveDraft(); return true; }
  if (f.dataset.tdOther) {
    const ch = typedChannel(($('tdOther') as HTMLInputElement).value);
    const uploaderId = f.dataset.tdOther;
    otherFor = null;
    if (ch && /^[A-Z0-9_-]{1,8}$/.test(ch)) {
      chanCache.set(uploaderId, [...(chanCache.get(uploaderId) ?? []), ch]);
      if (!td) startAdd(nextRole());
      if (td!.channels.length < MAX_CHANNELS && !td!.channels.some((c) => c.uploaderId === uploaderId && c.channel === ch) && !pointOf({ uploaderId, channel: ch })) td!.channels.push({ uploaderId, channel: ch });
      arm();
    } else if (ch) note('A channel is up to 8 letters and numbers, such as C4.', true);
    renderTiming();
    return true;
  }
  return false;
}

// ---------- menus, the gate popover and dialogs ----------

function closeAll() {
  $('menu').hidden = true;
  $('pop').hidden = true;
}

function menuAt(x: number, y: number, items: ([string, () => void] | '-')[]) {
  const m = $('menu');
  m.innerHTML = items.map((it, i) => (it === '-' ? '<hr>' : `<button data-i="${i}">${esc(it[0])}</button>`)).join('');
  m.hidden = false;
  m.style.left = `${Math.min(x, innerWidth - m.offsetWidth - 8)}px`;
  m.style.top = `${Math.min(y, innerHeight - m.offsetHeight - 8)}px`;
  m.onclick = (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('button[data-i]');
    if (!b) return;
    closeAll();
    (items[Number(b.dataset.i)] as [string, () => void])[1]();
  };
  (m.querySelector('button') as HTMLElement | null)?.focus();
}

/** A form in the dialog; `ok` returns false to keep it open. */
function dialog(title: string, body: string, okLabel: string, ok: (f: HTMLFormElement) => Promise<boolean | void>) {
  const d = $<HTMLDialogElement>('dlg'), f = $<HTMLFormElement>('dlgF');
  if (d.open) d.close();
  f.innerHTML = `<h2>${esc(title)}</h2><div class="flex flex-col gap-3">${body}</div><div class="mt-4 flex justify-end gap-2">${okLabel
    ? `<button value="cancel" formnovalidate>Cancel</button><button value="ok" class="on">${esc(okLabel)}</button>`
    : '<button value="cancel" formnovalidate class="on">Close</button>'}</div>`;
  f.onsubmit = async (e) => {
    const sub = (e as SubmitEvent).submitter as HTMLButtonElement | null;
    if (sub?.value !== 'ok') return;
    e.preventDefault();
    if ((await ok(f)) !== false) d.close();
  };
  // Enter in a box is the main button (the browser would press the first one, Cancel); nothing while it's disabled.
  f.onkeydown = (e) => {
    if (e.key !== 'Enter' || (e.target as HTMLElement).tagName !== 'INPUT') return;
    e.preventDefault();
    f.querySelector<HTMLButtonElement>('button[value=ok]')?.click();
  };
  d.showModal();
  (f.querySelector<HTMLElement>('input,select,textarea') ?? (okLabel ? null : f.querySelector<HTMLElement>('button[value=cancel]')))?.focus();
}
const val = (f: HTMLFormElement, name: string) => (f.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement).value.trim();

function gatePop(target: HTMLElement, v: View, r: Run, gate: number) {
  const g = v.gate(r.id, gate), my = v.myMark(r.id, gate);
  const p = $('pop');
  const cur = (crowd() ? my?.value : g?.value) ?? null;
  p.innerHTML = `<div class="mb-2 text-sm"><b>Gate ${gate}</b> · bib ${esc(r.bib)} <span class="q">${esc(votesText(g))}</span></div>
    <div class="flex gap-2">${([0, 2, 50] as const).map((x) => `<button class="pv ${x === 2 ? 't' : x === 50 ? 'm' : ''}${cur === x ? ' cur' : ''}" data-v="${x}">${x}</button>`).join('')}</div>
    ${cur !== null ? `<button class="mt-2 w-full" data-v="null">${crowd() ? 'Take back my mark' : 'Empty this gate'}</button>` : ''}
    ${crowd() ? '<p class="q mt-2" style="max-width:240px">Saved as your mark, entered in the timing shed. It counts like any judge\'s: the majority decides. To decide the gate yourself, use the Judging tab.</p>' : ''}`;
  p.hidden = false;
  const b = target.getBoundingClientRect();
  p.style.left = `${Math.min(b.left, innerWidth - p.offsetWidth - 8)}px`;
  p.style.top = `${b.bottom + 6 + p.offsetHeight > innerHeight ? b.top - p.offsetHeight - 6 : b.bottom + 6}px`;
  p.onclick = (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-v]');
    if (!t) return;
    closeAll();
    const value = t.dataset.v === 'null' ? null : Number(t.dataset.v) as PenaltyValue;
    void act([`g:${r.id}:${gate}`], (c) => c.mark({ runId: r.id, gate, value, version: my?.version ?? 0 }));
  };
  (p.querySelector('.pv') as HTMLElement).focus();
}

const cellRef = (v: View, runId: string, pointId: string) => ({ runId, pointId, version: v.time(runId, pointId)?.version ?? 0 });

function timeMenu(x: number, y: number, v: View, r: Run, p: TimingPoint) {
  const t = v.time(r.id, p.id), mk = v.marker(p.id);
  const key = [`t:${r.id}:${p.id}`];
  menuAt(x, y, [
    ['Recover time…', () => void recover(v, r, p)],
    ['Key in a time…', () => { sel = { runId: r.id, pointId: p.id }; render(); $('keyI')?.focus(); }],
    ...(t?.time ? [['False time (a splash or a bird)', () => void act(key, (c) => c.falseTime(cellRef(v, r.id, p.id)), `${t.time} voided as a false time. Nothing else moved.`)] as [string, () => void]] : []),
    ...(t?.time || !t?.cleared ? [['× Clear this cell', () => void act(key, (c) => c.clearTime(cellRef(v, r.id, p.id)))] as [string, () => void]] : []),
    '-',
    [mk?.paused ? `Resume ${p.name}` : `Pause ${p.name}`, () => void act([], (c) => c.marker(v.set.id, p.id, { paused: !mk?.paused, version: mk?.version ?? 0 }))],
  ]);
}

async function recover(v: View, r: Run, p: TimingPoint) {
  let list: RecoverList;
  try { list = await api().crossings(r.id, p.id); } catch (e) { note(errText(e), true); return; }
  const d = $<HTMLDialogElement>('rec'), b = $('recB');
  const where = (g: RecoverList['crossings'][number]) => (g.runId === r.id ? 'in this cell' : g.bib ? `on bib ${esc(g.bib)}` : g.voided ? 'voided' : `on no boat${g.unplaced ? ` · ${esc(g.unplaced)}` : ''}`);
  const rows = list.crossings.map((g) => {
    const chans = g.channels.length > 1
      ? g.channels.map((c) => `<button class="ch${c.used ? ' used' : ''}" data-x="${g.id}" data-seq="${c.seq}" title="${({ primary: 'Main', backup: 'Backup', button: 'Manual', hand: 'Keyed in' } as Record<string, string>)[c.kind] ?? c.kind}: ${esc(c.channel)}">${esc(c.time)} <span class="src">${({ primary: 'main', backup: 'backup', button: 'manual', hand: 'keyed in' } as Record<string, string>)[c.kind] ?? esc(c.kind)}</span></button>`).join('<span class="q">›</span>')
      : `<button class="ch" data-x="${g.id}">${g.runId === r.id ? 'In use' : 'Use this'}${g.kind && SOURCE[g.kind] ? ` <span class="src">${SOURCE[g.kind]}</span>` : ''}</button>`;
    return `<div class="rec${g.between ? ' between' : ''}${g.runId === r.id ? ' cur' : ''}"><span class="mono" style="min-width:130px">${esc(g.time)}</span><span class="q" style="min-width:120px">${where(g)}${g.typed ? ` · keyed in by ${esc(g.keyedBy)}: ${esc(g.typed)}` : ''}</span><span class="ml-auto flex flex-wrap items-center gap-1">${chans}</span></div>`;
  }).join('');
  b.innerHTML = `<h2>Recover time: bib ${esc(r.bib)}'s ${esc(p.name)}</h2>
    <p class="q">Every ${esc(p.name)} time in ${esc(v.set.name)}, in or out of use. Times between the neighbouring boats' have a green edge. Picking one from another boat swaps the two; otherwise the time here is voided.</p>
    <div style="max-height:60vh;overflow:auto">${rows || '<p class="q">No times at this point yet.</p>'}</div>
    <div class="mt-4 flex justify-end"><button id="recClose">Close</button></div>`;
  d.showModal();
  b.querySelector<HTMLElement>('.rec.cur')?.scrollIntoView({ block: 'center' });
  b.onclick = async (e) => {
    const t = e.target as HTMLElement;
    if (t.id === 'recClose') { d.close(); return; }
    const x = t.closest<HTMLElement>('[data-x]');
    if (!x) return;
    d.close();
    const g = list.crossings.find((c) => c.id === x.dataset.x)!;
    const keys = [`t:${r.id}:${p.id}`, ...(g.runId ? [`t:${g.runId}:${p.id}`] : [])];
    await act(keys, (c) => c.recover({ ...cellRef(v, r.id, p.id), crossingId: g.id, ...(x.dataset.seq ? { seq: x.dataset.seq } : {}) }));
  };
}

function bibMenu(x: number, y: number, v: View, r: Run) {
  const i = v.runs.indexOf(r);
  const status = (s: Run['status'], label: string): [string, () => void] => [label, () => void act([`r:${r.id}:status`], (c) => c.changeRun(r.id, { field: 'status', value: s, version: r.versions.status }))];
  menuAt(x, y, [
    ...(r.status !== 'DNS' ? [status('DNS', 'DNS: did not start')] : []),
    ...(r.status !== 'DNF' ? [status('DNF', 'DNF: did not finish')] : []),
    ...(r.status !== 'DSQ' ? [status('DSQ', 'DSQ: disqualified')] : []),
    ...(r.status ? [status('', `Clear ${r.status}`)] : []),
    ['Run label…', () => dialog(`Bib ${r.bib}'s run label`, `<label class="f">Label<input name="label" maxlength="24" value="${esc(r.label)}" placeholder="Rerun"></label>`, 'Save', (f) => act([`r:${r.id}:label`], (c) => c.changeRun(r.id, { field: 'label', value: val(f, 'label'), version: r.versions.label })))],
    '-',
    ...(i > 0 ? [['Move up', () => void act([`r:${r.id}:order`], (c) => c.moveRun(r.id, i - 1, r.versions.order))] as [string, () => void]] : []),
    ...(i < v.runs.length - 1 ? [['Move down', () => void act([`r:${r.id}:order`], (c) => c.moveRun(r.id, i + 1, r.versions.order))] as [string, () => void]] : []),
    ['Remove from this run', () => void act([], (c) => c.removeRun(r.id, ev!.historySeq), `Bib ${r.bib} removed.`)],
    '-',
    ['Bibs… from here', () => dialog('Renumber bibs', `<p class="q">From bib ${esc(r.bib)} on, in start order.</p><label class="f">First bib<input name="first" inputmode="numeric" required value="${esc(r.bib)}"></label><label class="f">Missing bibs<input name="missing" placeholder="for example 7, 12, 20-25"></label>`, 'Renumber', (f) => act([], (c) => c.renumber(v.set.id, { fromRunId: r.id, first: Number(val(f, 'first')), missing: val(f, 'missing'), seen: ev!.historySeq })))],
    ['Start times… from here', () => dialog('Start times', `<p class="q">From bib ${esc(r.bib)} on. Boats that have started keep theirs.</p><label class="f">First start<input name="first" required placeholder="10:00" value="${esc(r.sched)}"></label><label class="f">Interval<input name="interval" required placeholder="1:00" value="1:00"></label>`, 'Set start times', (f) => act([], (c) => c.startTimes(v.set.id, { fromRunId: r.id, first: val(f, 'first'), interval: val(f, 'interval'), seen: ev!.historySeq })))],
    ['Delay from here…', () => dialog('Delay from here', `<p class="q">Push every start from bib ${esc(r.bib)} on back (or forward with a minus). Boats that have started keep theirs.</p><label class="f">By<input name="by" required placeholder="2:00 or -1:00"></label>`, 'Delay', (f) => act([], (c) => c.delay(v.set.id, { fromRunId: r.id, by: val(f, 'by'), seen: ev!.historySeq })))],
  ]);
}

function renameSetDialog() {
  const s = ev?.sets.find((x) => x.id === viewSet);
  if (!s) return;
  dialog(`Rename ${s.name}`, `<label class="f">Name<input name="name" required maxlength="40" value="${esc(s.name)}"></label>`, 'Rename', async (f) => {
    const name = val(f, 'name').trim();
    if (!name || name === s.name) return !!name;
    try { await api().changeSet(s.id, { field: 'name', value: name, version: s.version }); return true; } catch (e) { note(errText(e), true); return false; }
  });
}
function newSetDialog() {
  if (!ev) return;
  // Run 3 after Run 2; after Heats or a Final, the name is theirs to say.
  const next = ev.sets.every((x) => /^run \d+$/i.test(x.name)) ? `Run ${ev.sets.length + 1}` : '';
  const last = ev.sets.at(-1);
  dialog('New run', `<label class="f">Name<input name="name" required maxlength="40" value="${next}" placeholder="e.g. Final"></label>
    <div class="flex gap-3"><label class="f">Gates<input name="gates" type="number" min="0" max="40" value="${last?.gates.length || ''}" style="width:90px"></label><label class="f grow">Sections<select name="secs">${last?.sections.length ? `<option value="same">The same as ${esc(last.name)} (${last.sections.length})</option>` : ''}${sectionOptions(MAX_GATES, last?.sections.length ? -1 : 0)}</select></label></div>
    <p class="q">Leave the gates empty if the course isn't set yet: add them later under Setup › Course.</p>
    ${ev.sets.length ? `<label class="f">Competitors<select name="from"><option value="">None yet (paste a start list)</option>${ev.sets.map((s) => `<option value="${s.id}">The same as ${esc(s.name)}</option>`).join('')}</select></label>
    <div class="flex gap-3"><label class="f">Order<select name="order"><option value="start">Same start order</option><option value="reverse">Reversed</option></select></label><label class="f">Bibs<select name="bibs"><option value="keep">Keep their bibs</option><option value="fresh">Number afresh</option></select></label><label class="f">First bib<input name="firstBib" inputmode="numeric" value="1" style="width:80px"></label></div>` : ''}`,
  'Create', async (f) => {
    const gates = Number(val(f, 'gates') || 0), secs = val(f, 'secs');
    const starts = secs === 'same' ? fitSections(gates, last!.sections.map((x) => x.first)) : splitCourse(gates, Number(secs));
    const from = ev!.sets.length ? val(f, 'from') : '';
    try {
      const r = await api().addSet(evId, {
        name: val(f, 'name'), course: { gates, sections: sectionRanges(gates, starts) },
        ...(from ? { copyFrom: { setId: from, order: val(f, 'order') as 'start' | 'reverse', bibs: val(f, 'bibs') as 'keep' | 'fresh', firstBib: Number(val(f, 'firstBib') || 1) } } : {}),
      });
      location.hash = showSetup ? `#/events/${evId}/setup/${setupPart === 'start-list' ? 'start-list' : 'course'}/sets/${r.set.id}` : `#/events/${evId}/sets/${r.set.id}`;
      return true;
    } catch (e) { note(errText(e), true); return false; }
  });
}

/**
 * Deleting a run (a practice, say) is for good: its start list, times and penalties go for
 * everyone, so the lead types "delete". Only leads see the button, and not on a live run (it would
 * sit beside Stop); the app refuses both too.
 */
function deleteSet() {
  const v = view();
  if (!ev || !v) return;
  const set = v.set;
  const ids = new Set(v.runs.map((r) => r.id));
  const count = (list: { runId: string }[]) => new Set(list.filter((x) => ids.has(x.runId)).map((x) => x.runId)).size;
  const boats = v.runs.length, timed = count(ev.times.filter((t) => t.time)), judged = count(ev.gates);
  const having = [...(timed ? [`${timed} with times`] : []), ...(judged ? [`${judged} with penalties`] : [])].join(' and ');
  askDelete(set.name, `<p>This deletes <b>${esc(set.name)}</b> for everyone on this race: its course and its start list of ${boats} boat${boats === 1 ? '' : 's'}${having ? `, <b>${having}</b>` : ''}. If its start list is on the public page, it comes off there too.</p>
    <p><b>It can't be undone.</b>${ev.sets.length > 1 ? ' The race\'s other runs stay as they are.' : ''}</p>`, async () => {
    const ok = await act([], (c) => c.removeSet(set.id, set.version), `${set.name} deleted.`);
    if (ok) location.hash = `#/events/${evId}`;
    return ok;
  });
}

// ---------- events on the page ----------

const runOf = (el: HTMLElement) => {
  const v = view();
  const id = el.closest<HTMLElement>('tr[data-run]')?.dataset.run;
  const r = v?.runs.find((x) => x.id === id);
  return v && r ? { v, r } : null;
};

app.addEventListener('change', (e) => {
  const el = e.target as HTMLInputElement | HTMLSelectElement;
  if (el.dataset.raceType !== undefined && ev) void setRaceType(ev, el.value).then(() => load());
  else if (el.id === 'courseToo') courseToo = (el as HTMLInputElement).checked;
  else if (el.name === 'judging') setJudging(el.value === 'crowd');
  else if (el.dataset.sections !== undefined) { chooseSections(Number(el.value)); app.querySelector<HTMLElement>('[data-sections]')?.focus(); }
});
app.addEventListener('input', (e) => { const i = e.target as HTMLInputElement; if (i.id === 'gateN') typeGates(i); else timingInput(i); });

app.addEventListener('click', (e) => {
  const t = e.target as HTMLElement;
  const btn = t.closest<HTMLElement>('button');
  if (btn && btn.closest('#timing') && timingClick(btn)) return;
  if (btn && setupPart === 'course' && showSetup && courseClick(btn)) return;
  if (btn?.id === 'undoB') { void undo(); return; }
  if (btn?.dataset.crew) { void crewAction(btn); return; }
  if (btn?.id === 'addSet') { newSetDialog(); return; }
  if (btn?.id === 'nameSet') { renameSetDialog(); return; }
  if (btn?.id === 'delSet') { deleteSet(); return; }
  if (btn?.id === 'delRace') { void deleteRace(evId); return; }
  if (btn?.id && ev && ['lockSet', 'lockRace', 'unlockSet', 'unlockRace'].includes(btn.id)) {
    closeAll();
    sel = null;
    const set = btn.id.endsWith('Set') ? view()?.set ?? null : null, again = () => load();
    if (btn.id.startsWith('unlock')) void unlock(ev, set, again); else lockDialog(ev, set, again);
    return;
  }
  const at = !showSetup && t.closest('td.t, td.gc, th.bib') ? view() : null;
  if (at && isLocked(at)) { lockedNote(at); return; }
  if (btn?.id === 'stopB') {
    const name = ev?.sets.find((x) => x.id === ev?.event.liveSetId)?.name ?? 'this run';
    dialog(`Stop ${name}?`, `<p>New times are still kept in the ledger, but go on no boat until you make a run live again.</p>`, `Stop ${name}`, () => act([], (c) => c.setLive(evId, null, ev!.event.liveVersion), `${name} stopped.`));
    return;
  }
  if (btn?.id === 'liveB') {
    void makeLive();
    return;
  }
  if (btn?.dataset.act) {
    const v = view();
    if (!v || !sel) return;
    const { runId, pointId } = sel;
    const r = v.runs.find((x) => x.id === runId)!, p = v.points.find((x) => x.id === pointId)!;
    const key = [`t:${runId}:${pointId}`];
    if (btn.dataset.act === 'desel') { sel = null; render(); }
    else if (btn.dataset.act === 'recover') void recover(v, r, p);
    else if (btn.dataset.act === 'false') void act(key, (c) => c.falseTime(cellRef(v, runId, pointId)), 'Voided as a false time. Nothing else moved.');
    else if (btn.dataset.act === 'clear') void act(key, (c) => c.clearTime(cellRef(v, runId, pointId)));
    return;
  }
  const td = t.closest<HTMLElement>('td.t');
  if (td) {
    const x = runOf(td);
    if (!x) return;
    const { v, r } = x;
    const p = v.points.find((q) => q.id === td.dataset.pt)!;
    const mk = v.marker(p.id), tm = v.time(r.id, p.id);
    closeAll();
    if (mk?.runId === r.id && !tm?.time) {
      // The marked cell: pause, or resume.
      void act([], (c) => c.marker(v.set.id, p.id, { paused: !mk.paused, version: mk.version }), mk.paused ? `${p.name} resumed.` : `${p.name} paused: new times are kept but land on no boat until you click it again.`);
      return;
    }
    sel = { runId: r.id, pointId: p.id };
    if (!tm?.time && !tm?.cleared && !r.status) {
      // An empty cell: the next time here lands on this boat.
      void act([], (c) => c.marker(v.set.id, p.id, { runId: r.id, version: mk?.version ?? 0 }));
      return;
    }
    render();
    return;
  }
  const rc = t.closest<HTMLButtonElement>('[data-rest]');
  if (rc) {
    closeAll();
    const run = ev?.runs.find((r) => r.id === rc.dataset.rest);
    if (!run || rc.disabled) return;
    rc.disabled = true;
    void act(ev!.sets.find((s) => s.id === run.setId)!.gates.map((g) => `g:${run.id}:${g.number}`), async (c) => {
      const g = await c.restClear(run.id);
      note(g.length ? `Bib ${run.bib}: ${g.length === 1 ? `gate ${g[0]} is` : `${g.length} gates are`} clear. Undo takes it back.` : `Bib ${run.bib}: every gate already had an entry.`);
    });
    return;
  }
  const gc = t.closest<HTMLElement>('td.gc');
  if (gc) {
    const x = runOf(gc);
    if (x) gatePop(gc, x.v, x.r, Number(gc.dataset.gate));
    return;
  }
  const bib = t.closest<HTMLElement>('th.bib');
  if (bib) {
    const x = runOf(bib);
    if (x) { const b = bib.getBoundingClientRect(); bibMenu(b.right, b.top, x.v, x.r); }
  }
});

app.addEventListener('contextmenu', (e) => {
  const t = e.target as HTMLElement;
  const td = t.closest<HTMLElement>('td.t'), bib = t.closest<HTMLElement>('th.bib');
  const x = (td ?? bib) && runOf((td ?? bib)!);
  if (!x) return;
  e.preventDefault();
  if (isLocked(x.v)) { lockedNote(x.v); return; }
  if (td) timeMenu(e.clientX, e.clientY, x.v, x.r, x.v.points.find((q) => q.id === td.dataset.pt)!);
  else bibMenu(e.clientX, e.clientY, x.v, x.r);
});

app.addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target as HTMLFormElement;
  const v = view();
  if (timingSubmit(f)) return;
  if (f.id === 'keyF' && v && sel) {
    const typed = ($('keyI') as HTMLInputElement).value.trim();
    if (!typed) return;
    const s = sel;
    const isTod = /^\d{1,2}:\d{2}:\d{2}(\.\d+)?$/.test(typed);
    void act([`t:${s.runId}:${s.pointId}`], (c) => c.keyIn({ ...cellRef(v, s.runId, s.pointId), ...(isTod ? { time: typed } : { runTime: typed }) }), 'Keyed in.').then((ok) => { if (ok) { sel = null; render(); } });
  } else if (f.id === 'siteF') {
    const [siteId, configId] = ($('siteSel') as HTMLSelectElement).value.split('|');
    if (siteId && configId) void act([], (c) => c.useConfig(evId, { siteId, configId }), 'Timing points added from the site\'s setup.');
  } else if (f.id === 'takeF' && v) {
    const from = val(f, 'from'), order = val(f, 'order') as 'start' | 'reverse';
    void act([], async (c) => { const r = await c.copyRuns(v.set.id, { setId: from, order }); note(`${r.length} boat${r.length === 1 ? '' : 's'} added to ${v.set.name}.`); });
  } else if (f.id === 'pasteF' && v) {
    const text = ($('pasteT') as HTMLTextAreaElement).value;
    if (!text.trim()) return;
    void act([], async (c) => {
      const r = await c.addRuns(v.set.id, { text });
      note(`${r.runs.length} boat${r.runs.length === 1 ? '' : 's'} added${r.skipped ? `, ${r.skipped} line${r.skipped === 1 ? '' : 's'} skipped` : ''}${r.classesAdded.length ? `; new classes ${r.classesAdded.map((x) => x.name).join(', ')}` : ''}.`);
    }).then((ok) => {
      // Added: empty the box (a redraw would otherwise put the text back).
      const box = document.getElementById('pasteT') as HTMLTextAreaElement | null;
      if (ok && box) box.value = '';
    });
  }
});

// Drag a time to another boat at the same point (move, or swap); drag a bib to reorder.
let dragFrom: { kind: 'time'; runId: string; pointId: string } | { kind: 'run'; runId: string } | null = null;
app.addEventListener('dragstart', (e) => {
  const t = e.target as HTMLElement;
  const td = t.closest<HTMLElement>('td.t'), bib = t.closest<HTMLElement>('th.bib');
  const runId = (td ?? bib)?.closest<HTMLElement>('tr[data-run]')?.dataset.run;
  if (!runId) return;
  dragFrom = td ? { kind: 'time', runId, pointId: td.dataset.pt! } : { kind: 'run', runId };
  dragging = true;
  e.dataTransfer?.setData('text/plain', runId);
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
});
app.addEventListener('dragover', (e) => {
  if (!dragFrom) return;
  const t = e.target as HTMLElement;
  document.querySelectorAll('.dragover,.drop-above').forEach((x) => x.classList.remove('dragover', 'drop-above'));
  if (dragFrom.kind === 'time') {
    const td = t.closest<HTMLElement>('td.t');
    if (td && td.dataset.pt === dragFrom.pointId) { e.preventDefault(); td.classList.add('dragover'); }
  } else {
    const tr = t.closest<HTMLElement>('tr[data-run]');
    if (tr) { e.preventDefault(); tr.classList.add('drop-above'); }
  }
});
app.addEventListener('drop', (e) => {
  e.preventDefault();
  const from = dragFrom;
  const t = e.target as HTMLElement;
  const v = view();
  const tr = t.closest<HTMLElement>('tr[data-run]');
  endDrag();
  if (!from || !v || !tr) return;
  const to = tr.dataset.run!;
  if (from.kind === 'time') {
    if (to === from.runId) return;
    void act([`t:${from.runId}:${from.pointId}`, `t:${to}:${from.pointId}`], (c) => c.moveTime(cellRef(v, from.runId, from.pointId), cellRef(v, to, from.pointId)));
  } else {
    const r = v.runs.find((x) => x.id === from.runId)!;
    const others = v.runs.filter((x) => x.id !== r.id);
    const at = others.findIndex((x) => x.id === to);
    if (to === r.id || at < 0) return;
    void act([`r:${r.id}:order`], (c) => c.moveRun(r.id, at, r.versions.order));
  }
});
app.addEventListener('dragend', endDrag);
function endDrag() {
  dragFrom = null;
  dragging = false;
  document.querySelectorAll('.dragover,.drop-above').forEach((x) => x.classList.remove('dragover', 'drop-above'));
  if (renderWanted) { renderWanted = false; render(); }
}

async function undo() {
  try {
    const r = await api().undo(evId);
    note(`Undone (${r.undone} change${r.undone === 1 ? '' : 's'}).`);
  } catch (e) { note(errText(e), true); }
  await load();
}

document.addEventListener('keydown', (e) => {
  const typing = (e.target as HTMLElement).closest('input,textarea,select');
  if (e.key === 'Escape' && gateDrag) { dropGate(false); return; }
  if (gateKey(e)) return;
  if (e.key === 'Escape') { closeAll(); if (sel) { sel = null; render(); } return; }
  if (typing || !ev) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); void undo(); }
  if ((e.key === 'Delete' || e.key === 'Backspace') && sel) {
    const v = view(), s = sel;
    if (v) void act([`t:${s.runId}:${s.pointId}`], (c) => c.clearTime(cellRef(v, s.runId, s.pointId)));
  }
});
document.addEventListener('mousedown', (e) => {
  const t = e.target as HTMLElement;
  if (!t.closest('#menu,#pop')) closeAll();
});
