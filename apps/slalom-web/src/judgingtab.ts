/**
 * A race's Judging tab (`#/events/<id>/judging`), for its officials: the gates that need someone
 * (judges disagree, or a boat has gone past and nobody has marked it), and who is judging where now.
 */
import type { EventDetail, GateResult, PenaltyMark, PenaltyValue, SlalomClient } from '@apturo-timing/slalom-client';
import { boardRun, type Cover, coverage, gateList, type JudgeAt, RULING } from '@apturo-timing/slalom-rules';
import { judgingNow, lookAgain } from './judging.js';
import { LOCK } from './locks.js';
import { app, esc, shell } from './shell.js';

const EVERY = 5_000;
let stop: (() => void) | null = null;
export function leaveJudgingTab(): void { stop?.(); stop = null; }

const VALUES = [0, 2, 50] as const;
const gatesWord = (g: readonly number[]) => `${g.length === 1 ? 'gate' : 'gates'} ${gateList(g)}`;
const vote = (v: PenaltyValue, n?: number) => `<span class="jv v${v}">${v}${n === undefined ? '' : ` × ${n}`}</span>`;

export async function judgingTab(eventId: string, background: () => SlalomClient): Promise<void> {
  leaveJudgingTab();
  const here = () => location.hash === `#/events/${eventId}/judging`;
  let d: EventDetail, picked: string | null = null, busy = false;

  const marksOf = (runId: string, gate: number): PenaltyMark[] => d.marks.filter((m) => m.runId === runId && m.gate === gate && m.value !== null);
  const boat = (runId: string) => { const r = d.runs.find((x) => x.id === runId)!; return `<b class="jtbib">${esc(r.bib)}</b><span class="min-w-0 truncate">${esc(r.name)}</span>`; };

  const disputeHtml = (g: GateResult) => {
    const marks = marksOf(g.runId, g.gate), ruling = marks.find((m) => m.judge === RULING), votes = marks.filter((m) => m.judge !== RULING);
    const said = ([50, 2, 0] as const).filter((v) => g.votes[v]);
    return `<li class="panel jtrow${g.ruled ? ' done' : ''}"><div class="jtboat">${boat(g.runId)}</div><div class="jtgate">Gate <b>${g.gate}</b></div>
      <div class="jtvotes">${said.map((v) => { const who = votes.filter((m) => m.value === v).map((m) => m.name || 'someone'); return `<div>${vote(v, g.votes[v])}<small>${who.slice(0, 4).map(esc).join(', ')}${who.length > 4 ? ` and ${who.length - 4} more` : ''}</small></div>`; }).join('')}</div>
      <div class="jtcounts">${vote(g.value!)}<small>${g.ruled ? `ruled by ${esc(ruling?.name)}` : g.tie ? '<span class="text-violet">a tie, so the lower counts</span>' : 'the majority'}</small></div>
      <div class="jtrule" role="group" aria-label="Rule on gate ${g.gate} for bib ${esc(d.runs.find((r) => r.id === g.runId)!.bib)}">${VALUES.map((v) => `<button type="button" data-jt-rule="${g.runId}|${g.gate}|${v}" aria-pressed="${ruling?.value === v}">${v}</button>`).join('')}</div></li>`;
  };

  const coverHtml = (c: Cover, late: Map<number, string[]>) => {
    const name = c.number === null ? 'The course' : `Section ${c.number}`;
    const chips = (l: JudgeAt[]) => l.map((j) => `<span class="jtj${j.here ? '' : ' away'}"><i></i>${esc(j.name)}${c.number === null ? ` <span class="text-muted">${gatesWord(j.gates)}</span>` : ''}${j.here ? '' : ' <span class="text-muted">(away)</span>'}</span>`).join('');
    const all = c.open.length === c.last - c.first + 1, waiting = late.get(c.number ?? 1);
    return `<li><div class="flex items-baseline justify-between gap-3"><b>${name}</b><span class="text-muted text-sm">gates ${c.first} to ${c.last}</span></div>
      ${c.judges.length ? `<div class="flex flex-wrap gap-x-4 gap-y-1">${chips(c.judges)}</div>` : ''}
      ${c.open.length ? `<p class="text-violet text-sm">${all ? 'Nobody is judging here' : `Nobody on ${gatesWord(c.open)}`}</p>` : ''}
      ${waiting?.length ? `<p class="text-sm">Waiting for ${waiting.length === 1 ? 'bib' : 'bibs'} ${waiting.map(esc).join(', ')}</p>` : ''}</li>`;
  };

  const draw = () => {
    if (!here()) return;
    const crowd = d.event.crowdJudging, withBoats = d.sets.filter((s) => d.runs.some((r) => r.setId === s.id));
    const set = d.sets.find((s) => s.id === (picked ?? boardRun(d))) ?? d.sets[0];
    const runs = d.runs.filter((r) => r.setId === set?.id), ids = new Set(runs.map((r) => r.id)), order = new Map(runs.map((r, i) => [r.id, i]));
    // Ties first, then the closest; the ones already ruled on last.
    const lead = (g: GateResult) => { const [a, b] = Object.values(g.votes).sort((x, y) => y - x); return a! - b!; };
    const split = crowd ? d.gates.filter((g) => ids.has(g.runId) && (g.split || g.ruled)).sort((a, b) => Number(a.ruled) - Number(b.ruled) || lead(a) - lead(b) || order.get(a.runId)! - order.get(b.runId)! || a.gate - b.gate) : [];
    const open = split.filter((g) => !g.ruled).length;
    const missing = d.results.filter((r) => ids.has(r.runId) && r.outstanding.length && !runs.find((x) => x.id === r.runId)!.status).sort((a, b) => order.get(a.runId)! - order.get(b.runId)!);
    const late = new Map<number, string[]>();
    for (const r of missing) for (const n of r.waitingOn) late.set(n, [...late.get(n) ?? [], runs.find((x) => x.id === r.runId)!.bib]);
    const who = judgingNow(eventId), cover = coverage(set?.gates.length ?? 0, set?.sections ?? [], who?.judges ?? []);
    const idle = (who?.judges ?? []).filter((j) => !j.gates.length && j.here);
    const focus = document.activeElement as HTMLElement | null, was = ['data-jt-rule', 'data-jt-miss', 'data-jt-run'].find((a) => focus?.hasAttribute(a)), again = was ? `[${was}="${focus!.getAttribute(was)}"]` : '';
    const scroll = window.scrollY;
    app().innerHTML = shell.racePage(d, 'judging', `<div class="jt"><div class="flex min-w-0 flex-col gap-6">
      ${withBoats.length > 1 ? `<div class="flex flex-wrap gap-2" role="group" aria-label="Run">${withBoats.map((s) => `<button type="button" class="tab${s === set ? ' cur' : ''}" data-jt-run="${s.id}" aria-pressed="${s === set}">${s.lockedAt ? LOCK : ''}${esc(s.name)}</button>`).join('')}</div>` : ''}
      ${set?.lockedAt ? `<div class="lockbar">${LOCK}<span class="flex-[1_1_320px]"><b>${esc(set.name)} is locked</b>, so its penalties can't be changed. ${d.event.lockedAt ? 'So is the race.' : 'A lead can unlock it on the run sheet.'}</span></div>` : ''}
      ${crowd ? `<section class="flex flex-col gap-3"><div><h2 class="part-title">Judges disagree${open ? ` <span class="jtn">${open}</span>` : ''}</h2><p class="text-muted">The majority counts until you rule. Press your ruling again to hand the gate back to the vote.</p></div>
        ${split.length ? `<ul class="flex flex-col gap-2">${split.map(disputeHtml).join('')}</ul>` : '<p class="q">Nothing to settle: everyone agrees so far.</p>'}</section>` : ''}
      <section class="flex flex-col gap-3"><div><h2 class="part-title">Not marked${missing.length ? ` <span class="jtn">${missing.length}</span>` : ''}</h2><p class="text-muted">Boats that have gone past a gate nobody has marked. Radio the judge, or press the gate to enter it.</p></div>
        ${missing.length ? `<ul class="flex flex-col gap-2">${missing.map((r) => `<li class="panel jtmiss"><div class="jtboat">${boat(r.runId)}</div><div class="flex flex-wrap gap-2">${r.outstanding.map((g) => `<button type="button" data-jt-miss="${r.runId}|${g}" aria-label="Enter gate ${g}">${g}</button>`).join('')}</div></li>`).join('')}</ul>` : `<p class="q">${runs.length ? 'Every gate is marked for the boats that have gone past.' : 'There are no boats in this run yet.'}</p>`}</section>
      </div>
      <aside class="flex flex-col gap-3"><h2 class="part-title">Judges now</h2>
        ${!who ? '<p class="q">Loading…</p>' : `${cover.length ? `<ul class="panel jtcover">${cover.map((c) => coverHtml(c, late)).join('')}</ul>` : `<p class="q">The course isn't set yet. <a href="#/events/${eventId}/setup/course">Set the gates</a>.</p>`}
        ${idle.length ? `<p class="q">Joined, choosing gates: ${idle.map((j) => esc(j.name)).join(', ')}.</p>` : ''}
        ${who.link ? '<div><button type="button" data-judging="show">Show the judging code</button></div>' : `<p class="q">There's no judging code yet. <a href="#/events/${eventId}/setup/penalties">Make one in Setup</a>.</p>`}`}
      </aside></div>`);
    if (set?.lockedAt) for (const b of app().querySelectorAll<HTMLButtonElement>('[data-jt-rule], [data-jt-miss]')) b.disabled = true;
    if (again) document.querySelector<HTMLElement>(again)?.focus({ preventScroll: true });
    window.scrollTo(0, scroll);
  };

  const load = async (quiet: boolean) => { const next = await (quiet ? background() : shell.api()).event(eventId); if (here()) { d = next; draw(); } };
  /** Decide a gate: a ruling with crowd judging, otherwise an entry like any other (the last one counts). */
  const decide = async (runId: string, gate: number, value: PenaltyValue | null) => {
    if (busy) return;
    busy = true;
    try {
      const version = d.marks.find((m) => m.runId === runId && m.gate === gate && m.judge === RULING)?.version ?? 0;
      if (d.event.crowdJudging) await shell.api().rule({ runId, gate, value, version });
      else await shell.api().mark({ runId, gate, value, version: 0 });
    } catch (e) { if (!shell.signedOut(e)) shell.note(shell.errText(e), true); }
    busy = false;
    if (here()) await load(false).catch(() => undefined);
  };
  const click = (e: MouseEvent) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('button');
    if (!b || !here()) return;
    if (b.dataset.jtRun) { picked = b.dataset.jtRun; draw(); return; }
    if (b.dataset.jtRule) { const [r, g, v] = b.dataset.jtRule.split('|') as [string, string, string]; void decide(r, Number(g), b.getAttribute('aria-pressed') === 'true' ? null : Number(v) as PenaltyValue); return; }
    if (b.dataset.jtMiss) {
      const [r, g] = b.dataset.jtMiss.split('|') as [string, string], run = d.runs.find((x) => x.id === r)!;
      shell.dialog(`Gate ${g} for bib ${run.bib}`, `<p>${esc(run.name)}</p><div class="jtrule big" role="group" aria-label="Penalty">${VALUES.map((v) => `<button type="button" data-jt-enter="${r}|${g}|${v}">${v}</button>`).join('')}</div>`, '', async () => true);
      return;
    }
    if (b.dataset.jtEnter) {
      const [r, g, v] = b.dataset.jtEnter.split('|') as [string, string, string];
      b.closest('dialog')?.close();
      void decide(r, Number(g), Number(v) as PenaltyValue);
    }
  };

  try { await load(false); } catch (e) {
    if (!shell.signedOut(e) && here()) app().innerHTML = shell.page(`<div class="panel"><p>${esc(shell.errText(e))}</p></div>`);
    return;
  }
  if (!here()) return;
  document.addEventListener('click', click);
  const es = new EventSource(`/v1/events/${eventId}/changes`);
  let t: ReturnType<typeof setTimeout> | undefined, again: ReturnType<typeof setTimeout> | undefined, gone = false;
  es.addEventListener('changed', () => { clearTimeout(t); t = setTimeout(() => void load(true).catch(() => undefined), 250); });
  // Phones coming and going aren't changes to the race, so ask.
  let last = '';
  const look = async () => {
    if (!document.hidden) await lookAgain(eventId, () => { const now = JSON.stringify(judgingNow(eventId)); if (now !== last) { last = now; draw(); } });
    if (!gone) again = setTimeout(() => void look(), EVERY);
  };
  stop = () => { gone = true; es.close(); clearTimeout(t); clearTimeout(again); document.removeEventListener('click', click); };
  void look();
}
