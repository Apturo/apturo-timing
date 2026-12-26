/**
 * The public side: the events list and each event's page, for anyone, signed in or not. One link
 * (and QR code) for an event's whole life: its details, then entries, the start list and results
 * as they happen. Most people who use the app only ever see this side, so nothing on it leads to
 * the organisers' pages, except for those who run or help with a race.
 */
import type { PublicEvent, PublicEventSummary } from '@apturo-timing/slalom-client';
import { raceType } from '@apturo-timing/slalom-rules';
import qrcode from 'qrcode-generator';
import { fillEnter } from './enter.js';
import { publicResults } from './results.js';
import { signInHere } from './place.js';
import { $, app, days, esc, isOrganiser, pageUrl, prose, shell, when } from './shell.js';

/** What the page shows about entries, in a few words. */
function entriesLine(e: { entries: PublicEvent['entries'] }, timeZone: string | null = null): string {
  if (e.entries.state === 'open') return `Entries close ${esc(when(e.entries.closesAt, timeZone))}`;
  if (e.entries.state === 'closed') return 'Entries closed';
  return '';
}

function card(e: PublicEventSummary): string {
  const entries = entriesLine(e);
  return `<a href="#/e/${esc(e.slug)}" class="panel flex flex-col gap-1 no-underline text-ink hover:border-line-strong">
    <span class="font-display text-lg font-semibold">${esc(e.name)}</span>
    <span class="text-sm text-muted">${esc(days(e.date, e.endDate))}${e.venue ? ` · ${esc(e.venue)}` : ''}</span>
    ${entries ? `<span class="text-sm ${e.entries.state === 'open' ? 'text-success' : 'text-muted'}">${entries}</span>` : ''}
  </a>`;
}

/** The organisers' way in, on the events list only: for people who don't have a link to Your races in the bar. */
function organisersDoor(): string {
  if (isOrganiser()) return '';
  return `<p class="q mt-10 border-t border-line pt-4">Running a race? ${shell.mode() === 'local' ? '<a href="#/">Open the organisers\' pages</a>' : '<button type="button" id="orgSignIn" class="linkb">Organisers sign in here</button>'}</p>`;
}

export async function eventsList(): Promise<void> {
  app().innerHTML = shell.publicPage('<p class="q">Loading…</p>');
  try {
    const l = await shell.api().publicEvents();
    app().innerHTML = shell.publicPage(`<h1 class="font-display text-3xl font-semibold">Events</h1>
      <p class="q mt-1">Canoe slalom races timed and scored with Apturo. Open one to see its details${l.upcoming.some((e) => e.entries.state === 'open') ? ', enter it' : ''} and, on the day, its start list and results.</p>
      <div class="mt-6 flex flex-col gap-2">${l.upcoming.map(card).join('') || '<p class="q">No events coming up.</p>'}</div>
      ${l.past.length ? `<h2 class="mt-10 font-display text-xl font-semibold">Past events</h2><div class="mt-3 flex flex-col gap-2">${l.past.map(card).join('')}</div>` : ''}
      ${organisersDoor()}`);
    document.getElementById('orgSignIn')?.addEventListener('click', () => signInHere('#/'));
  } catch (e) {
    app().innerHTML = shell.publicPage(`<div class="panel flex flex-col gap-2"><h1 class="font-display text-2xl font-semibold">Events</h1><p>${esc(shell.errText(e))}</p></div>`);
  }
}

export async function eventPage(slug: string): Promise<void> {
  app().innerHTML = shell.publicPage('<p class="q">Loading…</p>');
  try {
    render(await shell.api().publicEvent(slug), () => void eventPage(slug));
  } catch (e) {
    app().innerHTML = shell.publicPage(`<div class="panel flex flex-col gap-3"><h1 class="font-display text-2xl font-semibold">Event not found</h1><p>${esc(shell.errText(e))}</p><div><a href="#/events">All events</a></div></div>`);
  }
}

/** An event's page before it's published, for its own people. */
export async function previewPage(id: string): Promise<void> {
  app().innerHTML = shell.page('<p class="q">Loading…</p>');
  try {
    render(await shell.api().preview(id));
  } catch (e) {
    if (shell.signedOut(e)) return;
    app().innerHTML = shell.page(`<div class="panel flex flex-col gap-3"><h1 class="font-display text-2xl font-semibold">Can't show the page</h1><p>${esc(shell.errText(e))}</p></div>`);
  }
}

