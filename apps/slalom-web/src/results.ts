/**
 * Results: a race's own tab (`#/events/<id>/results`), kept up to date while it's open, and the
 * same tables on the public event page. Everything shown is worked out by `raceResults` in
 * slalom-rules: each run, and the overall result the race type asks for.
 */
import { type EventDetail, SlalomClient } from '@apturo-timing/slalom-client';
import { eventResults, laterRounds, MISSED_RUN, raceType, type ResultCell, type ResultRow, type ResultView } from '@apturo-timing/slalom-rules';
import { $, app, esc, shell } from './shell.js';

type Row = ResultRow & { bib: string; name: string | null; club: string };
/** What's chosen on the page: a view (the first, until one is) and a class (all). */
export interface Chosen { view: string | null; cls: string | null }

const PLAIN: Record<ResultCell['state'], string> = { time: '', out: '', wait: 'to come', course: 'on course', DNF: 'DNF', DSQ: 'DSQ', DNS: 'DNS' };
const and = (l: string[]) => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} and ${l.at(-1)}`);

function rule(v: ResultView, names: Map<string, string>): string {
  if (v.how === 'run') return 'Ranked by total: time plus penalties.';
  if (v.how === 'best') return 'Each paddler\'s best run counts. If two are level, the better other run decides.';
  if (v.how === 'sum') return `The runs are added together. A run missed or not finished counts as ${MISSED_RUN} seconds.`;
  return `Paddlers in the ${names.get(v.runs.at(-1)!) ?? 'last run'} come first, then everyone else by the last run they reached.`;
}

function status(c: ResultView['classes'][number], final: boolean): string {
  if (final) return '<span class="text-success">Final</span>';
  const runs = (n: number, what: string) => (n ? [`${n} ${n === 1 ? 'run' : 'runs'} ${what}`] : []);
  const left = [...runs(c.toCome, 'to come'), ...runs(c.unmarked, 'missing a gate')];
  return left.length ? `<span class="text-violet">Provisional: ${left.join(', ')}</span>` : '<span class="text-success">Complete</span>';
}

const missing = (x: ResultCell) => (x.open.length ? `<small class="text-violet">${x.open.length === 1 ? 'gate' : 'gates'} ${and(x.open.map(String))} not marked</small>` : '');
const sums = (x: ResultCell) => (x.state === 'time' ? `${esc(x.elapsed)}${x.pen ? ` + ${x.pen}` : ', clear'}` : x.missed ? `counts as ${MISSED_RUN}` : '');
const cell = (x: ResultCell) => `<span class="${x.counts ? 'counts' : 'text-muted'}">${x.state === 'time' ? esc(x.total) : PLAIN[x.state]}</span>`;
const tie = (r: Row) => (r.tie === 'split' ? '<small>level, split by the other run</small>' : r.tie === 'shared' ? '<small>level</small>' : '');
const splitBy = (v: ResultView, r: Row) => (v.how === 'staged' && r.tie === 'split' ? '<small>level, split by the round before</small>' : tie(r));
const outcome = (r: Row) => `<span class="${r.result === null ? 'text-muted' : 'counts'} res">${r.result === null ? PLAIN[r.state] : esc(r.result)}</span>`;

/** The views, class filter and tables. `find` says who a row is; `cls` names a class. */
export function resultsHtml(o: { views: ResultView[]; chosen: Chosen; runNames: Map<string, string>; cls: (id: string | null) => { name: string; title: string }; who: (r: ResultRow) => Row; /** Locked: these can't change any more. */ final?: (v: ResultView) => boolean; tools?: string; under?: (v: ResultView) => string }): string {
  const v = o.views.find((x) => x.id === o.chosen.view) ?? o.views[0]!;
  const hasCls = v.classes.some((c) => c.classId === o.chosen.cls);
  const shown = v.classes.filter((c) => !hasCls || c.classId === o.chosen.cls);
  const single = v.how === 'run';
  const heads = single ? ['Time', 'Pen'] : v.runs.map((id) => o.runNames.get(id) ?? '');
  const last = single ? 'Total' : v.how === 'best' ? 'Best' : v.how === 'sum' ? 'Combined' : 'Result';
  const table = (rows: Row[]) => `<table class="plain rcard-table"><thead><tr><th>Rank</th><th class="num">Bib</th><th>${rows.some((r) => r.name !== null) ? 'Paddler' : 'Club'}</th>${heads.map((h) => `<th class="num">${esc(h)}</th>`).join('')}<th class="num">${last}</th><th class="num">Behind</th></tr></thead><tbody>${rows.map((r) => `<tr>
      <td class="mono counts">${r.rank ?? '–'}</td><td class="num text-muted">${esc(r.bib)}</td><td><b>${esc(r.name ?? (r.club || '—'))}</b>${r.name !== null && r.club ? `<small>${esc(r.club)}</small>` : ''}</td>
      ${single ? `<td class="num text-muted">${esc(r.cells[0]!.elapsed)}</td><td class="num text-muted">${r.cells[0]!.state === 'time' ? r.cells[0]!.pen : ''}${missing(r.cells[0]!)}</td>` : r.cells.map((x) => `<td class="num">${cell(x)}<small>${sums(x)}</small>${missing(x)}</td>`).join('')}
      <td class="num">${outcome(r)}${splitBy(v, r)}</td><td class="num text-muted">${r.behind === null ? '' : `+${esc(r.behind)}`}</td></tr>`).join('')}</tbody></table>`;
  const list = (rows: Row[]) => `<ol class="rcard-list">${rows.map((r) => `<li><span class="mono counts">${r.rank ?? '–'}</span><span class="min-w-0"><b>${esc(r.name ?? (r.club || '—'))}</b><small>${r.name !== null && r.club ? `${esc(r.club)}, ` : ''}bib ${esc(r.bib)}</small></span>
      <span class="num">${outcome(r)}${r.behind === null ? '' : `<small>+${esc(r.behind)}</small>`}</span>
      <span class="runs">${single ? (r.cells[0]!.state === 'time' ? `<span class="text-muted">${sums(r.cells[0]!)}${missing(r.cells[0]!)}</span>` : '') : r.cells.map((x) => (x.state === 'out' ? '' : `<span>${cell(x)}${x.missed ? `<small>${sums(x)}</small>` : ''}${missing(x)}</span>`)).join('')}${splitBy(v, r)}</span></li>`).join('')}</ol>`;
  const chip = (attr: string, value: string, label: string, on: boolean, cls = 'cur') => `<button type="button" class="tab${on ? ` ${cls}` : ''}" ${attr}="${esc(value)}" aria-pressed="${on}">${esc(label)}</button>`;
  return `<div class="flex flex-col gap-4 results">
    <div class="flex flex-wrap items-center justify-between gap-3 noprint"><div class="flex flex-wrap gap-2" role="group" aria-label="Which result">${o.views.map((x) => chip('data-rview', x.id, x.name, x === v)).join('')}</div>${o.tools ?? ''}</div>
    <h2 class="printonly">${esc(v.name)}</h2>
    ${o.under?.(v) ?? ''}
    <p class="text-muted">${esc(rule(v, o.runNames))}</p>
    ${v.classes.length > 1 ? `<div class="flex flex-wrap gap-2 noprint" role="group" aria-label="Class">${chip('data-rcls', '*', 'All classes', !hasCls, 'soft')}${v.classes.map((c) => chip('data-rcls', c.classId ?? '', o.cls(c.classId).name, hasCls && c.classId === o.chosen.cls, 'soft')).join('')}</div>` : ''}
    ${shown.map((c) => {
    const n = o.cls(c.classId), rows = c.groups.reduce((a, g) => a + g.rows.length, 0);
    return `<section class="panel rcard"><div class="flex flex-wrap items-baseline gap-x-3 gap-y-1"><h3 class="font-display text-xl font-bold">${esc(n.name)}</h3><span class="text-muted">${n.title && n.title !== n.name ? `${esc(n.title)}, ` : ''}${rows} paddler${rows === 1 ? '' : 's'}</span><span class="flex-1"></span><span class="text-sm font-semibold">${status(c, !!o.final?.(v))}</span></div>
      ${c.groups.map((g) => { const who = g.rows.map(o.who); return `${g.notIn ? `<p class="notin">Not in the ${esc(g.notIn)}</p>` : ''}${table(who)}${list(who)}`; }).join('')}</section>`;
  }).join('') || `<p class="q">Nobody is in ${esc(v.name)} yet.</p>`}</div>`;
}

/** Choosing a view or a class redraws, with the button pressed still focused. */
export function wireResults(root: HTMLElement, chosen: Chosen, redraw: () => void): void {
  for (const b of root.querySelectorAll<HTMLButtonElement>('[data-rview], [data-rcls]')) {
    b.onclick = () => {
      if (b.dataset.rview !== undefined) chosen.view = b.dataset.rview;
      else chosen.cls = b.dataset.rcls === '*' ? null : b.dataset.rcls || null;
      const same = b.dataset.rview !== undefined ? `[data-rview="${b.dataset.rview}"]` : `[data-rcls="${b.dataset.rcls}"]`;
      redraw();
      document.querySelector<HTMLElement>(same)?.focus({ preventScroll: true });
    };
  }
}

// ---------- the race's Results tab ----------

let stream: EventSource | null = null;
/** Leaving the page: stop following the race. */
export function leaveResults(): void { stream?.close(); stream = null; }

/** The next round with nobody in it, once everything before it is finished. */
function roundWaiting(d: EventDetail, views: ResultView[]): { id: string; name: string; from: string } | null {
  const i = d.sets.findIndex((s) => !d.runs.some((r) => r.setId === s.id));
  if (i < 1 || !laterRounds(d.event.raceType, d.sets).includes(d.sets[i]!)) return null;
  const before = d.sets.slice(0, i).map((s) => views.find((v) => v.id === s.id)!);
  return before.every((v) => v.classes.length && v.classes.every((c) => !c.toCome)) ? { id: d.sets[i]!.id, name: d.sets[i]!.name, from: d.sets[i - 1]!.name } : null;
}

export async function resultsPage(eventId: string, background: () => SlalomClient, canLead: (d: EventDetail) => boolean): Promise<void> {
  leaveResults();
  const chosen: Chosen = { view: null, cls: null };
  let d: EventDetail;
  const here = () => location.hash === `#/events/${eventId}/results`;
  const draw = () => {
    const views = eventResults(d), runs = new Map(d.runs.map((r) => [r.id, r])), cls = new Map(d.classes.map((c) => [c.id, c.name]));
    const any = d.runs.some((r) => r.status) || d.results.some((r) => r.total !== null);
    const type = raceType(d.event.raceType), lead = canLead(d) && !!d.page, next = roundWaiting(d, views);
    const counts = lead && d.sets.length > 1 && type?.group === 'Club race'
      ? `<div class="flex flex-wrap gap-2 noprint" role="group" aria-label="How the runs count">${([['best', 'Best run'], ['combined', 'Combined']] as const).map(([id, label]) => `<button type="button" class="tab${(type.id === 'combined') === (id === 'combined') ? ' soft' : ''}" data-how="${id}" aria-pressed="${(type.id === 'combined') === (id === 'combined')}">${label}</button>`).join('')}</div>` : '';
    const under = (v: ResultView) => `${next ? `<div class="panel noprint" style="border-color:var(--ap-violet)"><div class="flex flex-wrap items-center justify-between gap-3"><b>${esc(next.from)} finished, and nobody is in ${esc(next.name)} yet.</b><a class="btn on" href="#/events/${eventId}/results/through/${next.id}">Choose who goes through</a></div></div>` : ''}${v.how === 'best' || v.how === 'sum' ? counts : ''}${!type && d.sets.length > 1 ? `<p class="q noprint">There's no overall result, as this race's type isn't set.${lead ? ` <a href="#/events/${eventId}/page">Choose it on the Event page</a>.` : ''}</p>` : ''}`;
    const scroll = window.scrollY;
    app().innerHTML = shell.racePage(d, 'results', !any
      ? `<div class="flex flex-col gap-2"><h2 class="part-title">Results</h2><p class="q">No results yet. They show here, and on the event page if it's published, as boats finish.</p></div>`
      : resultsHtml({
        views, chosen, runNames: new Map(d.sets.map((s) => [s.id, s.name])), cls: (id) => ({ name: (id && cls.get(id)) || 'No class', title: '' }),
        final: (v) => v.runs.every((id) => !!d.sets.find((s) => s.id === id)?.lockedAt),
        who: (r) => { const x = runs.get(r.runId)!; return { ...r, bib: x.bib, name: x.name, club: x.club }; },
        tools: `<div class="flex flex-wrap gap-2">${d.event.published && d.event.slug ? `<a class="btn" href="#/e/${esc(d.event.slug)}/live" target="_blank" rel="noopener">Live board</a>` : ''}<button type="button" id="rsPrint">Print</button></div>`, under,
      }));
    window.scrollTo(0, scroll);
    if (!any) return;
    wireResults(app(), chosen, draw);
    $('rsPrint').onclick = () => window.print();
    for (const b of app().querySelectorAll<HTMLButtonElement>('[data-how]')) b.onclick = () => void setHow(b.dataset.how as 'best' | 'combined');
  };
  const load = async (quiet: boolean) => {
    const next = await (quiet ? background() : shell.api()).event(eventId);
    if (!here()) return;
    d = next;
    // Someone is choosing with the keyboard: keep them where they were.
    const at = (document.activeElement as HTMLElement | null)?.dataset;
    draw();
    const again = at?.rview !== undefined ? `[data-rview="${at.rview}"]` : at?.rcls !== undefined ? `[data-rcls="${at.rcls}"]` : at?.how !== undefined ? `[data-how="${at.how}"]` : '';
    if (again) document.querySelector<HTMLElement>(again)?.focus({ preventScroll: true });
  };
  /** How the runs count, for the race: everyone sees it, the public page too. */
  const setHow = async (how: 'best' | 'combined') => {
    if (d.event.raceType === how) return;
    const { publishedAt: _p, suggestedClose: _s, ...page } = d.page!;
    try {
      await shell.api().setEventPage(eventId, { ...page, raceType: how });
      shell.note(how === 'best' ? 'Each paddler\'s best run counts now, for everyone.' : 'The runs are added together now, for everyone.');
    } catch (e) { if (shell.signedOut(e)) return; shell.note(shell.errText(e), true); }
    await load(false).catch(() => undefined);
  };
  try { await load(false); } catch (e) {
    if (!shell.signedOut(e)) app().innerHTML = shell.page(`<div class="panel"><p>${esc(shell.errText(e))}</p></div>`);
    return;
  }
  if (!here()) return;
  const es = new EventSource(`/v1/events/${eventId}/changes`);
  stream = es;
  let t: ReturnType<typeof setTimeout> | undefined;
  es.addEventListener('changed', () => { clearTimeout(t); t = setTimeout(() => { if (stream === es) void load(true).catch(() => undefined); }, 250); });
}

