/**
 * Your races (`#/`): the next one on a card of its own, then the ones coming up (soonest first)
 * and the finished ones (latest first), with a search. New race and Download a race are at the
 * top, so they stay in reach however many races there are.
 */
import { type RaceDraft, type RaceListItem, SlalomError } from '@apturo-timing/slalom-client';
import { newRaceSteps } from './newrace.js';
import { $, app, dateIn, day, days, esc, shell } from './shell.js';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Today (YYYY-MM-DD) where a race is held, or here if it doesn't say. */
function todayIn(timeZone: string | null): string {
  try { return new Date().toLocaleDateString('en-CA', timeZone ? { timeZone } : {}); } catch { return new Date().toLocaleDateString('en-CA'); }
}
const daysFrom = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
/** Its last day has gone, and nothing is live. One without a date is still coming up. */
const finished = (e: RaceListItem) => !e.liveSetId && !!e.date && (e.endDate ?? e.date) < todayIn(e.timeZone);
const place = (e: RaceListItem) => e.venue || e.siteName || '';

/** When a race is, in words: Today, Tomorrow, In 5 days. */
function soon(e: RaceListItem): string {
  if (e.liveSetId) return 'Racing now';
  const n = daysFrom(todayIn(e.timeZone), e.date!);
  return n <= 0 ? 'Today' : n === 1 ? 'Tomorrow' : `In ${n} days`;
}

/** Where a race is up to, from what it has: nothing is said about what it doesn't have. */
function status(e: RaceListItem): { tone: string; text: string; sub: string } {
  const size = [e.sets ? plural(e.sets, 'run') : '', e.boats ? plural(e.boats, 'boat') : ''].filter(Boolean).join(', ');
  if (e.liveSetId) return { tone: 'text-success', text: 'Racing now', sub: size };
  if (finished(e)) return { tone: 'text-muted', text: 'Finished', sub: size };
  if (e.published && e.entriesState === 'open') return { tone: 'text-success', text: 'Entries open', sub: `${e.entered} entered, close ${day(dateIn(e.entriesCloseAt!, e.timeZone), false)}` };
  if (e.published && e.entriesState === 'closed') return { tone: 'text-muted', text: 'Entries closed', sub: `${e.entered} entered` };
  return { tone: 'text-muted', text: '', sub: size };
}

function dayBox(date: string | null, big = false): string {
  if (!date) return `<div class="day${big ? ' big' : ''}">No date</div>`;
  const d = new Date(`${date}T12:00:00Z`);
  const f = (o: Intl.DateTimeFormatOptions) => d.toLocaleDateString('en-NZ', { timeZone: 'UTC', ...o });
  return `<div class="day${big ? ' big' : ''}" aria-label="${esc(day(date))}"><span aria-hidden="true">${f({ weekday: 'short' })}<b>${f({ day: 'numeric' })}</b>${f({ month: 'short' })}${big ? '' : ` ${date.slice(0, 4)}`}</span></div>`;
}

function nextCard(e: RaceListItem): string {
  const facts = [e.endDate && e.endDate !== e.date ? days(e.date, e.endDate) : '', place(e), e.boats ? plural(e.boats, 'boat') : '', e.boats ? 'start list made' : ''].filter(Boolean).join(' · ');
  return `<section aria-label="Next race" class="panel nextrace">${dayBox(e.date, true)}
    <div class="grow1"><span class="text-sm font-semibold text-success">${soon(e)}</span><h2 class="font-display text-2xl font-bold leading-tight">${esc(e.name)}</h2>${facts ? `<span class="q">${esc(facts)}</span>` : ''}</div>
    <div class="flex flex-wrap gap-2"><a class="btn" href="#/events/${e.id}/setup">Setup</a><a class="btn" href="#/events/${e.id}">Open run sheet</a></div></section>`;
}

function row(e: RaceListItem): string {
  const s = status(e);
  const to = !finished(e) && e.published && e.entriesState === 'open' && !e.liveSetId ? `#/events/${e.id}/entries` : `#/events/${e.id}`;
  return `<li class="race">${dayBox(e.date)}
    <div class="grow1"><span class="font-display text-lg font-bold leading-tight">${esc(e.name)}</span>${place(e) ? `<span class="q">${esc(place(e))}</span>` : ''}</div>
    <div class="st">${s.text ? `<span class="text-sm font-medium ${s.tone}">${s.text}</span>` : ''}${s.sub ? `<span class="q">${esc(s.sub)}</span>` : ''}</div>
    <span class="q role">${e.myRole === 'lead' ? 'Lead' : e.myRole === 'official' ? 'Official' : ''}</span>
    <a class="btn" href="${to}" aria-label="Open ${esc(e.name)}">Open</a></li>`;
}

/** A New race left half way: only its maker sees it. */
function draftRow(d: RaceDraft): string {
  const steps = newRaceSteps(), at = Math.min(d.step, steps.length), name = d.answers.name.trim() || 'New race';
  return `<li class="race">${dayBox(d.answers.date || null)}
    <div class="grow1"><span class="font-display text-lg font-bold leading-tight">${esc(name)}</span>${d.answers.venue ? `<span class="q">${esc(d.answers.venue)}</span>` : ''}</div>
    <div class="st"><span class="text-sm font-medium text-amber">Not finished</span><span class="q">Step ${at} of ${steps.length}: ${esc(steps[at - 1]!.toLowerCase())}</span></div>
    <span class="role"><button class="link-btn" data-discard="${d.id}" aria-label="Discard ${esc(name)}">Discard</button></span>
    <a class="btn" href="#/new-race/${d.id}/${at}" aria-label="Finish setup: ${esc(name)}">Finish setup</a></li>`;
}

let tab: 'up' | 'past' = 'up';
let find = '';