const section = (title: string, text: string) => (text.trim() ? `<section class="flex flex-col gap-2"><h2 class="font-display text-xl font-semibold">${esc(title)}</h2><div class="prose">${prose(text)}</div></section>` : '');

const h2 = (t: string) => `<h2 class="font-display text-xl font-semibold">${t}</h2>`;

function render(e: PublicEvent, rerender: () => void = () => undefined): void {
  const tz = e.timeZone;
  // Entering comes straight after the title: your paddlers (or Sign in to enter) while entries are open.
  const signedIn = shell.mode() === 'network' && !!shell.person();
  const entries = e.entries.state === 'open'
    ? `<section class="panel flex flex-col gap-1" aria-labelledby="enterH"><h2 id="enterH" class="font-display text-xl font-semibold">${signedIn ? 'Your paddlers' : 'Entries are open'}</h2><p class="q">Entries close ${esc(when(e.entries.closesAt, tz))}</p><div id="enterSlot" class="mt-2"></div></section>`
    : e.entries.state === 'closed'
      ? `<section class="panel flex flex-col gap-1" aria-labelledby="enterH"><h2 id="enterH" class="font-display text-xl font-semibold">${signedIn ? 'Your paddlers' : 'Entries closed'}</h2><p class="q">Entries closed ${esc(when(e.entries.closesAt, tz))}. Contact the organiser to enter late.</p>${signedIn ? '<div id="enterSlot" class="mt-2"></div>' : ''}</section>`
      : '';
  const classes = e.classes.length
    ? `<section class="flex flex-col gap-2">${h2('Classes')}<div class="overflow-x-auto"><table class="plain"><thead><tr><th>Class</th><th>Who can enter</th>${e.entries.state !== 'none' ? '<th class="num">Entered</th>' : ''}</tr></thead><tbody>${e.classes.map((c) => `<tr><td><b>${esc(c.name)}</b>${c.title !== c.name ? ` <span class="q">${esc(c.title)}</span>` : ''}</td><td>${esc(c.who)}${c.limit ? ` <span class="q">(up to ${c.limit})</span>` : ''}</td>${e.entries.state !== 'none' ? `<td class="num">${c.entered}</td>` : ''}</tr>`).join('')}</tbody></table></div></section>`
    : '';
  const anyEntered = e.classes.some((c) => c.entered);
  const enteredList = e.entries.state === 'none' || !anyEntered ? '' : e.hideNames
    ? `<section class="flex flex-col gap-2">${h2('Entered')}<p class="q">The organisers show only how many have entered each class (see Classes).</p></section>`
    : `<section class="flex flex-col gap-3">${h2('Entered')}${e.classes.filter((c) => c.list?.length).map((c) => `<div><h3 class="font-semibold">${esc(c.name)} <span class="q">${c.entered}</span></h3>
        <ol class="entered">${c.list!.map((x) => `<li>${esc(x.name)}${x.partner ? ` &amp; ${esc(x.partner)}` : ''}${x.club ? ` <span class="q">${esc(x.club)}</span>` : ''}</li>`).join('')}</ol></div>`).join('')}</section>`;
  const kind = raceType(e.raceType);
  const laptop = e.timedOnLaptop ? '<p class="q">Timed on a laptop at the course: results appear here once they\'re sent back.</p>' : '';
  // The start list: a table, and on phones two-line rows (name, then club), the first 7 until Show all.
  const SHOWN = 7;
  const sl = e.startList;
  const startList = sl
    ? `<section class="flex flex-col gap-2"><div class="flex flex-wrap items-baseline gap-x-2">${h2('Start list')}<span class="q">${esc(sl.setName)}, times can change</span></div>
      <table class="plain sl-table"><thead><tr><th class="num">Bib</th><th>Start</th><th>Class</th>${e.hideNames ? '' : '<th>Name</th>'}<th>Club</th></tr></thead><tbody>
      ${sl.rows.map((r) => `<tr><td class="num">${esc(r.bib)}</td><td class="mono">${esc(r.sched.slice(0, 8))}</td><td>${esc(r.className)}</td>${e.hideNames ? '' : `<td>${esc(r.name)}</td>`}<td>${esc(r.club)}</td></tr>`).join('')}
      </tbody></table>
      <ol class="sl-list" id="slList" aria-label="Start list">${sl.rows.map((r) => `<li><span class="mono bib" aria-label="Bib">${esc(r.bib)}</span><span class="mono t">${esc(r.sched.slice(0, 5))}</span>
        <span class="who">${e.hideNames ? `<span class="n">${esc(r.club || '—')}</span>` : `<span class="n">${esc(r.name)}</span>${r.club ? `<span class="c">${esc(r.club)}</span>` : ''}`}</span><span class="cl">${esc(r.className)}</span></li>`).join('')}</ol>
      ${sl.rows.length > SHOWN ? `<button id="slAll" class="sl-more">Show all ${sl.rows.length}</button>` : ''}</section>`
    : '';
  const yours = e.you
    ? `<a class="leadrow" href="#/events/${e.id}">${e.you.role === 'lead' ? 'You\'re a lead: run this race' : e.you.role ? 'You\'re an official: open the run sheet' : 'Open the run sheet'}</a>`
    : '';
  document.title = `${e.name} · Apturo Slalom`;
  app().innerHTML = (e.published ? shell.publicPage : shell.page)(`<article class="flex flex-col gap-6">
    ${e.published ? '' : `<div class="panel text-sm" style="border-color:var(--ap-amber)"><b>A draft.</b> Only this race's people can see it. Publish it from <a href="#/events/${e.id}/page">the event page's settings</a> to put it on the events list.</div>`}
    <header class="flex flex-col gap-1">
      <a href="#/events" class="text-sm">All events</a>
      <h1 class="font-display text-3xl font-semibold">${esc(e.name)}</h1>
      <p class="text-lg">${esc(days(e.date, e.endDate))}</p>
      ${e.venue ? `<p class="text-muted">${esc(e.venue)}${e.mapUrl ? ` · <a href="${esc(e.mapUrl)}" target="_blank" rel="noopener noreferrer nofollow">Map</a>` : ''}</p>` : ''}
      ${kind ? `<p id="raceKind" class="text-muted">${kind.group === 'Club race' ? 'Club race. ' : ''}${esc(kind.about)}.</p>` : ''}
    </header>
    ${e.published ? entries : ''}
    ${yours}
    <div id="resultsSlot" class="empty:hidden"></div>
    ${startList}
    ${laptop}
    ${section('About', e.description)}
    ${section('Programme', e.programme)}
    ${classes}
    ${enteredList}
    ${section('Fees', e.fees)}
    ${section('Contact', e.contact)}
    ${e.you && e.slug && e.published ? `<footer class="flex flex-wrap items-center gap-3 border-t border-line pt-4 text-sm"><span class="q">This page:</span><span class="mono break-all">${esc(pageUrl(e.slug))}</span><button id="pageQr">QR code</button><button id="pageCopy">Copy link</button></footer>` : ''}
  </article>`);
  if (e.entries.state !== 'none' && e.published) void fillEnter(e, rerender);
  if (e.published && e.slug && !e.timedOnLaptop) {
    const names = new Map(e.classes.map((c) => [c.id, c]));
    // Kept up to date from two days before to two days after (time zones, and races that run on).
    const now = Date.now(), margin = 2 * 86_400_000;
    const on = !!e.date && now > Date.parse(e.date) - margin && now < Date.parse(e.endDate ?? e.date) + margin;
    publicResults($('resultsSlot'), e.slug, () => shell.bgApi(), (id) => (id && names.get(id)) || { name: 'No class', title: '' }, on);
  }
  document.getElementById('slAll')?.addEventListener('click', (ev) => { $('slList').classList.add('all'); (ev.currentTarget as HTMLElement).remove(); });
  document.getElementById('pageQr')?.addEventListener('click', () => showQr(e));
  document.getElementById('pageCopy')?.addEventListener('click', () => void navigator.clipboard.writeText(pageUrl(e.slug!)).then(() => shell.note('Link copied.')));
}

/** The page's QR code, big enough to print or show at the course. */
function showQr(e: PublicEvent): void {
  const qr = qrcode(0, 'M');
  qr.addData(pageUrl(e.slug!));
  qr.make();
  const svg = qr.createSvgTag({ cellSize: 8, margin: 4, scalable: true });
  shell.dialog(e.name, `<div class="qr">${svg}</div><p class="q text-center">${esc(pageUrl(e.slug!))}</p>`, '', async () => true);
}