// ---------- on the public event page ----------

let polling: ReturnType<typeof setTimeout> | undefined;
export function leavePublicResults(): void { clearTimeout(polling); }

const EVERY = 6_000;
/** Fill the event page's results, and keep them up to date while it's being looked at. `watch`: the event is on about now. */
export function publicResults(slot: HTMLElement, slug: string, background: () => SlalomClient, cls: (id: string | null) => { name: string; title: string }, watch: boolean): void {
  leavePublicResults();
  const chosen: Chosen = { view: null, cls: null };
  let shown = '';
  const look = async () => {
    if (!slot.isConnected) return;
    if (!document.hidden) {
      try {
        const r = await background().publicResults(slug);
        if (!slot.isConnected) return;
        const now = JSON.stringify(r);
        if (now !== shown) {
          shown = now;
          // The results say how the runs count, as it is now.
          document.getElementById('raceKind')?.toggleAttribute('hidden', r.views.length > 0);
          const draw = () => {
            const at = (document.activeElement as HTMLElement | null)?.dataset;
            const watchLive = r.live || (watch && r.views.length) ? `<a class="btn on self-start" href="#/e/${esc(slug)}/live">Watch live</a>` : '';
            slot.innerHTML = r.views.length ? `<section class="flex flex-col gap-3"><div class="flex flex-wrap items-baseline gap-x-3"><h2 class="font-display text-xl font-semibold">${r.locked ? 'Final results' : 'Results'}</h2>${r.live ? `<span class="rstat"><span class="dot"></span>Live: ${esc(r.live)}</span>` : ''}</div>${watchLive}${resultsHtml({
              views: r.views, chosen, runNames: new Map(r.views.filter((v) => v.how === 'run').map((v) => [v.id, v.name])), cls, final: () => r.locked, who: (x) => x as Row,
            })}</section>` : r.live ? `<section class="flex flex-col gap-3"><p class="rstat"><span class="dot"></span>Live: ${esc(r.live)}. Results show here as boats finish.</p>${watchLive}</section>` : '';
            wireResults(slot, chosen, draw);
            const again = at?.rview !== undefined ? `[data-rview="${at.rview}"]` : at?.rcls !== undefined ? `[data-rcls="${at.rcls}"]` : '';
            if (again) slot.querySelector<HTMLElement>(again)?.focus({ preventScroll: true });
          };
          draw();
        }
      } catch { /* asleep or out of reach: try again */ }
    }
    if (watch && slot.isConnected) polling = setTimeout(() => void look(), EVERY);
  };
  void look();
}
