/**
 * Uploaders, sites and organisations: the pages for registering uploaders (one
 * per device), looking after them (admins, keys, where they're used), for sites
 * (places where events are held) with their configurations (saved uploaders
 * and race-sheet columns that a new event copies), and for organisations (tags
 * for finding a club's uploaders; network mode).
 */
import type { User } from '@apturo-timing/auth/api';
import { type Fired, type Impulse, isTestImpulse, type LedgerClient, type NewUploaderKey, TEST_CHANNEL, type UploaderWithKeys } from '@apturo-timing/ledger-client';
import {
  type Column, type ConsoleClient, type EventSummary, type LiveUploader, type Organisation, type Role, type SiteConfig, type SiteDetail, type SiteSummary, todayIn,
} from '@apturo-timing/race-sheet';

export interface PlacesContext {
  $: <T extends HTMLElement = HTMLElement>(s: string) => T;
  esc: (s: unknown) => string;
  toast: (msg: string) => void;
  errText: (e: unknown) => string;
  ask: (title: string, html: string, okLabel: string, ok: () => void) => void;
  copy: (text: string, label: string) => Promise<void>;
  header: (crumbs: string) => string;
  api: ConsoleClient;
  ledger: LedgerClient;
  /** The same, for refreshes nobody asked for (they don't count as someone using the ledger). */
  bgApi: ConsoleClient;
  bgLedger: LedgerClient;
  me: () => User | null;
  mode: () => 'local' | 'network';
  /** Local mode: the name the person typed (changes are recorded against it). */
  actor: () => string | null;
  /** Connected apps people can open (the slalom app), for going back to after pairing. */
  apps: () => Promise<{ name: string; url: string }[]>;
  /** After clearing an uploader's missed impulses somewhere that keeps its own copy (the ready check). */
  onUploaderChanged?: (u: UploaderWithKeys) => boolean;
}

const ROLES: Role[] = ['start', 'split', 'finish', 'ignored'];
const ROLE_TEXT: Record<Role, string> = { start: 'Start', split: 'Split', finish: 'Finish', ignored: 'Ignored' };
const KIND_TEXT = ['main', 'backup', 'manual'];

