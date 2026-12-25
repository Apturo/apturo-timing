/**
 * The Dashboard: the home page. On a race day what matters is what's running and what's
 * broken, so it leads with races running now, then invitations, then anything that needs
 * looking at, then what's coming up. Your uploaders and the getting-started steps sit
 * beside them. It refreshes in the background while it's open.
 */
import type { User } from '@apturo-timing/auth/api';
import type { LedgerClient, UploaderWithKeys } from '@apturo-timing/ledger-client';
import { type ConsoleClient, type EventSummary, eventGroup, type Invitation, type LiveUploader, type SiteSummary } from '@apturo-timing/race-sheet';
import { ago, clearMissedBtn, clockText, isOnline, plural } from '@apturo-timing/uploader-pages';
import { esc, ICON, range, statusTags, tag } from './ui.js';

export interface DashboardContext {
  api: ConsoleClient;
  ledger: LedgerClient;
  bgApi: ConsoleClient;
  bgLedger: LedgerClient;
  me: () => User | null;
  mode: () => 'local' | 'network';
  actor: () => string;
  /** How many passkeys you have (network mode), or null if unknown. */
  passkeys: () => Promise<number | null>;
  /** True once: the first page shown after loading (local mode then opens a running race). */
  firstVisit: () => boolean;
}

interface Data {
  events: EventSummary[];
  invitations: Invitation[];
  uploaders: UploaderWithKeys[];
  live: LiveUploader[];
  sites: SiteSummary[];
  passkeys: number | null;
}

const REFRESH_MS = 15_000;
/** A device clock this far from real time is worth mentioning. */
const CLOCK_OFF_MS = 1000;

