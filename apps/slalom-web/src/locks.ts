/**
 * Locking a run, or the whole race. Once locked, nothing in it changes (the app's database refuses
 * it, whoever asks) until one of the race's leads unlocks it. A run is locked when its results are
 * settled; the race when they all are.
 */
import type { EventDetail, RunSet } from '@apturo-timing/slalom-client';
import { esc, shell } from './shell.js';

export const LOCK = '<svg class="lk" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4.5 7V5a3.5 3.5 0 0 1 7 0v2M3.5 7h9v6.5h-9z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>';

const n = (x: number, one: string, many = `${one}s`) => `${x} ${x === 1 ? one : many}`;
export const canLead = (d: EventDetail) => shell.mode() === 'local' || !!shell.person()?.operator || d.event.myRole === 'lead';
/** "14:05 by Ann", or with the date if it wasn't today. */
export function lockedBy(at: string, by: string | null, zone: string | null): string {
  const o = zone ? { timeZone: zone } : {}, t = new Date(at), today = new Date().toLocaleDateString('en-CA', o) === t.toLocaleDateString('en-CA', o);
  return `at ${t.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', ...o })}${today ? '' : ` on ${t.toLocaleDateString('en-NZ', { day: 'numeric', month: 'long', ...o })}`}${by ? ` by ${by}` : ''}`;
}

/** What isn't finished in a run: worth knowing before it's locked. */
function loose(d: EventDetail, set: RunSet) {
  const boats = d.runs.filter((r) => r.setId === set.id && !r.status);
  const has = (role: string | null) => { const p = new Set(d.points.filter((x) => !role || x.role === role).map((x) => x.id)); return new Set(d.times.filter((t) => t.time && p.has(t.pointId)).map((t) => t.runId)); };
  const timed = has(null), finished = has('finish'), raced = d.runs.some((r) => r.setId === set.id && timed.has(r.id));
  const ids = new Set(boats.map((b) => b.id));
  return {
    raced, dnf: raced ? boats.filter((b) => timed.has(b.id) && !finished.has(b.id)).length : 0, dns: raced ? boats.filter((b) => !timed.has(b.id)).length : 0,
    gates: d.results.filter((r) => ids.has(r.runId)).reduce((a, r) => a + r.outstanding.length, 0),
    split: d.gates.filter((g) => ids.has(g.runId) && g.split && !g.ruled).length,
  };
}

/** Whether anyone has raced in a run, so there's something to lock. */
export const begun = (d: EventDetail, set: RunSet): boolean => { const ids = new Set(d.runs.filter((r) => r.setId === set.id).map((r) => r.id)); return d.runs.some((r) => ids.has(r.id) && r.status) || d.times.some((t) => t.time && ids.has(t.runId)) || d.gates.some((g) => ids.has(g.runId)); };
/** Every run is locked, but the race isn't: time to lock that too. (With an empty run still to come, it isn't.) */
export const allLocked = (d: EventDetail): boolean => !d.event.lockedAt && d.sets.length > 0 && d.sets.every((s) => s.lockedAt);

/** Lock a run (or, with null, the race and every run in it), after saying what isn't finished. */
export function lockDialog(d: EventDetail, set: RunSet | null, done: () => Promise<void>): void {
  const open = (set ? [set] : d.sets).filter((s) => !s.lockedAt), several = open.length > 1;
  const items = open.flatMap((s) => {
    const l = loose(d, s), inRun = several ? ` in ${esc(s.name)}` : '';
    return [
      ...(l.dnf ? [`${n(l.dnf, 'boat')}${inRun} started and ${l.dnf === 1 ? 'has' : 'have'} no finish`] : []), ...(l.dns ? [`${n(l.dns, 'boat')}${inRun} ${l.dns === 1 ? 'has' : 'have'} no times`] : []),
      ...(l.gates ? [`${n(l.gates, 'gate')}${inRun} ${l.gates === 1 ? 'has' : 'have'} no penalty entered`] : []), ...(l.split ? [`judges disagree at ${n(l.split, 'gate')}${inRun}`] : []),
    ];
  });
  const mark = open.some((s) => { const l = loose(d, s); return l.dnf || l.dns; }), gates = open.some((s) => loose(d, s).gates), name = set ? set.name : 'the race';
  shell.dialog(`Lock ${set ? set.name : d.event.name}?`, `
    ${items.length ? `<div class="lkloose"><b>Not finished yet</b><ul>${items.map((x) => `<li>${x}</li>`).join('')}</ul></div>` : ''}
    ${mark ? '<label class="check"><input type="checkbox" name="mark" checked> Mark boats with no finish DNF, and boats with no times DNS</label>' : ''}
    ${gates ? `<p>Penalties still on a judge's phone won't count once ${esc(name)} is locked.</p>` : ''}
    <p>${set ? `Nobody can change ${esc(set.name)}'s penalties, times or start list after this, and judges' phones say so.` : 'Nobody can change any run, the timing points or the classes after this, and the public page shows the results as final.'}
    ${set ? 'A lead can unlock it to put something right.' : 'A lead can unlock it, then the run that needs putting right.'}</p>`, `Lock ${set ? set.name : 'the race'}`, async (f) => {
    const markMissing = (f.elements.namedItem('mark') as HTMLInputElement | null)?.checked ?? false;
    try {
      const r = set ? await shell.api().lockSet(set.id, { markMissing }) : await shell.api().lockEvent(d.event.id, { markMissing });
      const did = [...(r.dnf ? [`${n(r.dnf, 'boat')} DNF`] : []), ...(r.dns ? [`${n(r.dns, 'boat')} DNS`] : [])].join(' and ');
      shell.note(`${set ? set.name : 'The race'} is locked${did ? `, with ${did}` : ''}.`);
    } catch (e) { if (shell.signedOut(e)) return true; shell.note(shell.errText(e), true); await done(); return false; }
    await done();
    return true;
  });
}

export async function unlock(d: EventDetail, set: RunSet | null, done: () => Promise<void>): Promise<void> {
  try {
    if (set) await shell.api().unlockSet(set.id); else await shell.api().unlockEvent(d.event.id);
    shell.note(set ? `${set.name} is unlocked: its times and penalties can be changed.` : 'The race is unlocked. Its runs are still locked: unlock the one you need to change.');
  } catch (e) { if (shell.signedOut(e)) return; shell.note(shell.errText(e), true); }
  await done();
}
