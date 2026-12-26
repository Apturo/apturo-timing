/**
 * Setup's Overview: what kind of race it is (how its runs count), and, for its leads, locking the
 * race and deleting it.
 */
import type { EventDetail, EventPage } from '@apturo-timing/slalom-client';
import { RACE_TYPES, raceType } from '@apturo-timing/slalom-rules';
import { begun, canLead, lockedBy } from './locks.js';
import { askDelete, esc, shell } from './shell.js';

const label = (t: (typeof RACE_TYPES)[number]) => (t.group === 'Club race' ? `Club race: ${t.name.toLowerCase()}` : t.name);
export const typeText = (d: EventDetail): string => { const t = raceType(d.event.raceType); return t ? label(t) : 'Race type not chosen'; };

export function overviewHtml(d: EventDetail): string {
  const e = d.event, lead = canLead(d), type = raceType(e.raceType), live = '<p class="q">A run is live. Stop it on the run sheet first.</p>';
  const part = (title: string, text: string, action: string) => `<section class="panel flex flex-col gap-3"><h2 class="font-display text-xl font-semibold">${title}</h2><p class="q">${text}</p><div>${action}</div></section>`;
  return `<div class="flex max-w-3xl flex-col gap-4"><h2 class="part-title">Overview</h2>
    ${part('Race type', `${type ? `${esc(type.about)}. ` : 'How the runs count towards the result. '}Changing it works the results out again, and leaves the runs as they are.`,
    lead ? `<select data-race-type aria-label="Race type"${e.lockedAt ? ' disabled' : ''}><option value="">Not chosen</option>${RACE_TYPES.map((t) => `<option value="${t.id}"${t.id === e.raceType ? ' selected' : ''}>${esc(label(t))}</option>`).join('')}</select>` : `<b>${esc(typeText(d))}</b>`)}
    ${lead ? `${part('Lock this race', e.lockedAt ? `Locked ${esc(lockedBy(e.lockedAt, e.lockedBy, e.timeZone))}. Its results are final. The public page can still be edited.` : 'When the results are settled. Every run is locked, so no penalty or time can change, and the public page shows the results as final. You can unlock it.',
    e.lockedAt ? '<button id="unlockRace">Unlock the race</button>' : e.liveSetId ? live : d.sets.some((s) => begun(d, s)) ? '<button id="lockRace">Lock the race…</button>' : '<p class="q">Nobody has raced yet.</p>')}
    ${part('Delete this race', 'For a practice, or a race made by mistake. Everything in it goes, for everyone, and it can\'t be undone.',
    e.liveSetId ? live : e.lockedAt ? '<p class="q">The race is locked. Unlock it first.</p>' : `<button id="delRace" class="danger">Delete ${esc(e.name)}…</button>`)}` : ''}</div>`;
}

/** Saved with the public page's details, so nobody else's change to them is lost. */
export async function setRaceType(d: EventDetail, value: string): Promise<void> {
  const { publishedAt: _p, suggestedClose: _s, ...page } = d.page!;
  try {
    await shell.api().setEventPage(d.event.id, { ...page, raceType: (value || null) as EventPage['raceType'] });
    shell.note('Race type saved.');
  } catch (e) { if (!shell.signedOut(e)) shell.note(shell.errText(e), true); }
}

/** Say what goes, from the race as it is now, then delete it once "delete" is typed. */
export async function deleteRace(id: string): Promise<void> {
  let x: EventDetail, entered: number;
  try {
    x = await shell.api().event(id);
    entered = (await shell.api().entries(id)).list.filter((n) => !n.withdrawnAt).length;
  } catch (e) { if (!shell.signedOut(e)) shell.note(shell.errText(e), true); return; }
  const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
  const timed = new Set(x.times.filter((t) => t.time).map((t) => t.runId)).size;
  askDelete(x.event.name, `<p>This deletes <b>${esc(x.event.name)}</b> for everyone on it: ${n(x.sets.length, 'run')} with ${n(x.runs.length, 'boat')}${timed ? `, <b>${timed} with times</b>` : ''}, its penalties, its setup and its public page.</p>
    ${entered ? `<p><b>${n(entered, 'entry', 'entries')} will be deleted.</b> Nobody is told, so let them know first.</p>` : ''}
    <p><b>It can't be undone.</b></p>`, async () => {
    try {
      await shell.api().removeEvent(id);
    } catch (e) {
      if (!shell.signedOut(e)) shell.note(shell.errText(e), true);
      return false;
    }
    shell.note(`${x.event.name} deleted.`);
    location.hash = '#/';
    return true;
  });
}