/** "4 s ago", "2 min ago", "3 h ago", or a date. */
export function ago(iso: string | null): string {
  if (!iso) return 'never';
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return `${Math.round(s)} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Sent an impulse within `ms`. */
export const recentlyActive = (u: { lastImpulseAt: string | null }, ms = 120_000) => !!u.lastImpulseAt && Date.now() - Date.parse(u.lastImpulseAt) < ms;

/** Checked in within the last 90 seconds (or, for an uploader too old to check in, fired in the last two minutes). */
export const isOnline = (u: UploaderWithKeys) => (u.status ? u.status.online : recentlyActive(u));

/** A clock difference in seconds, for people: "0.01 s", "2.3 s". */
export function secs(ms: number): string {
  const a = Math.abs(ms) / 1000;
  return a < 0.01 ? '0.01 s' : a < 10 ? `${a.toFixed(2)} s` : a < 120 ? `${a.toFixed(1)} s` : `${Math.round(a / 60)} min`;
}

/** How a device's clock compares with real time (the ledger's clock), or null if unknown. */
export function clockText(u: UploaderWithKeys): string | null {
  const ms = u.status?.clockOffsetMs;
  if (ms === null || ms === undefined) return null;
  return Math.abs(ms) < 10 ? 'within 0.01 s of real time' : `${secs(ms)} ${ms < 0 ? 'behind' : 'ahead of'} real time`;
}

/**
 * "#5" or "#1–#12", each gap with when it was noticed: impulses the device fired that its uploader
 * never received. With `clear`, people who look after the uploader get a Clear button for old ones.
 */
export function missedText(u: UploaderWithKeys, esc: (s: unknown) => string, clear = false): string | null {
  const m = u.status?.missed ?? [];
  if (!m.length) return null;
  return m.map((g) => `${g.from === g.to ? `#${g.from}` : `#${g.from}–#${g.to}`} <span class="q">(${esc(ago(g.noticedAt))})</span>`).join(', ')
    + (clear ? clearMissedBtn(u, esc) : '');
}

/** Stops showing the gaps noticed so far (old ones nobody needs); gaps noticed later still show. */
export function clearMissedBtn(u: UploaderWithKeys, esc: (s: unknown) => string, cls = 'linkish'): string {
  return u.canManage && u.status?.missed.length
    ? ` <button type="button" class="${cls}" data-pl="clearmissed" data-id="${esc(u.id)}" title="Stop showing these. Any gaps noticed from now on still show.">Clear</button>`
    : '';
}

/** "online", "online, can't reach its device", "offline since …", "never checked in", then the last impulse and where it's live. */
export function statusHtml(u: UploaderWithKeys, esc: (s: unknown) => string, liveOn?: LiveUploader | null, clear = false): string {
  const s = u.status;
  const head = !s
    ? recentlyActive(u) ? '<span class="pill ok">active</span>' : '<span class="q">never checked in</span>'
    : s.online
      ? `<span class="pill ok">online</span>${s.deviceConnected === false ? ' <b class="warnt">can\'t reach its device</b>' : ''}`
      : `<span class="pill off">offline</span> <span class="q">since ${esc(ago(s.checkedInAt))}</span>`;
  const missed = missedText(u, esc, clear);
  return `${head} <span class="q">· last impulse ${esc(ago(u.lastImpulseAt))}</span>${missed ? ` · <b class="warnt">missed impulses</b> ${missed}` : ''}${liveOn ? ` · <b>live on ${esc(liveOn.eventName)}${liveOn.lead ? ` (${esc(liveOn.lead)})` : ''}</b>` : ''}`;
}

/**
 * Fire to identify: calls onFire for every impulse from any uploader (which
 * one and which channel, never the time) until the returned stop is called
 * or keepGoing() says no.
 */
export function watchFired(ledger: LedgerClient, onFire: (f: Fired) => void, keepGoing: () => boolean = () => true): () => void {
  let stopped = false;
  const going = () => !stopped && keepGoing();
  void (async () => {
    let after: string | undefined;
    while (going() && after === undefined) {
      try { after = (await ledger.fired()).lastSeq; } catch { await new Promise((r) => setTimeout(r, 2000)); }
    }
    while (going()) {
      await new Promise((r) => setTimeout(r, 1000));
      if (!going()) break;
      try {
        const r = await ledger.fired(after);
        after = r.lastSeq;
        if (going()) r.fired.forEach(onFire);
      } catch { /* try again in a second */ }
    }
  })();
  return () => { stopped = true; };
}

/**
 * Uploaders in the order people are most likely to want them: already chosen,
 * used at this site, yours, your organisations', fired in the last day, then
 * the rest by name.
 */
export function likelyFirst(list: UploaderWithKeys[], me: User | null, opts: { chosen?: string[]; site?: string[]; orgs?: string[] } = {}): UploaderWithKeys[] {
  const score = (u: UploaderWithKeys) =>
    (opts.chosen?.includes(u.id) ? 0 : opts.site?.includes(u.id) ? 1 : me && u.admins.some((a) => a.id === me.id) ? 2
      : u.organisations.some((o) => opts.orgs?.includes(o.id)) ? 3 : isOnline(u) || recentlyActive(u, 86_400_000) ? 4 : 5);
  return [...list].filter((u) => u.kind !== 'manual').sort((a, b) => score(a) - score(b) || a.name.localeCompare(b.name));
}

/** "1 column", "4 columns". */
export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** How often the Uploaders pages refresh uploader status. */
const REFRESH_MS = 5000;

export function initPlaces(ctx: PlacesContext) {
  const { $, esc, toast, errText, ask, copy, header, api, ledger } = ctx;
  let newKey: { name: string; key: NewUploaderKey } | null = null;
  let upFilter = '';
  let siteFilter = '';
  let site: SiteDetail | null = null;
  let allUploaders: UploaderWithKeys[] = [];
  let live: LiveUploader[] = [];
  let orgs: Organisation[] = [];
  let orgFilter = '';
  const myOrgs = () => orgs.filter((o) => o.mine).map((o) => o.id);
  let draft: { siteId: string; configId: string | null; name: string; uploaderIds: string[]; columns: Column[]; filter: string } | null = null;
  let siteEditing = false;

  const nav = (here: string) => `<p class="crumbs"><a href="#/">Dashboard</a>${here}</p>`;
  const isMine = (u: UploaderWithKeys) => ctx.mode() === 'local' ? true : u.admins.some((a) => a.id === ctx.me()?.id);
  const upName = (id: string) => allUploaders.find((u) => u.id === id)?.name ?? id.slice(0, 8);
  const status = (u: UploaderWithKeys) => statusHtml(u, esc, live.find((x) => x.uploaderId === u.id), true);
  /** Fire to identify on the Uploaders page: which uploaders fired, and the channel. */
  let identifying: (() => void) | null = null;
  const identified = new Map<string, { channel: string; at: number }>();
  let pairCode = '';
  let keyForm = false;
  const keyPanel = () => newKey ? `<div class="banner keyban"><div><b>Key for ${esc(newKey.name)}</b> (shown only once): <code>${esc(newKey.key.key)}</code>
    <p class="q" style="margin:4px 0 0">Put it in the uploader's settings as <code>LEDGER_KEY</code>.</p></div><span class="gap"></span><button data-pl="copykey">Copy</button><button data-pl="hidekey">Done</button></div>` : '';

  async function load(background = false) {
    const [a, l] = background ? [ctx.bgApi, ctx.bgLedger] : [api, ledger];
    [allUploaders, live, orgs] = await Promise.all([
      l.listUploaders(), a.liveUploaders().catch(() => [] as LiveUploader[]),
      ctx.mode() === 'network' ? a.organisations().catch(() => [] as Organisation[]) : Promise.resolve([] as Organisation[]),
    ]);
  }
  const orgText = (u: UploaderWithKeys) => u.organisations.map((o) => `<a href="#/organisations/${esc(o.id)}" class="q">${esc(o.name)}</a>`).join(', ');

  // ---------- uploaders ----------
  async function showUploaders() {
    document.title = 'Uploaders';
    const head = header(nav('') + '<h1>Uploaders</h1>');
    try { await load(); } catch (e) { $('#app').innerHTML = head + `<p class="err">${esc(errText(e))}</p>`; return; }
    renderUploaders(head);
    keepFresh('#/uploaders', async () => {
      await load(true);
      const el = document.getElementById('plUpList');
      if (el && location.hash === '#/uploaders') el.innerHTML = upListHtml(upList());
    });
  }

  function renderUploaders(head: string) {
    const net = ctx.mode() === 'network';
    const list = upList();
    const keyRegister = `<form class="form" id="plUpNew">
      <span class="lab">Register with a key</span>
      <input name="name" placeholder="Name, e.g. Mangahao finish" required maxlength="100" aria-label="Uploader name">
      <input name="device" placeholder="Device, e.g. ALGE Timy3 or iPhone 15" maxlength="200" aria-label="Device">
      <button>Register</button>
    </form>`;
    $('#app').innerHTML = head + `
    <p class="lead">An uploader sends one device's times to the ledger: a Timy through Apturo Uploader on a computer, an iPhone's camera, or others to come. Anyone can see and clone an uploader; only its admins can change it.</p>
    ${keyPanel()}
    ${net ? `<div class="panel"><form class="form" id="plPair">
      <span class="lab">Add an uploader</span>
      <input name="code" class="code" placeholder="Pairing code (K7P-4QX)" value="${esc(pairCode)}" required maxlength="20" autocomplete="off" aria-label="Pairing code" style="width:14em">
      <input name="name" placeholder="Name (optional)" maxlength="100" aria-label="Name">
      <button class="on">Add</button>
    </form><span class="q">Start the uploader beside the device and type in the code it shows. You look after it from then on.</span>
    ${keyForm ? keyRegister : '<button data-pl="keyForm" class="linkish">Register with a key instead</button>'}</div>`
    : `<div class="panel"><span class="q">Uploaders on this network register themselves when they start, and appear here.</span><span class="gap" style="flex:1"></span>${keyRegister}</div>`}
    <div class="panel"><input id="plUpSearch" class="search" type="search" placeholder="Search uploaders, devices, people or organisations" value="${esc(upFilter)}" aria-label="Search uploaders">
      <span class="gap" style="flex:1"></span>${identifying ? '<span class="q"><b>Identifying:</b> make your device fire (break a beam, press a button, cross a phone\'s line…), or press <b>Send a test impulse</b> in Apturo Uploader; the uploader it belongs to comes to the top.</span> <button data-pl="identifyStop">Stop</button>' : '<button data-pl="identify" title="Break a beam or press a button, and see which uploader it is">Identify</button>'}</div>
    <div id="plUpList">${upListHtml(list)}</div>`;
  }

  /** The uploaders table, refreshed on its own every few seconds so typing elsewhere on the page isn't lost. */
  function upListHtml(list: UploaderWithKeys[]): string {
    const net = ctx.mode() === 'network';
    return `${list.length ? `<table class="evlist"><thead><tr><th>Uploader</th><th>Device</th>${net ? '<th>Admins</th>' : ''}<th>Status</th></tr></thead><tbody>
    ${list.map((u) => { const hit = identified.get(u.id); return `<tr${hit ? ' class="hitrow"' : ''}><td><a href="#/uploaders/${esc(u.id)}">${esc(u.name)}</a>${isMine(u) && net ? ' <span class="pill">yours</span>' : ''}${hit ? ` <b class="fired">${hit.channel === TEST_CHANNEL ? 'sent a test' : `fired ${esc(hit.channel)}`}</b>` : ''}</td><td>${esc(u.device ?? '')}</td>
      ${net ? `<td>${esc(u.admins.map((a) => a.name).join(', '))}${u.organisations.length ? `<br>${orgText(u)}` : ''}</td>` : ''}<td>${status(u)}</td></tr>`; }).join('')}</tbody></table>`
    : `<div class="evlist empty">${allUploaders.length ? 'No uploaders match.' : net ? 'No uploaders yet. Add one with its pairing code.' : 'No uploaders yet. Start one on this network, or register one with a key.'}</div>`}`;
  }

  /** The uploaders in the order the page shows them. */
  function upList(): UploaderWithKeys[] {
    const f = upFilter.toLowerCase();
    // Ones that just fired come first while identifying.
    return likelyFirst(allUploaders, ctx.me(), { orgs: myOrgs() })
      .filter((u) => identified.has(u.id) || !f || `${u.name} ${u.device ?? ''} ${u.admins.map((a) => a.name).join(' ')} ${u.organisations.map((o) => o.name).join(' ')}`.toLowerCase().includes(f))
      .sort((a, b) => (identified.get(b.id)?.at ?? 0) - (identified.get(a.id)?.at ?? 0));
  }

  /**
   * Keep a page's uploader status current: new uploaders appear, and online,
   * last impulse and clock update, without a reload. Stops when the page changes.
   */
  function keepFresh(page: string, refresh: () => Promise<void>) {
    const t = window.setInterval(() => {
      if (location.hash !== page) { window.clearInterval(t); return; }
      void refresh().catch(() => { /* try again next time */ });
    }, REFRESH_MS);
  }

  function startIdentify() {
    identified.clear();
    const page = location.hash;
    identifying = watchFired(ctx.bgLedger, (f) => {
      identified.set(f.uploaderId, { channel: f.channel, at: Date.now() });
      if (!allUploaders.some((u) => u.id === f.uploaderId)) void load().then(() => renderUploaders(header(nav('') + '<h1>Uploaders</h1>')));
      else renderUploaders(header(nav('') + '<h1>Uploaders</h1>'));
    }, () => location.hash === page);
    renderUploaders(header(nav('') + '<h1>Uploaders</h1>'));
  }

  async function showUploader(id: string) {
    const head = (t: string) => header(nav(' › <a href="#/uploaders">Uploaders</a>') + `<h1>${esc(t)}</h1>`);
    let u: UploaderWithKeys, sites: SiteSummary[];
    try {
      [u, sites] = await Promise.all([ledger.getUploader(id), api.sites(), load()]).then(([a, b]) => [a, b] as const);
    } catch (e) { $('#app').innerHTML = head('Uploader') + `<p class="err">${esc(errText(e))}</p>`; return; }
    document.title = u.name;
    const net = ctx.mode() === 'network';
    const usedAt = sites.filter((s) => s.uploaderIds.includes(id));
    const linked = new Set(sites.filter((s) => s.linkedUploaderIds.includes(id)).map((s) => s.id));
    $('#app').innerHTML = head(u.name) + keyPanel() + `
    <div class="panel"><div class="grp" style="flex-direction:column;align-items:flex-start;gap:4px">
      ${u.device ? `<div><span class="lab">Device</span> ${esc(u.device)}</div>` : ''}
      ${u.description ? `<div class="q">${esc(u.description)}</div>` : ''}
      <div id="plUpStatus">${upStatusHtml(u)}</div>
      ${net ? `<div><span class="lab">Admins</span> ${esc(u.admins.map((a) => a.name).join(', ') || 'none')}</div>` : ''}
      ${u.organisations.length ? `<div><span class="lab">Organisations</span> ${orgText(u)}</div>` : ''}
    </div><span class="gap" style="flex:1"></span>
    <div class="grp"><button data-pl="clone" data-id="${esc(id)}" title="Your own copy: same name, device and sites, its own key, you as its admin">Clone</button></div></div>
    ${u.canManage ? '<section class="card mb-6 overflow-hidden" id="plImps"><p class="m-0 p-5 text-sm text-muted">Loading…</p></section>' : ''}
    ${detailsHtml(u, id, net, sites, usedAt, linked)}`;
    const page = location.hash;
    if (u.canManage) watchImpulses(id, page, false);
    keepFresh(page, async () => {
      const [fresh] = await Promise.all([ctx.bgLedger.getUploader(id), load(true)]);
      const el = document.getElementById('plUpStatus');
      if (el && location.hash === page) el.innerHTML = upStatusHtml(fresh);
    });
  }

  /**
   * An uploader's impulses as they arrive (its admins only), newest first, checked every 2 s
   * while the page is open. Background requests, so a page left open doesn't keep the ledger
   * awake. On its page, the latest 5 and a link to them all; on the impulses page, every one
   * in a box that scrolls, a channel filter, and older ones 50 at a time.
   */
  function watchImpulses(id: string, page: string, full: boolean) {
    const KEEP = full ? 2000 : 5;
    let shown: Impulse[] = [];
    let after: string | null = null;
    let first = true;
    let channel = '';
    let olderDone = false;
    const draw = (fresh: Set<string>) => {
      const el = document.getElementById('plImps');
      if (!el) return;
      // Scrolled down to look at older ones: keep them in place as new rows arrive on top.
      const box = el.querySelector<HTMLElement>('.impbox');
      const keep = box && box.scrollTop > 0 ? { top: box.scrollTop, height: box.scrollHeight } : null;
      const channels = [...new Set(shown.map((i) => i.channel))].sort();
      const rows = shown.filter((i) => !channel || i.channel === channel);
      const head = `<div class="flex flex-wrap items-center justify-between gap-3 px-5 pt-5 pb-3">
        ${full ? `<span class="text-sm text-muted">Newest first, as they arrive</span>` : '<h2 class="t-section m-0">Impulses</h2>'}
        <div class="flex items-center gap-2">
          ${full ? `<label class="sr-only" for="plImpCh">Channel</label><select id="plImpCh" class="field h-9 w-auto"><option value="">All channels</option>${channels.map((c) => `<option${c === channel ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select>` : ''}
          <span class="tag bg-success-soft text-success" title="New impulses appear as they arrive"><span class="size-1.5 rounded-full bg-current" aria-hidden="true"></span>Live</span>
          ${full ? '' : `<a href="${esc(page)}/impulses" class="text-sm font-medium no-underline hover:underline">Show all →</a>`}
        </div></div>`;
      const table = rows.length ? `<div class="impbox overflow-auto ${full ? 'max-h-[65vh]' : ''}"><table class="dt dt-sticky min-w-[560px]"><thead><tr><th scope="col">Impulse #</th><th scope="col">Channel</th><th scope="col">Device time</th><th scope="col">Arrived</th><th scope="col">Note</th></tr></thead><tbody>
        ${rows.map((i) => `<tr class="${fresh.has(i.seq) ? 'newimp' : ''}">
          <td class="font-mono text-muted">${i.deviceNumber ?? '–'}</td>
          <td>${isTestImpulse(i) ? `<span class="tag bg-coach-soft text-coach">${esc(i.channel)}</span>` : `<span class="tag bg-track text-ink">${esc(i.channel)}</span>`}</td>
          <td class="font-mono ${isTestImpulse(i) ? 'text-muted' : ''}">${esc(i.deviceTime)}</td>
          <td class="text-muted" title="${esc(new Date(i.receivedAt).toLocaleString())}">${esc(new Date(i.receivedAt).toLocaleTimeString())}</td>
          <td class="text-muted">${esc(i.flags.join(', '))}</td></tr>`).join('')}
        </tbody></table></div>`
        : `<p class="m-0 px-5 pb-5 text-sm text-muted">${shown.length ? 'None on this channel yet.' : 'No impulses yet. Make it fire, or press <b>Send a test impulse</b> in Apturo Uploader.'}</p>`;
      const foot = full && shown.length ? `<div class="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-3">
        <span class="text-sm text-muted">${plural(rows.length, 'impulse')}${channel ? ` on ${esc(channel)}` : ''}</span>
        ${olderDone ? '<span class="text-sm text-muted">That\'s all of them.</span>' : '<button type="button" id="plImpOlder" class="btn btn-secondary h-9">Load older</button>'}</div>` : '';
      el.innerHTML = head + table + foot;
      const now = el.querySelector<HTMLElement>('.impbox');
      if (now && keep) now.scrollTop = keep.top + (now.scrollHeight - keep.height);
    };
    const el = document.getElementById('plImps');
    el?.addEventListener('change', (e) => {
      if ((e.target as HTMLElement).id !== 'plImpCh') return;
      channel = (e.target as HTMLSelectElement).value;
      draw(new Set());
    });
    el?.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLButtonElement>('#plImpOlder');
      if (!b || !shown.length) return;
      b.disabled = true;
      b.textContent = 'Loading…';
      void ctx.ledger.uploaderImpulses(id, null, shown.at(-1)!.seq).then((r) => {
        if (location.hash !== page) return;
        if (r.impulses.length < 50) olderDone = true;
        shown = shown.concat([...r.impulses].reverse()).slice(0, KEEP);
        draw(new Set());
      }, (x) => { toast(errText(x)); draw(new Set()); });
    });
    const poll = async () => {
      if (location.hash !== page) return;
      try {
        const r = await ctx.bgLedger.uploaderImpulses(id, after);
        if (location.hash !== page) return;
        after = r.nextAfterSeq ?? after;
        if (r.impulses.length || first) {
          if (first && r.impulses.length < 50) olderDone = true;
          shown = [...r.impulses].reverse().concat(shown).slice(0, KEEP);
          draw(first ? new Set() : new Set(r.impulses.map((i) => i.seq)));
          first = false;
        }
      } catch { /* asleep or offline: try again */ }
      window.setTimeout(() => void poll(), 2000);
    };
    void poll();
  }

  /** All of an uploader's impulses, live, on a page of their own (its admins only). */
  async function showImpulses(id: string) {
    const page = location.hash;
    let u: UploaderWithKeys;
    try { u = await ledger.getUploader(id); } catch (e) {
      $('#app').innerHTML = header(nav(' › <a href="#/uploaders">Uploaders</a>') + '<h1>Impulses</h1>') + `<p class="err">${esc(errText(e))}</p>`;
      return;
    }
    if (location.hash !== page) return;
    document.title = `${u.name}: impulses`;
    $('#app').innerHTML = header(nav(` › <a href="#/uploaders">Uploaders</a> › <a href="#/uploaders/${esc(id)}">${esc(u.name)}</a>`) + '<h1>Impulses</h1>')
      + (u.canManage ? '<section class="card overflow-hidden" id="plImps"><p class="m-0 p-5 text-sm text-muted">Loading…</p></section>'
        : `<p class="q">Only ${esc(u.name)}'s admins can see its times.</p>`);
    if (u.canManage) watchImpulses(id, page, true);
  }

  /** An uploader's status lines: online, last impulse, check-in, device, clock, queue, software. */
  function upStatusHtml(u: UploaderWithKeys): string {
    return `<div>${status(u)}</div>
      ${u.status ? `<div class="q">Checked in ${esc(ago(u.status.checkedInAt))}${u.status.deviceConnected === null ? '' : u.status.deviceConnected ? ' · device connected' : ' · <b class="warnt">can\'t reach its device</b>: check the cable and that it\'s on'}${clockText(u) ? ` · clock ${esc(clockText(u))}` : ''}${u.status.queued ? ` · ${plural(u.status.queued, 'impulse')} waiting to send` : ''}${u.status.software ? ` · ${esc(u.status.software)}` : ''}</div>` : ''}`;
  }

  /** The parts of an uploader's page below its status: details, sites, admins, devices and keys. */
  function detailsHtml(u: UploaderWithKeys, id: string, net: boolean, sites: SiteSummary[], usedAt: SiteSummary[], linked: Set<string>): string {
    return `${u.canManage ? `
    <h2 class="h2">Details</h2>
    <div class="panel"><form class="form" id="plUpEdit" data-id="${esc(id)}">
      <input name="name" value="${esc(u.name)}" required maxlength="100" aria-label="Name">
      <input name="device" value="${esc(u.device ?? '')}" placeholder="Device" maxlength="200" aria-label="Device">
      <input name="description" value="${esc(u.description ?? '')}" placeholder="Notes" maxlength="500" aria-label="Notes" style="min-width:18em">
      <button class="on">Save</button>
    </form></div>` : `<p class="q">Only this uploader's admins can change it. Clone it to make your own.</p>`}
    <h2 class="h2">Used at</h2>
    <div class="panel"><div class="grp">${usedAt.length ? usedAt.map((s) => `<span class="chip"><a href="#/sites/${esc(s.id)}">${esc(s.name)}</a>${u.canManage && linked.has(s.id) ? ` <button class="x" data-pl="unlink" data-site="${esc(s.id)}" data-id="${esc(id)}" title="Not used here any more" aria-label="Remove ${esc(s.name)}">×</button>` : ''}</span>`).join('') : '<span class="q">No sites yet.</span>'}</div>
      ${u.canManage ? `<span class="gap" style="flex:1"></span><form class="form" id="plLink" data-id="${esc(id)}"><select name="site" aria-label="Site"><option value="">Add a site…</option>${sites.filter((s) => !linked.has(s.id)).map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}</select><button>Add</button></form>` : ''}</div>
    ${u.canManage && net ? `
    <h2 class="h2">Admins</h2>
    <div class="panel"><div class="grp">${u.admins.map((a) => `<span class="chip">${esc(a.name)} <button class="x" data-pl="rmadmin" data-id="${esc(id)}" data-user="${esc(a.id)}" aria-label="Remove ${esc(a.name)}">×</button></span>`).join('')}</div>
      <span class="gap" style="flex:1"></span><form class="form" id="plAdmin" data-id="${esc(id)}"><input name="email" type="email" placeholder="Their account's email" required aria-label="Email"><button>Add admin</button></form></div>` : ''}
    ${u.canManage && net ? `
    <h2 class="h2">Connect a device</h2>
    <div class="panel"><form class="form" id="plPairTo" data-id="${esc(id)}"><input name="code" class="code" placeholder="Pairing code" required maxlength="20" autocomplete="off" aria-label="Pairing code" style="width:14em"><button>Connect</button></form>
      <span class="q">For a new or replacement computer: start its uploader and type in the code it shows. It gets its own key to this uploader.</span></div>` : ''}
    ${u.canManage ? `
    <h2 class="h2">Keys</h2>
    <table class="evlist"><thead><tr><th>Key</th><th>Made</th><th></th></tr></thead><tbody>
    ${u.keys.map((k) => `<tr><td><code>${esc(k.prefix)}…</code></td><td>${esc(new Date(k.createdAt).toLocaleString())}</td><td>${k.revokedAt ? `<span class="q">revoked ${esc(ago(k.revokedAt))}</span>` : `<button data-pl="revoke" data-id="${esc(id)}" data-key="${esc(k.id)}">Revoke</button>`}</td></tr>`).join('')}
    </tbody></table><div class="grp" style="margin-top:8px"><button data-pl="newkey" data-id="${esc(id)}">New key</button></div>` : ''}`;
  }

  // ---------- sites ----------
  async function showSites() {
    document.title = 'Sites';
    const head = header(nav('') + '<h1>Sites</h1>');
    let sites: SiteSummary[];
    try { sites = await api.sites(); } catch (e) { $('#app').innerHTML = head + `<p class="err">${esc(errText(e))}</p>`; return; }
    const f = siteFilter.toLowerCase();
    const list = [...sites].sort((a, b) => Number(b.youRaced) - Number(a.youRaced) || a.name.localeCompare(b.name))
      .filter((s) => !f || `${s.name} ${s.location ?? ''}`.toLowerCase().includes(f));
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    $('#app').innerHTML = head + `
    <p class="lead">A site is a place where events are held. Its configurations hold the uploaders and race-sheet columns, so a new event there is ready to go.</p>
    <div class="panel"><form class="form" id="plSiteNew">
      <span class="lab">Add a site</span>
      <input name="name" placeholder="Name, e.g. Mangahao" required maxlength="80" aria-label="Site name">
      <input name="location" placeholder="Where (optional)" maxlength="200" aria-label="Location">
      <input name="timeZone" value="${esc(tz)}" maxlength="60" aria-label="Time zone" title="Time zone">
      <button class="on">Add</button>
    </form></div>
    <div class="panel"><input id="plSiteSearch" class="search" type="search" placeholder="Search sites" value="${esc(siteFilter)}" aria-label="Search sites"></div>
    ${list.length ? `<table class="evlist"><thead><tr><th>Site</th><th>Where</th><th>Configurations</th><th>Uploaders</th></tr></thead><tbody>
    ${list.map((s) => `<tr><td><a href="#/sites/${esc(s.id)}">${esc(s.name)}</a>${s.youRaced ? ' <span class="pill">you raced here</span>' : ''}</td><td>${esc(s.location ?? '')}</td><td>${esc(s.configs.map((c) => c.name).join(', ') || '–')}</td><td>${s.uploaderCount}</td></tr>`).join('')}
    </tbody></table>` : `<div class="evlist empty">${sites.length ? 'No sites match.' : 'No sites yet. Add one above.'}</div>`}`;
  }

  async function showSite(id: string) {
    const head = (t: string) => header(nav(' › <a href="#/sites">Sites</a>') + `<h1>${esc(t)}</h1>`);
    try { [site] = await Promise.all([api.site(id), load()]); } catch (e) { $('#app').innerHTML = head('Site') + `<p class="err">${esc(errText(e))}</p>`; return; }
    const d = site!, s = d.site;
    document.title = s.name;
    const can = d.canEditConfigs;
    const dis = can ? '' : ' disabled title="The site has a race on"';
    $('#app').innerHTML = head(s.name) + `
    ${d.busy ? `<div class="banner"><b>${esc(s.name)} has a race on</b>&nbsp;(${esc(d.busy.name)}${d.busy.lead ? `, run by ${esc(d.busy.lead)}` : ''}).&nbsp;${can ? 'You\'re on it, so you can still change the configurations.' : 'Its configurations can be changed again when it finishes.'}</div>` : ''}
    ${siteEditing ? `<div class="panel"><form class="form" id="plSiteEdit" data-id="${esc(id)}">
      <input name="name" value="${esc(s.name)}" required maxlength="80" aria-label="Name">
      <input name="location" value="${esc(s.location ?? '')}" placeholder="Where" maxlength="200" aria-label="Location">
      <input name="timeZone" value="${esc(s.timeZone ?? '')}" placeholder="Time zone" maxlength="60" aria-label="Time zone">
      <input name="notes" value="${esc(s.notes ?? '')}" placeholder="Notes" maxlength="2000" aria-label="Notes" style="min-width:18em">
      <button class="on">Save</button><button type="button" data-pl="siteEditCancel">Cancel</button></form></div>`
    : `<div class="panel"><div class="grp" style="flex-direction:column;align-items:flex-start;gap:4px">
      ${s.location ? `<div>${esc(s.location)}</div>` : ''}${s.timeZone ? `<div class="q">${esc(s.timeZone)}</div>` : ''}${s.notes ? `<div class="q">${esc(s.notes)}</div>` : ''}
      </div><span class="gap" style="flex:1"></span><button data-pl="siteEdit">Edit details</button></div>`}
    <h2 class="h2">Configurations</h2>
    ${d.configs.length ? d.configs.map((c) => configCard(c, dis)).join('') : '<p class="q">No configurations yet. Make one below; then a new event here can start from it.</p>'}
    <div class="panel"><span class="lab">New configuration</span>
      <button data-pl="cfgBlank"${dis}>Start from scratch</button><button data-pl="cfgFromEvent"${dis}>From one of your events</button><button data-pl="cfgCopyIn"${dis}>Copy from another site</button></div>
    <h2 class="h2">Uploaders used here</h2>
    ${d.uploaderIds.length ? `<table class="evlist"><tbody>${d.uploaderIds.map((uid) => { const u = allUploaders.find((x) => x.id === uid); return u ? `<tr><td><a href="#/uploaders/${esc(u.id)}">${esc(u.name)}</a></td><td>${esc(u.device ?? '')}</td><td>${status(u)}</td></tr>` : ''; }).join('')}</tbody></table>`
      : '<p class="q">None yet. An uploader\'s admins can add this site on the uploader\'s page, and uploaders in a configuration count too.</p>'}`;
  }

  function configCard(c: SiteConfig, dis: string): string {
    const esc2 = esc;
    return `<div class="cfg"><div class="cfghead"><div><b class="cfgname">${esc2(c.name)}</b> <span class="q">version ${c.version} · changed by ${esc2(c.updatedBy)}, ${esc2(ago(c.updatedAt))}</span></div>
      <div class="grp"><button class="on" data-pl="newEvent" data-cfg="${esc2(c.id)}">New event with this</button><button data-pl="cfgEdit" data-cfg="${esc2(c.id)}"${dis}>Edit</button><button data-pl="cfgHistory" data-cfg="${esc2(c.id)}">History</button><button data-pl="cfgCopyOut" data-cfg="${esc2(c.id)}">Copy to another site</button><button data-pl="cfgDelete" data-cfg="${esc2(c.id)}"${dis}>Delete</button></div></div>
      <p class="q" style="margin:4px 0">Uploaders: ${c.uploaderIds.map((u) => esc2(upName(u))).join(', ') || 'none'}</p>
      ${columnsTable(c.columns)}</div>`;
  }

  function columnsTable(cols: Column[]): string {
    if (!cols.length) return '<p class="q">No columns.</p>';
    return `<table class="evlist cols"><thead><tr><th>Column</th><th>Role</th><th>Channels, in priority order</th></tr></thead><tbody>
      ${cols.map((c) => `<tr${c.hidden ? ' class="q"' : ''}><td>${esc(c.name)}${c.hidden ? ' (hidden)' : ''}</td><td>${ROLE_TEXT[c.role]}</td><td>${c.channels.map((h, i) => `<span class="chip k${Math.min(i, 2)}" title="${KIND_TEXT[Math.min(i, 2)]}">${esc(upName(h.uploaderId))} ${esc(h.channel)}</span>`).join(' › ') || '–'}</td></tr>`).join('')}
    </tbody></table>`;
  }

  // ---------- organisations (network mode) ----------
  async function showOrganisations() {
    document.title = 'Organisations';
    const head = header(nav('') + '<h1>Organisations</h1>');
    try { orgs = await api.organisations(); } catch (e) { $('#app').innerHTML = head + `<p class="err">${esc(errText(e))}</p>`; return; }
    const f = orgFilter.toLowerCase();
    const mine = orgs.filter((o) => o.mine);
    const list = orgs.filter((o) => !f || o.name.toLowerCase().includes(f));
    const joinBtn = (o: Organisation) => o.mine ? `<button data-pl="orgLeave" data-org="${esc(o.id)}">Leave</button>` : `<button data-pl="orgJoin" data-org="${esc(o.id)}">Tag me in</button>`;
    $('#app').innerHTML = head + `
    <p class="lead">Organisations are tags for finding things, such as a club's uploaders. Tag yourself into your club, and its uploaders come up first when you choose one. They give nobody access to anything.</p>
    <div class="panel"><span class="lab">You're in</span>${mine.length ? mine.map((o) => `<span class="chip"><a href="#/organisations/${esc(o.id)}">${esc(o.name)}</a> <button class="x" data-pl="orgLeave" data-org="${esc(o.id)}" aria-label="Leave ${esc(o.name)}">×</button></span>`).join('') : '<span class="q">none yet</span>'}</div>
    <div class="panel"><form class="form" id="plOrgNew">
      <span class="lab">Create an organisation</span>
      <input name="name" placeholder="e.g. Wellington Canoe Club" required minlength="2" maxlength="80" aria-label="Organisation name">
      <button class="on">Create</button><span class="q">Search first: if it's already here, tag yourself in instead.</span>
    </form></div>
    <div class="panel"><input id="plOrgSearch" class="search" type="search" placeholder="Search organisations" value="${esc(orgFilter)}" aria-label="Search organisations"></div>
    ${list.length ? `<table class="evlist"><thead><tr><th>Organisation</th><th>People</th><th>Uploaders</th><th>Created by</th><th></th></tr></thead><tbody>
    ${list.map((o) => `<tr><td><a href="#/organisations/${esc(o.id)}">${esc(o.name)}</a>${o.mine ? ' <span class="pill">you</span>' : ''}</td><td>${o.memberCount}</td><td>${o.uploaderCount}</td><td>${esc(o.createdBy ?? '')}</td><td>${joinBtn(o)}</td></tr>`).join('')}
    </tbody></table>` : `<div class="evlist empty">${orgs.length ? 'No organisations match. Create it above.' : 'No organisations yet. Create one above.'}</div>`}`;
  }

  async function showOrganisation(id: string) {
    const head = (t: string) => header(nav(' › <a href="#/organisations">Organisations</a>') + `<h1>${esc(t)}</h1>`);
    let d;
    try { [d] = await Promise.all([api.organisation(id), load()]); } catch (e) { $('#app').innerHTML = head('Organisation') + `<p class="err">${esc(errText(e))}</p>`; return; }
    const o = d.organisation;
    document.title = o.name;
    const op = ctx.me()?.role === 'admin';
    const ups = d.uploaderIds.map((uid) => allUploaders.find((u) => u.id === uid)).filter((u) => !!u);
    $('#app').innerHTML = head(o.name) + `
    <div class="panel"><div class="grp"><span class="q">Created by ${esc(o.createdBy ?? 'someone who has left')}</span></div><span class="gap" style="flex:1"></span>
      <div class="grp">${o.mine ? `<button data-pl="orgLeave" data-org="${esc(o.id)}">Leave</button>` : `<button class="on" data-pl="orgJoin" data-org="${esc(o.id)}">Tag me in</button>`}</div></div>
    ${o.canRename ? `<div class="panel"><form class="form" id="plOrgRename" data-org="${esc(o.id)}"><span class="lab">Name</span><input name="name" value="${esc(o.name)}" required minlength="2" maxlength="80" aria-label="Name"><button>Rename</button>
      <span class="q">${op ? 'As an operator you can rename any organisation.' : 'Only you, as its creator, can rename it.'}</span></form></div>` : ''}
    <h2 class="h2">People</h2>
    <div class="panel"><div class="grp">${d.members.map((m) => `<span class="chip" style="padding-right:10px">${esc(m.name)}</span>`).join('') || '<span class="q">Nobody yet.</span>'}</div></div>
    <h2 class="h2">Uploaders</h2>
    <p class="q">Uploaders looked after by people in this organisation.</p>
    ${ups.length ? `<table class="evlist"><tbody>${ups.map((u) => `<tr><td><a href="#/uploaders/${esc(u.id)}">${esc(u.name)}</a></td><td>${esc(u.device ?? '')}</td><td>${status(u)}</td></tr>`).join('')}</tbody></table>` : '<p class="q">None yet.</p>'}
    ${op ? `<h2 class="h2">Operators</h2>
    <div class="panel">${orgs.some((x) => x.id !== o.id) ? `<form class="form" id="plOrgMerge" data-org="${esc(o.id)}"><span class="lab">Merge into</span><select name="into" aria-label="Merge into">${orgs.filter((x) => x.id !== o.id).map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}</select><button>Merge</button>
      <span class="q">Everyone in ${esc(o.name)} is tagged into the other one, and ${esc(o.name)} goes.</span></form>` : ''}
      <span class="gap" style="flex:1"></span><button data-pl="orgDelete" data-org="${esc(o.id)}">Delete</button></div>` : ''}`;
  }

  // ---------- configuration editor ----------
  function startDraft(siteId: string, c: SiteConfig | null) {
    draft = c
      ? { siteId, configId: c.id, name: c.name, uploaderIds: [...c.uploaderIds], columns: structuredClone(c.columns), filter: '' }
      : { siteId, configId: null, name: '', uploaderIds: [], columns: [], filter: '' };
    renderEditor();
  }

  function renderEditor() {
    const d = draft!;
    document.title = 'Configuration';
    const ups = likelyFirst(allUploaders, ctx.me(), { chosen: d.uploaderIds, site: site?.uploaderIds ?? [], orgs: myOrgs() });
    const f = d.filter.toLowerCase();
    const shown = ups.filter((u) => d.uploaderIds.includes(u.id) || !f || `${u.name} ${u.device ?? ''} ${u.organisations.map((o) => o.name).join(' ')}`.toLowerCase().includes(f)).slice(0, f ? 50 : 12);
    const chosen = d.uploaderIds.map((id) => allUploaders.find((u) => u.id === id)).filter((u) => !!u);
    $('#app').innerHTML = header(nav(` › <a href="#/sites">Sites</a> › <a href="#/sites/${esc(d.siteId)}">${esc(site?.site.name ?? 'Site')}</a>`) + `<h1>${d.configId ? 'Edit configuration' : 'New configuration'}</h1>`) + `
    <div class="panel"><span class="lab">Name</span><input data-ed="name" value="${esc(d.name)}" placeholder="e.g. Wired shed" maxlength="80" aria-label="Configuration name" style="min-width:16em"></div>
    <h2 class="h2">Uploaders</h2>
    <div class="panel" style="flex-direction:column;align-items:stretch">
      <input data-ed="filter" class="search" type="search" placeholder="Find another uploader" value="${esc(d.filter)}" aria-label="Find an uploader">
      <div class="srcs">${shown.map((u) => `<label><input type="checkbox" data-ed="up" value="${esc(u.id)}"${d.uploaderIds.includes(u.id) ? ' checked' : ''}> <b>${esc(u.name)}</b> <span class="q">${esc(u.device ?? '')}</span> ${status(u)}</label>`).join('') || '<span class="q">No uploaders match.</span>'}</div>
    </div>
    <h2 class="h2">Columns</h2>
    <p class="q">Each column takes its time from its channels in priority order: primary, then backup, then button. Impulses within a second count as one crossing.</p>
    <table class="evlist edcols"><thead><tr><th>Column</th><th>Role</th><th>Channels</th><th>Hidden</th><th></th></tr></thead><tbody>
    ${d.columns.map((c, i) => `<tr>
      <td><input data-ed="cname" data-i="${i}" value="${esc(c.name)}" maxlength="40" aria-label="Column name"></td>
      <td><select data-ed="role" data-i="${i}" aria-label="Role">${ROLES.map((r) => `<option value="${r}"${c.role === r ? ' selected' : ''}>${ROLE_TEXT[r]}</option>`).join('')}</select></td>
      <td>${c.channels.map((h, j) => `<span class="chip k${Math.min(j, 2)}" title="${KIND_TEXT[Math.min(j, 2)]}">${esc(upName(h.uploaderId))} ${esc(h.channel)} <button class="x" data-pl="chRm" data-i="${i}" data-j="${j}" aria-label="Remove channel">×</button></span>`).join(' › ')}
        ${chosen.length ? `<span class="chadd"><select data-ch-up="${i}" aria-label="Uploader">${chosen.map((u) => `<option value="${esc(u.id)}">${esc(u.name)}</option>`).join('')}</select><input data-ch-name="${i}" placeholder="C0" size="4" aria-label="Channel" autocomplete="off" title="A channel, e.g. C0 or just 0; Enter adds it"><button data-pl="chAdd" data-i="${i}">Add</button></span>` : '<span class="q">Choose an uploader first</span>'}</td>
      <td><input type="checkbox" data-ed="hidden" data-i="${i}"${c.hidden ? ' checked' : ''} aria-label="Hidden"></td>
      <td class="acts"><button data-pl="colUp" data-i="${i}"${i ? '' : ' disabled'} aria-label="Move up">↑</button><button data-pl="colDown" data-i="${i}"${i < d.columns.length - 1 ? '' : ' disabled'} aria-label="Move down">↓</button><button data-pl="colRm" data-i="${i}">Remove</button></td>
    </tr>`).join('')}
    </tbody></table>
    <div class="grp" style="margin-top:8px"><button data-pl="colAdd">Add column</button><button data-pl="colShed" title="Start C0 › C1 › C2, Split 1 C3, Split 2 C4, Finish C5 › C6 › C7 on the first uploader">Shed preset</button></div>
    <div class="grp" style="margin-top:18px"><button class="on" data-pl="edSave">Save</button><button data-pl="edCancel">Cancel</button></div>`;
  }

  let saving = false;
  async function saveDraft() {
    const d = draft!;
    if (saving) return;
    if (!d.name.trim()) { toast('Give the configuration a name'); return; }
    const content = { name: d.name.trim(), uploaderIds: d.uploaderIds, columns: d.columns };
    saving = true;
    try {
      if (d.configId) await api.saveConfig(d.siteId, d.configId, content);
      else await api.createConfig(d.siteId, content);
      toast('Saved. New events here start from it; events already made keep their own copy.');
      draft = null;
      // The editor shares the site's address, so show the site page directly.
      if (location.hash === `#/sites/${d.siteId}`) void showSite(d.siteId);
      else location.hash = `#/sites/${d.siteId}`;
    } catch (e) { toast(errText(e)); } finally { saving = false; }
  }

  // ---------- dialogs ----------
  const field = (label: string, html: string) => `<label class="lab" style="display:block;margin:10px 0 4px">${label}</label>${html}`;
  // Today at the site, which may not be today here.
  const today = () => todayIn(site?.site.timeZone);

  function newEventDlg(configId: string) {
    const d = site!, c = d.configs.find((x) => x.id === configId)!;
    ask(`New event at ${d.site.name}`, `<p class="q">It starts with its own copy of <b>${esc(c.name)}</b>: ${plural(c.columns.length, 'column')}, ${plural(c.uploaderIds.length, 'uploader')}.</p>
      ${field('Name', `<input id="plEvName" value="${esc(d.site.name)} club race" maxlength="120" style="width:100%">`)}${field('Date', `<input id="plEvDate" type="date" value="${today()}">`)}`, 'Create', () => {
      const name = $<HTMLInputElement>('#plEvName').value.trim() || `${d.site.name} race`;
      void api.create({ name, date: $<HTMLInputElement>('#plEvDate').value || undefined, siteId: d.site.id, configId })
        .then((r) => { location.hash = `#/events/${r.event.id}`; }, (x) => toast(errText(x)));
    });
  }

  async function fromEventDlg() {
    let list: EventSummary[];
    try { list = await api.list(); } catch (e) { toast(errText(e)); return; }
    if (!list.length) { toast("You aren't on any events yet"); return; }
    ask('Configuration from an event', `<p class="q">Takes the event's current uploaders and columns.</p>
      ${field('Event', `<select id="plFromEv" style="width:100%">${list.map((e) => `<option value="${esc(e.id)}">${esc(e.name)}${e.date ? ` (${esc(e.date)})` : ''}</option>`).join('')}</select>`)}
      ${field('Name', `<input id="plCfgName" placeholder="e.g. Wired shed" maxlength="80" style="width:100%">`)}`, 'Make it', () => {
      const name = $<HTMLInputElement>('#plCfgName').value.trim() || 'From an event';
      void api.createConfig(site!.site.id, { fromEvent: $<HTMLSelectElement>('#plFromEv').value, name })
        .then(() => { toast('Configuration made'); void showSite(site!.site.id); }, (x) => toast(errText(x)));
    });
  }

  async function copyInDlg() {
    let sites: SiteSummary[];
    try { sites = await api.sites(); } catch (e) { toast(errText(e)); return; }
    const opts = sites.filter((s) => s.id !== site!.site.id).flatMap((s) => s.configs.map((c) => `<option value="${esc(c.id)}">${esc(s.name)} › ${esc(c.name)}</option>`));
    if (!opts.length) { toast('No other site has a configuration yet'); return; }
    ask('Copy a configuration from another site', `<p class="q">Then swap in your own uploaders if you need to.</p>${field('Copy', `<select id="plCopyFrom" style="width:100%">${opts.join('')}</select>`)}`, 'Copy', () => {
      void api.createConfig(site!.site.id, { copyFrom: $<HTMLSelectElement>('#plCopyFrom').value })
        .then(() => { toast('Copied'); void showSite(site!.site.id); }, (x) => toast(errText(x)));
    });
  }

  async function copyOutDlg(configId: string) {
    let sites: SiteSummary[];
    try { sites = await api.sites(); } catch (e) { toast(errText(e)); return; }
    const others = sites.filter((s) => s.id !== site!.site.id);
    if (!others.length) { toast('Add the other site first'); return; }
    const c = site!.configs.find((x) => x.id === configId)!;
    ask(`Copy ${c.name} to another site`, `${field('Site', `<select id="plCopyTo" style="width:100%">${others.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}</select>`)}
      ${field('Name there', `<input id="plCopyName" value="${esc(c.name)}" maxlength="80" style="width:100%">`)}`, 'Copy', () => {
      const to = $<HTMLSelectElement>('#plCopyTo').value;
      void api.createConfig(to, { copyFrom: configId, name: $<HTMLInputElement>('#plCopyName').value.trim() || c.name })
        .then(() => { location.hash = `#/sites/${to}`; }, (x) => toast(errText(x)));
    });
  }

  async function historyDlg(configId: string) {
    const d = site!;
    try {
      const vs = await api.configVersions(d.site.id, configId);
      ask('History', `<p class="q">Every change is kept. Restoring makes a new version; events already made keep their own copy.</p>
        <table class="evlist"><tbody>${vs.map((v, i) => `<tr><td>Version ${v.version}</td><td>${esc(v.createdBy)}</td><td>${esc(new Date(v.createdAt).toLocaleString())}</td>
        <td class="q">${esc(v.note ?? `${v.name}: ${v.columns.length} columns`)}</td><td>${i && d.canEditConfigs ? `<button type="button" data-pl="restore" data-cfg="${esc(configId)}" data-v="${v.version}">Restore</button>` : i ? '' : '<span class="q">current</span>'}</td></tr>`).join('')}</tbody></table>`, 'Close', () => {});
    } catch (e) { toast(errText(e)); }
  }

  // ---------- events ----------
  const run = (p: Promise<unknown>, done: string, then: () => void) => void p.then(() => { if (done) toast(done); then(); }, (x) => toast(errText(x)));

  document.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-pl]');
    if (!t) return;
    const a = t.dataset.pl!, id = t.dataset.id ?? '', cfg = t.dataset.cfg ?? '', i = Number(t.dataset.i);
    const again = () => void route(location.hash);
    switch (a) {
      case 'copykey': if (newKey) void copy(newKey.key.key, 'the key'); return;
      case 'identify': startIdentify(); return;
      case 'identifyStop': identifying?.(); identifying = null; identified.clear(); renderUploaders(header(nav('') + '<h1>Uploaders</h1>')); return;
      case 'keyForm': keyForm = true; renderUploaders(header(nav('') + '<h1>Uploaders</h1>')); return;
      case 'hidekey': newKey = null; again(); return;
      case 'clone':
        void ledger.cloneUploader(id).then((r) => { newKey = { name: r.uploader.name, key: r.key }; location.hash = `#/uploaders/${r.uploader.id}`; }, (x) => toast(errText(x)));
        return;
      case 'newkey':
        void ledger.createKey(id).then((k) => { newKey = { name: allUploaders.find((u) => u.id === id)?.name ?? 'this uploader', key: k }; again(); }, (x) => toast(errText(x)));
        return;
      case 'revoke':
        ask('Revoke this key?', '<p>An uploader using it can no longer send times. Make a new key first if it\'s still in use.</p>', 'Revoke', () => run(ledger.revokeKey(id, t.dataset.key!), 'Key revoked', again));
        return;
      case 'clearmissed':
        void ledger.clearMissed(id, ctx.actor() ?? undefined).then((u) => {
          toast('Missed impulses cleared. Any new gaps will still show.');
          if (!ctx.onUploaderChanged?.(u)) again();
        }, (x) => toast(errText(x)));
        return;
      case 'rmadmin': run(ledger.removeUploaderAdmin(id, t.dataset.user!), 'Admin removed', again); return;
      case 'unlink': run(api.unlinkUploader(t.dataset.site!, id), '', again); return;
      case 'siteEdit': siteEditing = true; again(); return;
      case 'siteEditCancel': siteEditing = false; again(); return;
      case 'newEvent': newEventDlg(cfg); return;
      case 'cfgBlank': startDraft(site!.site.id, null); return;
      case 'cfgEdit': startDraft(site!.site.id, site!.configs.find((c) => c.id === cfg)!); return;
      case 'cfgHistory': void historyDlg(cfg); return;
      case 'cfgCopyOut': void copyOutDlg(cfg); return;
      case 'cfgFromEvent': void fromEventDlg(); return;
      case 'cfgCopyIn': void copyInDlg(); return;
      case 'cfgDelete': {
        const c = site!.configs.find((x) => x.id === cfg)!;
        ask(`Delete ${c.name}?`, '<p>New events can no longer start from it. Events already made keep their own copy.</p>', 'Delete', () => run(api.deleteConfig(site!.site.id, cfg), `${c.name} deleted`, again));
        return;
      }
      case 'orgJoin': run(api.joinOrganisation(t.dataset.org!), 'Tagged in', again); return;
      case 'orgLeave': run(api.leaveOrganisation(t.dataset.org!), 'Left', again); return;
      case 'orgDelete': {
        const o = orgs.find((x) => x.id === t.dataset.org);
        ask(`Delete ${o?.name ?? 'this organisation'}?`, '<p>Everyone is untagged from it. Nothing else changes: organisations give no access to anything.</p>', 'Delete',
          () => run(api.deleteOrganisation(t.dataset.org!), 'Deleted', () => { location.hash = '#/organisations'; }));
        return;
      }
      case 'restore':
        $<HTMLDialogElement>('#ask').close();
        run(api.restoreConfig(site!.site.id, cfg, Number(t.dataset.v)), 'Restored as a new version', again);
        return;
    }
    if (!draft) return;
    const d = draft;
    switch (a) {
      case 'colAdd': d.columns.push({ id: crypto.randomUUID(), name: `Column ${d.columns.length + 1}`, role: d.columns.length ? 'finish' : 'start', channels: [], hidden: false }); break;
      case 'colShed': {
        const up = d.uploaderIds[0];
        if (!up) { toast('Choose an uploader first'); return; }
        if (d.uploaderIds.length > 1) toast(`Shed preset uses ${upName(up)}. Change any channel's uploader afterwards.`);
        const ch = (...n: number[]) => n.map((x) => ({ uploaderId: up, channel: 'C' + x }));
        d.columns = [
          { id: crypto.randomUUID(), name: 'Start', role: 'start', channels: ch(0, 1, 2), hidden: false },
          { id: crypto.randomUUID(), name: 'Split 1', role: 'split', channels: ch(3), hidden: false },
          { id: crypto.randomUUID(), name: 'Split 2', role: 'split', channels: ch(4), hidden: false },
          { id: crypto.randomUUID(), name: 'Finish', role: 'finish', channels: ch(5, 6, 7), hidden: false },
        ];
        break;
      }
      case 'colRm': d.columns.splice(i, 1); break;
      case 'colUp': [d.columns[i - 1], d.columns[i]] = [d.columns[i]!, d.columns[i - 1]!]; break;
      case 'colDown': [d.columns[i + 1], d.columns[i]] = [d.columns[i]!, d.columns[i + 1]!]; break;
      case 'chRm': d.columns[i]!.channels.splice(Number(t.dataset.j), 1); break;
      case 'chAdd': {
        const up = $<HTMLSelectElement>(`[data-ch-up="${i}"]`).value;
        const raw = $<HTMLInputElement>(`[data-ch-name="${i}"]`).value.trim();
        const ch = /^\d+$/.test(raw) ? `C${raw}` : raw.toUpperCase();
        if (!/^[A-Za-z0-9_-]{1,16}$/.test(ch)) { toast('A channel is letters and digits, e.g. C0'); return; }
        if (d.columns.some((c) => c.channels.some((h) => h.uploaderId === up && h.channel === ch))) { toast(`${upName(up)} ${ch} is already in a column`); return; }
        if (d.columns[i]!.channels.length >= 8) { toast('A column takes up to 8 channels'); return; }
        d.columns[i]!.channels.push({ uploaderId: up, channel: ch });
        renderEditor();
        // Ready for the next channel: type C0, Enter, C1, Enter...
        refocus(`[data-ch-name="${i}"]`);
        return;
      }
      case 'edSave': void saveDraft(); return;
      case 'edCancel': draft = null; void showSite(d.siteId); return;
      default: return;
    }
    renderEditor();
  });

  document.addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.id === 'plUpSearch') { upFilter = t.value; void showUploaders().then(() => refocus('#plUpSearch')); return; }
    if (t.id === 'plSiteSearch') { siteFilter = t.value; void showSites().then(() => refocus('#plSiteSearch')); return; }
    if (t.id === 'plOrgSearch') { orgFilter = t.value; void showOrganisations().then(() => refocus('#plOrgSearch')); return; }
    if (!draft || !t.dataset.ed) return;
    const i = Number(t.dataset.i);
    if (t.dataset.ed === 'name') draft.name = t.value;
    else if (t.dataset.ed === 'cname') draft.columns[i]!.name = t.value.slice(0, 40);
    else if (t.dataset.ed === 'filter') { draft.filter = t.value; renderEditor(); refocus('[data-ed="filter"]'); }
  });

  document.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement;
    if (!draft || !t.dataset.ed) return;
    const i = Number(t.dataset.i);
    if (t.dataset.ed === 'role') draft.columns[i]!.role = t.value as Role;
    else if (t.dataset.ed === 'hidden') draft.columns[i]!.hidden = t.checked;
    else if (t.dataset.ed === 'up') {
      if (t.checked) { if (draft.uploaderIds.length >= 16) { toast('Up to 16 uploaders'); t.checked = false; return; } draft.uploaderIds.push(t.value); }
      else {
        draft.uploaderIds = draft.uploaderIds.filter((x) => x !== t.value);
        for (const c of draft.columns) c.channels = c.channels.filter((h) => h.uploaderId !== t.value);
      }
      renderEditor();
    }
  });

  function refocus(sel: string) {
    const el = document.querySelector<HTMLInputElement>(sel);
    if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  }

  // Enter in a channel box adds it, like pressing Add.
  document.addEventListener('keydown', (e) => {
    const t = e.target as HTMLInputElement;
    if (e.key !== 'Enter' || !draft || t.dataset.chName === undefined) return;
    e.preventDefault();
    document.querySelector<HTMLButtonElement>(`[data-pl="chAdd"][data-i="${t.dataset.chName}"]`)?.click();
  });

  document.addEventListener('submit', (e) => {
    const f = e.target as HTMLFormElement;
    const data = new FormData(f);
    const str = (k: string) => String(data.get(k) ?? '').trim();
    const opt = (k: string) => str(k) || null;
    switch (f.id) {
      case 'plUpNew':
        e.preventDefault();
        void ledger.createUploader({ name: str('name'), device: opt('device') })
          .then((r) => { newKey = { name: r.uploader.name, key: r.key }; location.hash = `#/uploaders/${r.uploader.id}`; }, (x) => toast(errText(x)));
        return;
      case 'plPair':
        e.preventDefault();
        void ledger.claimPairing({ code: str('code'), ...(str('name') ? { name: str('name') } : {}) })
          .then((u) => { pairCode = ''; toast(`${u.name} added. It starts sending times in a few seconds.`); location.hash = `#/uploaders/${u.id}`; }, (x) => toast(errText(x)));
        return;
      case 'plPairLink':
        e.preventDefault();
        void ledger.claimPairing({ code: str('code'), ...(str('name') ? { name: str('name') } : {}) }).then(showPaired, (x) => toast(errText(x)));
        return;
      case 'plPairTo':
        e.preventDefault();
        run(ledger.claimPairing({ code: str('code'), uploaderId: f.dataset.id! }), 'Connected. It has its own key to this uploader.', () => void showUploader(f.dataset.id!));
        return;
      case 'plUpEdit':
        e.preventDefault();
        run(ledger.updateUploader(f.dataset.id!, { name: str('name'), device: opt('device'), description: opt('description') }), 'Saved', () => void showUploader(f.dataset.id!));
        return;
      case 'plAdmin':
        e.preventDefault();
        run(ledger.addUploaderAdmin(f.dataset.id!, str('email')), 'Admin added', () => void showUploader(f.dataset.id!));
        return;
      case 'plLink':
        e.preventDefault();
        if (str('site')) run(api.linkUploader(str('site'), f.dataset.id!), '', () => void showUploader(f.dataset.id!));
        return;
      case 'plOrgNew':
        e.preventDefault();
        void api.createOrganisation(str('name')).then((o) => { location.hash = `#/organisations/${o.id}`; }, (x) => toast(errText(x)));
        return;
      case 'plOrgRename':
        e.preventDefault();
        run(api.renameOrganisation(f.dataset.org!, str('name')), 'Renamed', () => void showOrganisation(f.dataset.org!));
        return;
      case 'plOrgMerge': {
        e.preventDefault();
        const into = str('into');
        if (!into) return;
        const from = orgs.find((x) => x.id === f.dataset.org)?.name, to = orgs.find((x) => x.id === into)?.name;
        ask(`Merge ${from} into ${to}?`, `<p>Everyone in ${esc(from)} is tagged into ${esc(to)}, and ${esc(from)} is deleted. This can't be undone.</p>`, 'Merge',
          () => run(api.mergeOrganisation(f.dataset.org!, into), 'Merged', () => { location.hash = `#/organisations/${into}`; }));
        return;
      }
      case 'plSiteNew':
        e.preventDefault();
        void api.createSite({ name: str('name'), location: opt('location'), timeZone: opt('timeZone') })
          .then((s) => { location.hash = `#/sites/${s.id}`; }, (x) => toast(errText(x)));
        return;
      case 'plSiteEdit':
        e.preventDefault();
        run(api.updateSite(f.dataset.id!, { name: str('name'), location: opt('location'), timeZone: opt('timeZone'), notes: opt('notes') }), 'Saved', () => { siteEditing = false; void showSite(f.dataset.id!); });
        return;
    }
  });

  /**
   * A pairing link from an uploader (network mode): only the code and a name, with no menu, since
   * whoever follows it may be setting up a race in another app. Then where to go next.
   */
  function showPair(code: string) {
    document.title = 'Add an uploader';
    $('#app').innerHTML = `<div class="gate"><h1>Add an uploader</h1><form id="plPairLink" class="panel gatef">
      <p>Add the uploader showing this code to your account. You look after it from then on.</p>
      <label class="lab" for="plPairCode">Pairing code</label><input id="plPairCode" name="code" class="code" value="${esc(code.toUpperCase())}" required maxlength="20" autocomplete="off">
      <label class="lab" for="plPairName">Name (optional)</label><input id="plPairName" name="name" maxlength="100" placeholder="e.g. Mangahao finish">
      <p class="q">Leave the name empty to keep the one the uploader has.</p>
      <div class="grp"><button class="on">Add</button></div></form></div>`;
  }

  async function showPaired(u: UploaderWithKeys) {
    const apps = await ctx.apps();
    const here = `#/uploaders/${esc(u.id)}`;
    $('#app').innerHTML = `<div class="gate"><h1>${esc(u.name)} added</h1><div class="panel gatef">
      <p>It starts sending times in a few seconds.</p>
      ${apps.length ? '<p class="q">Running a canoe slalom race? Set it up in the slalom app: this uploader is there too.</p>' : ''}
      <div class="grp">${apps.map((a) => `<a class="btn btn-primary" href="${esc(a.url)}">Open ${esc(a.name)}</a>`).join('')}<a class="btn btn-secondary" href="${here}">${apps.length ? 'Carry on in the ledger' : 'See the uploader'}</a></div></div></div>`;
  }

  /** Show the page for this address, if it's one of ours. */
  function route(hash: string): boolean {
    let m: RegExpExecArray | null;
    identifying?.(); identifying = null; identified.clear();
    if (hash === '#/uploaders') { void showUploaders(); return true; }
    // The link an uploader prints with its pairing code (network mode shows showPair instead).
    if ((m = /^#\/pair\/([A-Za-z0-9-]{4,20})$/.exec(hash))) { pairCode = m[1]!.toUpperCase(); location.replace('#/uploaders'); return true; }
    if ((m = /^#\/uploaders\/([0-9a-f-]{36})$/.exec(hash))) { void showUploader(m[1]!); return true; }
    if ((m = /^#\/uploaders\/([0-9a-f-]{36})\/impulses$/.exec(hash))) { void showImpulses(m[1]!); return true; }
    if (hash === '#/sites') { void showSites(); return true; }
    if (ctx.mode() === 'network' && hash === '#/organisations') { void showOrganisations(); return true; }
    if (ctx.mode() === 'network' && (m = /^#\/organisations\/([0-9a-f-]{36})$/.exec(hash))) { void showOrganisation(m[1]!); return true; }
    if ((m = /^#\/sites\/([0-9a-f-]{36})$/.exec(hash))) { draft = null; void showSite(m[1]!); return true; }
    return false;
  }

  return { route, showPair };
}
