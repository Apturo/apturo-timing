/**
 * The live board (`#/e/<slug>/live`): a race to watch on a phone, a computer or a big screen at
 * the course. The app sends what changes as it happens (`board.ts` in slalom-rules works it
 * out); between messages the clocks here run on their own.
 */
import type { BoardClassView, PublicBoard, PublicEvent } from '@apturo-timing/slalom-client';
import { compareSeconds } from '@apturo-timing/slalom-rules';
import { $, app, day, esc, shell } from './shell.js';

type Boat = BoardClassView['boats'][number];
type Row = BoardClassView['rows'][number];

/** A finish fills the panel this long, and a change of place shows this long. */
const VERDICT_MS = 6_000, MOVED_MS = 8_000;
const RETRY_MS = 8_000;
const still = matchMedia('(prefers-reduced-motion: reduce)');

let close: (() => void) | null = null;
export function leaveLive(): void { close?.(); close = null; }

const nth = (n: number) => `${n}${n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
const who = (x: { name: string | null; club: string; bib: string }) => x.name ?? (x.club || `Bib ${x.bib}`);
const clubOf = (x: { name: string | null; club: string }) => (x.name === null ? '' : x.club);
/** "+0.40" or "−0.38". */
const signed = (s: string) => (s.startsWith('-') ? `−${s.slice(1)}` : `+${s}`);
const penClass = (n: number) => (n >= 50 ? ' p50' : n ? ' p2' : '');
const pens = (n: number) => (n ? `+${n}` : '0');

export async function livePage(slug: string): Promise<void> {
  leaveLive();
  app().innerHTML = '<div class="lb"><main class="lbmain"><p class="lbsub">Loading…</p></main></div>';
  let e: PublicEvent;
  try { e = await shell.api().publicEvent(slug); } catch (err) {
    app().innerHTML = shell.publicPage(`<div class="panel flex flex-col gap-3"><h1 class="font-display text-2xl font-semibold">Event not found</h1><p>${esc(shell.errText(err))}</p><div><a href="#/events">All events</a></div></div>`);
    return;
  }
  if (location.hash !== `#/e/${slug}/live`) return;
  document.title = `Live: ${e.name} · Apturo Slalom`;
  const names = new Map(e.classes.map((c) => [c.id, c]));
  const cls = (id: string | null) => (id && names.get(id)) || { name: 'No class', title: 'No class' };

  let head: PublicBoard | null = null, ahead = 0, gone = false;
  const classes = new Map<string | null, BoardClassView>();
  /** The class picked; undefined follows whoever is on the course. */
  let picked: string | null | undefined;
  /** Finishes to show, and places changed (up is positive), each until a moment. */
  let finishes: { runId: string; classId: string | null; until: number }[] = [];
  const moved = new Map<string, { by: number; until: number }>();
  let expiry: ReturnType<typeof setTimeout> | undefined, frame = 0, retry: ReturnType<typeof setTimeout> | undefined, es: EventSource | null = null;

  app().innerHTML = `<div class="lb"><main class="lbmain">
    <header class="lbhead"><div class="min-w-0"><h1 class="lbd">${esc(e.name)}</h1><p class="lbsub" id="lbSub"></p></div><div class="lbtabs" id="lbTabs" role="group" aria-label="Class"></div></header>
    <div id="lbBody" class="lbbody"><div id="lbCourse"></div><div class="min-w-0"><ol id="lbRows" class="lbrows" aria-label="Places"></ol><div id="lbNext"></div></div></div>
    <footer class="lbfoot"><a href="#/e/${esc(slug)}">Event page and full results</a></footer></main></div>`;

  const order = () => (head?.order ?? []).map((id) => classes.get(id)).filter((c): c is BoardClassView => !!c);
  const begun = (c: BoardClassView) => c.boats.some((b) => b.state !== 'wait');
  const racing = (c: BoardClassView) => c.boats.some((b) => b.state === 'course');
  /** Who's on the course now; else whoever has just finished; else the class racing next; else the last. */
  const following = (): BoardClassView | undefined => {
    const all = order(), on = all.flatMap((c) => c.boats.filter((b) => b.state === 'course').map((b) => ({ c, at: b.startedAt ?? Infinity }))).sort((a, b) => a.at - b.at)[0];
    return on?.c ?? all.find((c) => c.classId === finishes.at(-1)?.classId) ?? all.find((c) => begun(c) && c.boats.some((b) => b.state === 'wait')) ?? all.find((c) => !begun(c)) ?? all.at(-1);
  };

  const splitsHtml = (b: Boat) => {
    const l = b.splits.flatMap((s, i) => (s ? [{ ...s, name: head!.splits[i]! }] : []));
    return l.length ? `<ul class="lbsplits">${l.map((s) => `<li><span>${esc(s.name)}</span><span class="lbd">${esc(s.time)}</span>${gap(s.gap)}</li>`).join('')}</ul>` : '';
  };
  const gap = (g: string | null) => (g === null ? '<b class="lbgap">first there</b>' : `<b class="lbgap ${compareSeconds(g, '0') < 0 ? 'fast' : compareSeconds(g, '0') > 0 ? 'slow' : ''}">${signed(g)}</b>`);
  const clock = (b: Boat, big: string) => `<span class="lbd ${big}"${b.startedAt === null ? '' : ` data-start="${b.startedAt}"`}>${b.startedAt === null ? 'On course' : ''}</span>`;

  const heroHtml = (b: Boat) => {
    const mark = new Map(b.marks.map((m) => [m.gate, m.value]));
    return `<section class="lbhero" aria-label="On the course"><p class="lbd lbname">${esc(who(b))}</p><p class="lbsub">Bib ${esc(b.bib)}${clubOf(b) ? `, ${esc(b.club)}` : ''}</p>
      <div class="lbtime">${clock(b, 'lbclock')}<span class="lbpen${penClass(b.pen)}"><span class="lbd">${pens(b.pen)}</span>penalties</span></div>
      ${b.startedAt === null ? '' : `<div class="lbbar" aria-hidden="true"><div data-bar="${b.runId}"></div></div><p class="lbsub" data-need="${b.runId}"></p>`}
      ${splitsHtml(b)}
      ${head!.gates ? `<div class="lbgates" role="img" aria-label="${b.marks.length} of ${head!.gates} gates judged, ${b.pen} seconds of penalties">${Array.from({ length: head!.gates }, (_, i) => { const v = mark.get(i + 1); return `<div><div class="lbpole${v === undefined ? '' : ` g${v}`}">${v || ''}</div>${i + 1}</div>`; }).join('')}</div>` : ''}</section>`;
  };
  const otherHtml = (b: Boat) => {
    const i = b.splits.findLastIndex((s) => !!s), s = b.splits[i];
    return `<section class="lbhero lbsmall"><div class="min-w-0"><div class="lbnm">${esc(who(b))}</div><span class="lbsub">${s ? `${esc(head!.splits[i])} ${gap(s.gap)}` : `Bib ${esc(b.bib)}${clubOf(b) ? `, ${esc(b.club)}` : ''}`}</span></div><div class="lbright"><span class="lbd lbpen${penClass(b.pen)}">${pens(b.pen)}</span>${clock(b, 'lbclock2')}</div></section>`;
  };
  const verdictHtml = (c: BoardClassView, b: Boat) => {
    const r = c.rows.find((x) => x.runId === b.runId), first = r?.rank === 1, sum = head!.how === 'sum';
    const detail = [`${b.total}${b.pen ? `, with ${b.pen} seconds of penalties` : ', a clear run'}`,
      sum && r?.result ? `${r.result} with the runs together` : head!.how === 'best' && r?.result && r.result !== b.total ? `their ${r.result} still counts` : '',
      b.open.length ? `${b.open.length === 1 ? 'gate' : 'gates'} ${b.open.join(', ')} still to come` : ''].filter(Boolean).join('. ');
    return `<section class="lbhero lbdone${first ? ' first' : ''}" role="status"><p class="lbd lbname">${esc(who(b))}</p><p class="lbd lbclock">${r?.rank ? (first ? 'Leads' : nth(r.rank)) : esc(b.total)}</p><p class="lbsay">${esc(`${detail}.`)}</p></section>`;
  };
  const rowHtml = (r: Row, just: boolean) => {
    const m = moved.get(r.runId), tag = m ? `<b>${m.by > 0 ? 'Up' : 'Down'} ${Math.abs(m.by)}</b>` : '';
    return `<li data-k="${r.runId}" class="${r.rank === 1 && r.result ? 'first' : ''}${just ? ' new' : ''}"><span class="lbd rk">${r.rank ?? '–'}</span><span class="min-w-0"><span class="lbnm">${esc(who(r))}</span><small>${[esc(clubOf(r)), `<span class="sm">${r.result ? (r.pen ? `+${r.pen}` : 'clear') : ''}</span>`].filter((x) => x && !x.endsWith('"></span>')).join('<span class="sm">, </span>')} ${tag}</small></span>
      <span class="pn">${r.result ? `<b>${pens(r.pen)}</b><small>pen</small>` : ''}</span><span class="lbd tt">${esc(r.result ?? r.state)}</span><small class="gp">${r.behind ? `+${esc(r.behind)}` : ''}</small></li>`;
  };

  /** Rows slide from where they were to where they are. */
  const setRows = (html: string) => {
    const box = $('lbRows'), was = new Map([...box.children].map((x) => [(x as HTMLElement).dataset.k, x.getBoundingClientRect().top]));
    const top = box.getBoundingClientRect().top;
    if (box.innerHTML === html) return;
    box.innerHTML = html;
    const by = box.getBoundingClientRect().top - top;
    if (still.matches) return;
    for (const x of box.children as HTMLCollectionOf<HTMLElement>) {
      const old = was.get(x.dataset.k), y = old === undefined ? null : old + by - x.getBoundingClientRect().top;
      if (y === null && was.size) x.animate([{ opacity: 0, transform: 'translateY(24px)' }, { opacity: 1, transform: 'none' }], { duration: 450, easing: 'ease-out' });
      else if (y) x.animate([{ transform: `translateY(${y}px)` }, { transform: 'none' }], { duration: 700, easing: 'cubic-bezier(.2,.8,.2,1)' });
    }
  };
  const put = (id: string, html: string) => { const x = $(id); if (x.innerHTML !== html) x.innerHTML = html; };

  const draw = () => {
    if (!head) return;
    const now = Date.now();
    finishes = finishes.filter((f) => f.until > now);
    for (const [k, m] of moved) if (m.until <= now) moved.delete(k);
    clearTimeout(expiry);
    const next = Math.min(...finishes.map((f) => f.until), ...[...moved.values()].map((m) => m.until));
    if (Number.isFinite(next)) expiry = setTimeout(draw, next - now + 20);

    const auto = following(), c = (picked === undefined ? undefined : classes.get(picked)) ?? auto;
    $('lbSub').innerHTML = [e.venue ? esc(e.venue) : esc(day(e.date)), head.run ? esc(head.run.name) : ''].filter(Boolean).join(', ') + (head.run?.live ? '<span class="lblive">Live</span>' : '');
    const said = (x: BoardClassView) => (racing(x) ? 'racing' : !begun(x) ? 'yet to come' : x.boats.some((b) => b.state === 'wait') ? 'under way' : 'finished');
    const tabs = order(), focused = (document.activeElement as HTMLElement | null)?.dataset.lbc;
    put('lbTabs', (picked !== undefined && auto && auto !== c ? '<button type="button" data-lbc="*" class="lbfollow" aria-pressed="false">Follow the racing</button>' : '')
      + (tabs.length > 1 ? tabs.map((x) => `<button type="button" data-lbc="${esc(x.classId ?? '')}" aria-pressed="${x === c}">${esc(cls(x.classId).name)} <span>${said(x)}</span></button>`) : []).join(''));
    for (const b of $('lbTabs').querySelectorAll<HTMLButtonElement>('button')) b.onclick = () => { picked = b.dataset.lbc === '*' ? undefined : b.dataset.lbc || null; draw(); };
    if (focused !== undefined && document.activeElement?.tagName !== 'BUTTON') $('lbTabs').querySelector<HTMLElement>(`[data-lbc="${focused}"]`)?.focus({ preventScroll: true });

    if (!c || !head.run) {
      $('lbBody').classList.add('one');
      put('lbCourse', `<section class="lbhero lbsoon"><p class="lbd">${head.laptop ? 'Not live' : gone ? 'Not on the web' : 'Yet to come'}</p><div class="lbstripe"></div><p class="lbsay">${head.laptop ? 'This race is timed on a laptop at the course, so it can\'t be followed here.' : gone ? 'The organisers have taken this event off the web.' : `${esc(day(e.date))}. The start list, times, penalties and places show here.`}</p></section>`);
      setRows(''); put('lbNext', '');
      tick();
      return;
    }
    const wait = c.boats.filter((b) => b.state === 'wait'), on = c.boats.filter((b) => b.state === 'course').sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0));
    const f = finishes.filter((x) => x.classId === c.classId).at(-1), done = f && c.boats.find((b) => b.runId === f.runId && b.state === 'time');
    const soon = !begun(c), first = c.boats[0]!.sched.slice(0, 5);
    const heroes = done ? on.map(otherHtml) : on.map((b, i) => (i ? otherHtml(b) : heroHtml(b)));
    const left = soon ? `<section class="lbhero lbsoon"><p class="lbd">Yet to come</p><div class="lbstripe"></div><p class="lbsay">${esc(cls(c.classId).title)}${first ? ` start at ${esc(first)}` : ' haven\'t started'}. Times, penalties and places show here as they race.</p></section>` : `${done ? verdictHtml(c, done) : ''}${heroes.join('')}`;
    // Nobody on the course: the places take the whole width.
    $('lbBody').classList.toggle('one', soon || !left);
    put('lbCourse', left);
    setRows(c.rows.map((r) => rowHtml(r, r.runId === f?.runId)).join(''));
    const shown = soon ? wait : wait.slice(0, 8);
    put('lbNext', wait.length ? `<section class="lbnext"><h2 class="lbd">${soon ? 'Start list' : 'Still to come'}</h2><ul>${shown.map((b) => `<li><span class="lbd">${esc(b.sched.slice(0, 5) || b.bib)}</span><span class="min-w-0"><b>${esc(who(b))}</b> <span>${esc(clubOf(b))}</span></span></li>`).join('')}</ul>${wait.length > shown.length ? `<p class="lbsub">And ${wait.length - shown.length} more</p>` : ''}</section>` : '');
    tick();
  };

  /** The running clocks, and how long each has left to take the lead. */
  const tick = () => {
    const now = Date.now() + ahead;
    for (const x of app().querySelectorAll<HTMLElement>('[data-start]')) {
      const s = Math.max(0, (now - Number(x.dataset.start)) / 1000);
      x.textContent = still.matches ? String(Math.floor(s)) : s.toFixed(1);
    }
    for (const x of app().querySelectorAll<HTMLElement>('[data-bar]')) {
      const b = [...classes.values()].flatMap((c) => c.boats).find((o) => o.runId === x.dataset.bar);
      if (!b || b.startedAt === null) continue;
      const lead = b.toLead === null ? null : Number(b.toLead), sofar = Math.max(0, now - b.startedAt) / 1000 + b.pen, left = (lead ?? 0) - sofar;
      x.style.width = lead === null || lead <= 0 ? '0' : `${Math.min(100, (sofar / lead) * 100)}%`;
      x.classList.toggle('late', left < 0);
      const need = app().querySelector<HTMLElement>(`[data-need="${b.runId}"]`)!;
      need.textContent = lead === null ? 'The first to finish takes the lead' : lead <= 0 ? 'Out of reach of the lead'
        : b.leads ? (left > 0 ? `Leads already, ${left.toFixed(1)} seconds left to go faster` : 'Leads already')
          : left > 0 ? `${left.toFixed(1)} seconds left to take the lead` : `${(-left).toFixed(1)} seconds behind the lead`;
    }
  };
  const run = () => { tick(); frame = still.matches ? window.setTimeout(run, 1000) : requestAnimationFrame(run); };

  const take = (b: PublicBoard) => {
    ahead = b.now - Date.now();
    const sameRun = head?.run?.id === b.run?.id, now = Date.now();
    if (!sameRun) { classes.clear(); finishes = []; moved.clear(); picked = undefined; }
    head = b;
    for (const c of b.classes) {
      const was = classes.get(c.classId);
      if (was) {
        const before = new Map(was.boats.map((x) => [x.runId, x.state])), rank = new Map(was.rows.map((r) => [r.runId, r.rank]));
        for (const x of c.boats) if (x.state === 'time' && before.get(x.runId) === 'course') finishes.push({ runId: x.runId, classId: c.classId, until: now + VERDICT_MS });
        for (const r of c.rows) { const o = rank.get(r.runId); if (o && r.rank && o !== r.rank) moved.set(r.runId, { by: o - r.rank, until: now + MOVED_MS }); }
      }
      classes.set(c.classId, c);
    }
    draw();
  };

  const connect = () => {
    es = new EventSource(`/v1/public/events/${encodeURIComponent(slug)}/live/changes`);
    es.addEventListener('board', (m) => take(JSON.parse((m as MessageEvent<string>).data) as PublicBoard));
    es.addEventListener('gone', () => { gone = true; es?.close(); if (head) { head = { ...head, run: null, order: [], classes: [] }; draw(); } });
    // The browser reconnects by itself unless it was refused (the app is starting, say): then try again.
    es.onerror = () => { if (es?.readyState === EventSource.CLOSED && !gone) { clearTimeout(retry); retry = setTimeout(connect, RETRY_MS); } };
  };
  // A phone or screen that's watching stays on.
  let lock: { release(): Promise<void> } | null = null;
  const awake = () => { if (!document.hidden) void (navigator as { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock?.request('screen').then((l) => { if (close === stop) lock = l; else void l.release(); }, () => undefined); };
  document.addEventListener('visibilitychange', awake);
  const stop = () => {
    es?.close(); clearTimeout(retry); clearTimeout(expiry); cancelAnimationFrame(frame); clearTimeout(frame);
    document.removeEventListener('visibilitychange', awake);
    void lock?.release().catch(() => undefined);
  };
  close = stop;
  awake(); connect(); run();
}