export async function racesPage(): Promise<void> {
  const at = location.hash;
  let list: RaceListItem[] = [], drafts: RaceDraft[] = [];
  try { [list, drafts] = await Promise.all([shell.api().events(), shell.api().raceDrafts()]); } catch (e) { if (shell.signedOut(e)) return; shell.note(shell.errText(e), true); }
  if (location.hash !== at) return; // Already gone on to another page.
  const up = list.filter((e) => !finished(e)).sort((a, b) => Number(!!b.liveSetId) - Number(!!a.liveSetId) || (a.date ?? '9999').localeCompare(b.date ?? '9999') || a.name.localeCompare(b.name));
  const past = list.filter(finished).sort((a, b) => b.date!.localeCompare(a.date!));
  const next = up[0] && (up[0].date || up[0].liveSetId) ? up[0] : null;
  app().innerHTML = shell.page(`<div class="flex max-w-[1040px] flex-col gap-6">
    <div class="flex flex-wrap items-center gap-3"><h1 class="m-0 w-full flex-auto font-display text-[32px] font-bold leading-tight sm:w-auto">Your races</h1>
      <button id="dlB" class="flex-auto sm:flex-none">Download a race…</button><a href="#/new-race" class="btn on flex-auto justify-center sm:flex-none">New race</a></div>
    ${next ? nextCard(next) : ''}
    ${list.length || drafts.length ? `<section aria-label="All your races" class="flex flex-col gap-3">
      <div class="flex flex-wrap items-center justify-between gap-3"><div class="pickone" role="group" aria-label="Show"><button data-tab="up"></button><button data-tab="past"></button></div>
        <input id="findI" type="search" class="find" aria-label="Find a race" placeholder="Find a race" value="${esc(find)}" autocomplete="off"></div>
      <div id="raceRows" aria-live="polite"></div></section>`
    : `<p class="q">${shell.mode() === 'network' ? 'You\'re not on any races yet. Make one with New race, or open the officials\' link a race\'s lead sends you.' : 'No races yet. Make your first with New race.'}</p>`}
  </div>`, true);
  $('dlB').onclick = download;
  if (!list.length && !drafts.length) return;
  const draw = () => {
    const q = find.trim().toLowerCase();
    const hit = (l: RaceListItem[]) => l.filter((e) => `${e.name} ${e.venue} ${e.siteName ?? ''}`.toLowerCase().includes(q));
    // The next race has its card; a search looks at that one too.
    const open = [
      ...hit(q ? up : up.filter((e) => e !== next)).map((e) => ({ date: e.liveSetId ? '' : e.date ?? '9999', html: row(e) })),
      ...drafts.filter((d) => `${d.answers.name || 'New race'} ${d.answers.venue}`.toLowerCase().includes(q)).map((d) => ({ date: d.answers.date || '9999', html: draftRow(d) })),
    ].sort((a, b) => a.date.localeCompare(b.date));
    const lists = { up: open.map((x) => x.html), past: hit(past).map(row) };
    for (const b of app().querySelectorAll<HTMLButtonElement>('[data-tab]')) {
      const k = b.dataset.tab as 'up' | 'past';
      b.textContent = `${k === 'up' ? 'Coming up' : 'Finished'} (${lists[k].length})`;
      b.setAttribute('aria-pressed', String(k === tab));
    }
    const shown = lists[tab];
    $('raceRows').innerHTML = shown.length ? `<ul class="races">${shown.join('')}</ul>`
      : `<p class="q panel">${q ? `No races match “${esc(find.trim())}”.` : tab === 'up' ? `No ${next ? 'other ' : ''}races coming up.` : 'No finished races yet.'}</p>`;
  };
  $('raceRows').onclick = (e) => {
    const d = drafts.find((x) => x.id === (e.target as HTMLElement).closest<HTMLElement>('[data-discard]')?.dataset.discard);
    if (!d) return;
    shell.dialog(`Discard ${d.answers.name.trim() || 'this unfinished race'}?`, '<p>It hasn\'t been created, so only your answers so far are deleted.</p>', 'Discard', async () => {
      try { await shell.api().removeRaceDraft(d.id); } catch (x) { if (!shell.signedOut(x)) shell.note(shell.errText(x), true); return false; }
      void racesPage();
    });
  };
  for (const b of app().querySelectorAll<HTMLButtonElement>('[data-tab]')) b.onclick = () => { tab = b.dataset.tab as 'up' | 'past'; draw(); };
  $<HTMLInputElement>('findI').oninput = (e) => { find = (e.target as HTMLInputElement).value; draw(); };
  draw();
}

/** A race with online entries, timed on this computer: its lead's download link brings it here. */
function download(): void {
  shell.dialog('Download a race', `<p class="q">For a race with online entries, timed here at the course. Its lead copies the download link from the race's Entries page on the hosted app (slalom.apturo.app). This brings its details, classes, entries and start list; never dates of birth or email addresses. Download it again before the race to get late entries.</p>
    <label class="f">Download link<input name="link" required placeholder="https://slalom.apturo.app/v1/download/sd_…" autocomplete="off"></label>`, 'Download', async (f) => {
    const link = (f.elements.namedItem('link') as HTMLInputElement).value.trim();
    if (!link) return false;
    try {
      const r = await shell.api().downloadEvent(link);
      shell.note(`Downloaded, with ${r.added} entries${r.startList ? ' and the start list' : ''}.`);
      location.hash = `#/events/${r.eventId}/entries`;
    } catch (e) {
      if (shell.signedOut(e)) return;
      const id = e instanceof SlalomError && (e.body as { eventId?: string } | undefined)?.eventId;
      shell.note(shell.errText(e), true);
      if (id) { location.hash = `#/events/${id}/entries`; return; }
      return false;
    }
  });
}