export function initDashboard(ctx: DashboardContext) {
  let shownAt = 0;

  async function load(bg: boolean): Promise<Data> {
    const [api, ledger] = bg ? [ctx.bgApi, ctx.bgLedger] : [ctx.api, ctx.ledger];
    const net = ctx.mode() === 'network';
    const [events, invitations, uploaders, live, sites, passkeys] = await Promise.all([
      api.list(),
      net ? api.invitations().catch(() => [] as Invitation[]) : Promise.resolve([] as Invitation[]),
      ledger.listUploaders(),
      api.liveUploaders().catch(() => [] as LiveUploader[]),
      api.sites().catch(() => [] as SiteSummary[]),
      net ? ctx.passkeys().catch(() => null) : Promise.resolve(null),
    ]);
    return { events, invitations, uploaders, live, sites, passkeys };
  }

  /** Yours: you're one of its admins (anyone's in local mode). */
  const mine = (u: UploaderWithKeys) => (ctx.mode() === 'local' ? true : u.admins.some((a) => a.id === ctx.me()?.id));

  async function show(): Promise<void> {
    document.title = 'Dashboard';
    const app = document.getElementById('app')!;
    const at = ++shownAt;
    app.innerHTML = `<div class="flex flex-col gap-8"><h1 class="t-greeting m-0">${greeting()}</h1><p class="m-0 text-sm text-muted">Loading…</p></div>`;
    let d: Data;
    try {
      d = await load(false);
    } catch (e) {
      if (at === shownAt) app.innerHTML = `<div class="flex flex-col gap-4"><h1 class="t-greeting m-0">${greeting()}</h1><p class="m-0 text-sm text-danger">Can't reach the ledger: ${esc(e instanceof Error ? e.message : e)}</p></div>`;
      return;
    }
    if (at !== shownAt || location.hash.replace(/^#\/?$/, '') !== '') return;
    if (ctx.firstVisit() && ctx.mode() === 'local') {
      // In local mode, go straight to the race that's running, if there's exactly one.
      const run = d.events.filter((e) => eventGroup(e) === 'running');
      if (run.length === 1) { location.replace(`#/events/${run[0]!.id}`); return; }
    }
    app.innerHTML = render(d);
    const tick = async () => {
      await new Promise((r) => setTimeout(r, REFRESH_MS));
      if (at !== shownAt || location.hash.replace(/^#\/?$/, '') !== '') return;
      try {
        const fresh = await load(true);
        if (at !== shownAt || location.hash.replace(/^#\/?$/, '') !== '') return;
        // Don't redraw under someone answering an invitation.
        if (!app.querySelector('button:disabled')) app.innerHTML = render(fresh);
      } catch { /* asleep or offline: try again */ }
      void tick();
    };
    void tick();
  }

  function greeting(): string {
    const h = new Date().getHours();
    const part = h < 5 ? 'Good evening' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
    const name = (ctx.me()?.displayName ?? ctx.actor()).trim().split(/\s+/)[0];
    return `${part}${name ? `, ${esc(name)}` : ''}`;
  }

  function render(d: Data): string {
    const now = new Date();
    const groups = new Map<string, EventSummary[]>();
    for (const e of d.events) groups.set(eventGroup(e, now), [...(groups.get(eventGroup(e, now)) ?? []), e]);
    const running = groups.get('running') ?? [];
    const upcoming = [...(groups.get('upcoming') ?? [])].sort((a, b) => (a.date ?? '9999').localeCompare(b.date ?? '9999'));
    const unfinished = (groups.get('unfinished') ?? []).filter((e) => ctx.mode() === 'local' || e.myRole === 'lead');
    const ups = d.uploaders.filter(mine);
    const liveOn = (id: string) => d.live.find((l) => l.uploaderId === id) ?? null;
    const issues = attention(d, ups, unfinished, liveOn);
    const net = ctx.mode() === 'network';

    const status = [
      running.length ? `${plural(running.length, 'race')} running now` : '',
      issues.length ? `${plural(issues.length, 'thing')} to look at` : 'nothing needs looking at',
      upcoming[0] ? `next event ${when(upcoming[0], now).replace(/^(Today|Tomorrow)$/, (w) => w.toLowerCase())}` : 'no events coming up',
    ].filter(Boolean).join(' · ');

    const head = `<div class="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div class="flex flex-col gap-1"><h1 class="t-greeting m-0">${greeting()}</h1><p class="m-0 text-sm text-muted">${esc(status[0]!.toUpperCase() + status.slice(1))}</p></div>
      <div class="flex flex-wrap gap-2"><a href="#/uploaders" class="btn btn-secondary no-underline">Pair an uploader</a><a href="#/events" class="btn btn-primary no-underline">${ICON.plus}New event</a></div>
    </div>`;

    const last = ups.filter((u) => u.lastImpulseAt).sort((a, b) => Date.parse(b.lastImpulseAt!) - Date.parse(a.lastImpulseAt!))[0];
    const online = ups.filter(isOnline).length;
    const tile = (href: string, icon: string, iconCls: string, figure: string, label: string) =>
      `<a href="${href}" class="card flex flex-col gap-3 p-4 no-underline hover:border-line-strong sm:p-5">
        <span class="flex size-9 items-center justify-center rounded-md ${iconCls}">${icon}</span>
        <div class="min-w-0"><p class="t-figure m-0 truncate">${figure}</p><p class="m-0 truncate text-sm text-muted">${label}</p></div></a>`;
    const tiles = `<section aria-label="Summary" class="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
      ${tile(upcoming[0] ? `#/events/${esc(upcoming[0].id)}` : '#/events', ICON.events, 'bg-coach-soft text-coach', upcoming[0] ? esc(when(upcoming[0], now)) : '–', upcoming[0] ? `Next event · ${esc(upcoming[0].name)}` : 'Next event')}
      ${tile('#/uploaders', ICON.uploaders, 'bg-clip-soft text-clip', `${online} <span class="text-base font-medium text-muted">/ ${ups.length}</span>`, `${net ? 'Your uploaders' : 'Uploaders'} online`)}
      ${tile(last ? `#/uploaders/${esc(last.id)}` : '#/uploaders', ICON.pulse, 'bg-raised text-muted', last ? esc(ago(last.lastImpulseAt)) : '–', last ? `Last impulse · ${esc(last.name)}` : 'Last impulse')}
      ${tile('#/events', ICON.play, 'bg-success-soft text-success', String(running.length), running.length === 1 ? 'Race running now' : 'Races running now')}
    </section>`;

    const section = (title: string, body: string, right = '') => `<section class="card flex flex-col gap-3 p-5">
      <div class="flex items-center justify-between gap-3"><h2 class="t-section m-0">${title}</h2>${right}</div>${body}</section>`;
    const link = (href: string, text: string) => `<a href="${href}" class="text-sm font-medium no-underline hover:underline">${text}</a>`;

    const racing = running.length ? section('Racing now', `<div class="flex flex-col gap-2">${running.map((e) => {
      const theirs = e.uploaderIds.length ? e.uploaderIds.map((id) => d.uploaders.find((u) => u.id === id)).filter((u): u is UploaderWithKeys => !!u) : null;
      return `<div class="flex flex-col gap-3 rounded-md bg-raised p-3 sm:flex-row sm:items-center">
        <div class="min-w-0 flex-1 flex flex-col gap-1.5">
          <p class="m-0 flex flex-wrap items-center gap-2 text-sm font-semibold">${esc(e.name)}${e.liveSetId ? tag('bg-success-soft text-success', 'Live', true) : tag('bg-track text-muted', 'Nothing live')}</p>
          <p class="m-0 text-[13px] text-muted">${[e.siteName, e.date, e.myRole].filter(Boolean).map(esc).join(' · ')}</p>
          ${theirs === null ? `<p class="m-0 text-[13px] text-muted">${ctx.mode() === 'local' ? 'Every uploader feeds it.' : 'No uploaders chosen yet.'}</p>`
            : `<div class="flex flex-col gap-1">${theirs.map((u) => `<p class="m-0 flex flex-wrap items-center gap-1.5 text-[13px]"><span class="font-medium">${esc(u.name)}</span>${statusTags(u)}</p>`).join('')}</div>`}
        </div>
        <a href="#/events/${esc(e.id)}" class="btn btn-primary no-underline">Open race sheet</a></div>`;
    }).join('')}</div>`) : '';

    const invites = d.invitations.length ? section('Invitations', `<div class="flex flex-col gap-2">${d.invitations.map((i) => `<div class="inv flex flex-col gap-3 rounded-md bg-raised p-3 sm:flex-row sm:items-center">
        <p class="m-0 min-w-0 flex-1 text-sm"><b>${esc(i.invitedBy ?? 'Someone')}</b> invited you to help run <b>${esc(i.eventName)}</b>${i.eventDate ? ` (${esc(i.eventDate)})` : ''} as ${i.role === 'lead' ? 'a lead' : 'an official'}.</p>
        <div class="flex gap-2"><button type="button" class="btn btn-secondary h-9" data-invno="${esc(i.id)}">Decline</button><button type="button" class="btn btn-primary h-9" data-invyes="${esc(i.id)}">Accept</button></div></div>`).join('')}
      <p class="m-0 text-xs text-muted">Only accept invitations from people you know.</p></div>`) : '';

    const needs = issues.length ? section('Needs attention', `<div class="flex flex-col gap-2">${issues.map((x) => `<div class="flex flex-col gap-3 rounded-md bg-raised p-3 sm:flex-row sm:items-center">
        <span class="hidden size-2 shrink-0 rounded-full ${x.serious ? 'bg-danger' : 'bg-shop'} sm:block" aria-hidden="true"></span>
        <div class="min-w-0 flex-1"><p class="m-0 text-sm font-semibold">${x.title}</p><p class="m-0 text-[13px] text-muted">${x.detail}</p></div>
        <div class="flex gap-2">${x.extra ?? ''}<a href="${x.href}" class="btn btn-secondary h-9 no-underline">${x.action}</a></div></div>`).join('')}</div>`,
      tag(issues.some((x) => x.serious) ? 'bg-danger-soft text-danger' : 'bg-shop-soft text-shop', plural(issues.length, 'issue'))) : '';

    const soon = section('Coming up', upcoming.length
      ? `<div class="flex flex-col gap-2">${upcoming.slice(0, 5).map((e) => `<a href="#/events/${esc(e.id)}" class="flex items-center gap-3 rounded-md bg-raised px-3 py-3 no-underline hover:bg-track">
          <span class="w-24 shrink-0 text-sm font-semibold">${esc(when(e, now))}</span>
          <span class="min-w-0 flex-1"><span class="block truncate text-sm font-semibold">${esc(e.name)}</span><span class="block truncate text-[13px] text-muted">${[e.date, e.siteName, e.myRole].filter(Boolean).map(esc).join(' · ') || 'No site yet'}</span></span>
          <span class="text-sm font-medium" aria-hidden="true">→</span></a>`).join('')}</div>`
      : `<div class="flex items-center gap-3 rounded-md bg-raised px-3 py-3"><p class="m-0 flex-1 text-sm text-muted">No events coming up. Create one${net ? ", or ask an event's lead to add you" : ''}.</p>${link('#/events', 'New event →')}</div>`,
      link('#/events', 'All events →'));

    const sortedUps = [...ups].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
    const yours = `<section class="card flex flex-col gap-3 p-5">
      <div class="flex items-center justify-between gap-3"><h2 class="t-overline m-0 text-subtle">${net ? 'Your uploaders' : 'Uploaders'}</h2>${link('#/uploaders', 'Manage →')}</div>
      ${sortedUps.length ? sortedUps.slice(0, 6).map((u) => `<a href="#/uploaders/${esc(u.id)}" class="flex flex-col gap-2 rounded-md bg-raised p-3 no-underline hover:bg-track">
          <span class="text-sm font-semibold">${esc(u.name)}</span>
          <span class="flex flex-wrap gap-1.5">${statusTags(u, liveOn(u.id))}</span>
          <span class="text-xs text-muted">${[u.device, u.status ? `checked in ${ago(u.status.checkedInAt)}` : null, `last impulse ${ago(u.lastImpulseAt)}`].filter(Boolean).map(esc).join(' · ')}</span></a>`).join('')
        + (sortedUps.length > 6 ? `<p class="m-0 text-xs text-muted">and ${sortedUps.length - 6} more</p>` : '')
        : `<p class="m-0 text-sm text-muted">None yet. Start Apturo Uploader on the computer beside your timing device, or Apturo Uploader on an iPhone, then type its pairing code on the Uploaders page.</p>`}
    </section>`;

    return `<div class="flex flex-col gap-8">${head}${tiles}
      <div class="flex flex-col gap-6 lg:flex-row lg:items-start">
        <div class="flex min-w-0 flex-1 flex-col gap-6">${racing}${invites}${needs}${soon}</div>
        <aside class="flex w-full flex-col gap-6 lg:w-[340px] lg:shrink-0">${yours}${setup(d, ups)}</aside>
      </div></div>`;
  }

  /** Problems first, then online, then the rest. */
  const rank = (u: UploaderWithKeys) => {
    const s = u.status;
    if (s && ((s.online && s.deviceConnected === false) || s.missed.length)) return 0;
    return isOnline(u) ? 1 : 2;
  };

  interface Issue { title: string; detail: string; href: string; action: string; serious: boolean; extra?: string }

  function attention(d: Data, ups: UploaderWithKeys[], unfinished: EventSummary[], liveOn: (id: string) => LiveUploader | null): Issue[] {
    const out: Issue[] = [];
    for (const u of ups) {
      const s = u.status;
      const at = `#/uploaders/${esc(u.id)}`;
      const live = liveOn(u.id);
      if (s?.online && s.deviceConnected === false) {
        out.push({ title: `${esc(u.name)} can't reach its device`, detail: [u.device, `last impulse ${ago(u.lastImpulseAt)}`, "check the cable and that it's on"].filter(Boolean).map(esc).join(' · '), href: at, action: 'Open uploader', serious: true });
      }
      if (live && !isOnline(u)) {
        out.push({ title: `${esc(u.name)} is offline but live on ${esc(live.eventName)}`, detail: esc(`Its times can't reach the race sheet. Last checked in ${s ? ago(s.checkedInAt) : 'never'}.`), href: `#/events/${esc(live.eventId)}`, action: 'Open race sheet', serious: true });
      }
      // One item per uploader, however many gaps, with one Clear for them all.
      const gaps = s?.missed ?? [];
      if (gaps.length) {
        const n = gaps.reduce((t, g) => t + g.to - g.from + 1, 0);
        const when = gaps.map((g) => ago(g.noticedAt)).join(', ');
        out.push({ title: `${esc(u.name)} missed impulses ${gaps.map(range).join(', ')}`, detail: esc(`${plural(n, 'impulse')} the device fired never reached the uploader (${when}). Find them in the device's memory or printout, or clear the warning if they don't matter.`), href: at, action: 'Open uploader', serious: true, extra: clearMissedBtn(u, esc, 'btn btn-secondary h-9') });
      }
      const off = s?.online ? s.clockOffsetMs : null;
      if (off !== null && off !== undefined && Math.abs(off) > CLOCK_OFF_MS) {
        out.push({ title: `${esc(u.name)}'s clock is ${esc(clockText(u) ?? '')}`, detail: 'Run times are fine. Sync it if the time of day matters, or before racing with a second device.', href: at, action: 'Open uploader', serious: false });
      }
    }
    for (const e of unfinished) {
      out.push({ title: `${esc(e.name)} was never finished`, detail: esc(`${e.date ?? 'No date'}: check its times, then press Finish event so it's kept read-only.`), href: `#/events/${esc(e.id)}`, action: 'Open', serious: false });
    }
    if (d.passkeys === 1) {
      out.push({ title: 'You have only one passkey', detail: "Add one on another device, so losing this one doesn't lock you out.", href: '#/account', action: 'Add a passkey', serious: false });
    }
    return out;
  }

  function setup(d: Data, ups: UploaderWithKeys[]): string {
    const net = ctx.mode() === 'network';
    const home = [...d.sites].sort((a, b) => Number(b.youRaced) - Number(a.youRaced))[0];
    const steps: [boolean, string, string][] = [
      [ups.length > 0, 'Pair an uploader', '#/uploaders'],
      [d.sites.length > 0, 'Add the site where you race', '#/sites'],
      [d.sites.some((x) => x.configCount > 0), home ? `Set up ${esc(home.name)}'s race-sheet columns` : 'Set up a site\'s race-sheet columns', home ? `#/sites/${esc(home.id)}` : '#/sites'],
      [d.events.length > 0, 'Create your first event', '#/events'],
      ...(net && d.passkeys !== null ? [[d.passkeys >= 2, 'Add a backup passkey', '#/account'] as [boolean, string, string]] : []),
    ];
    const done = steps.filter(([ok]) => ok).length;
    if (done === steps.length) return '';
    return `<section class="card flex flex-col gap-3 p-5">
      <div class="flex items-center justify-between gap-3"><h2 class="t-overline m-0 text-subtle">Getting started</h2><span class="text-xs font-medium text-muted">${done} of ${steps.length}</span></div>
      <div class="h-1.5 overflow-hidden rounded-full bg-track" role="progressbar" aria-label="Getting started" aria-valuemin="0" aria-valuemax="${steps.length}" aria-valuenow="${done}"><div class="h-full rounded-full bg-success" style="width:${Math.round((100 * done) / steps.length)}%"></div></div>
      <ul class="m-0 flex list-none flex-col gap-1 p-0 text-sm">${steps.map(([ok, text, href]) => ok
        ? `<li class="flex items-center gap-2.5 py-1 text-muted">${ICON.done}<span class="line-through">${text}</span><span class="sr-only">(done)</span></li>`
        : `<li class="flex items-center gap-2.5 py-1">${ICON.todo}<a href="${href}" class="no-underline hover:underline">${text}</a></li>`).join('')}</ul>
    </section>`;
  }

  return { show };
}

/** "Today", "Tomorrow", "Sat 27 Dec" (in the event's own time zone), or "No date". */
function when(e: EventSummary, now: Date): string {
  if (!e.date) return 'No date';
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: e.timeZone ?? undefined, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const days = Math.round((Date.parse(e.date) - Date.parse(today)) / 86_400_000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days > 1 && days < 7) return new Date(`${e.date}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'long', timeZone: 'UTC' });
  return new Date(`${e.date}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}
