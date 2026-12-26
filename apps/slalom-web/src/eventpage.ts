/**
 * The event page's settings, for the event's leads: its details, entries (the closing date,
 * hiding names), its classes and who can enter them, and putting it on the public events list.
 * All the details are saved together; someone else's save since you opened it is shown, not
 * overwritten.
 */
import { type ClassRule, type EventDetail, type EventPage, SlalomError, type SlalomClass } from '@apturo-timing/slalom-client';
import { CLASS_LIST, describeRule, templateFor, RACE_TYPES } from '@apturo-timing/slalom-rules';
import { begun, lockDialog, lockedBy, unlock } from './locks.js';
import { $, app, askDelete, dateIn, endOfDayIn, esc, pageUrl, shell, when } from './shell.js';

let d: EventDetail | null = null;
let id = '';

const browserZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return ''; } };
const validZone = (z: string) => { try { new Intl.DateTimeFormat('en', { timeZone: z }); return true; } catch { return false; } };

export async function eventPageSettings(eventId: string): Promise<void> {
  id = eventId;
  app().innerHTML = shell.page('<p class="q">Loading…</p>');
  await load();
}

async function load(): Promise<void> {
  try {
    d = await shell.api().event(id);
    render();
  } catch (e) {
    if (shell.signedOut(e)) return;
    app().innerHTML = shell.page(`<div class="panel flex flex-col gap-2"><h1 class="font-display text-2xl font-semibold">Can't open the event page</h1><p>${esc(shell.errText(e))}</p></div>`);
  }
}

const field = (name: string, label: string, value: string, extra = '') => `<label class="f">${esc(label)}<input name="${name}" value="${esc(value)}" ${extra}></label>`;
const area = (name: string, label: string, value: string, hint = '') => `<label class="f">${esc(label)}<textarea class="words" name="${name}" rows="3" maxlength="4000" placeholder="${esc(hint)}">${esc(value)}</textarea></label>`;

function render(): void {
  if (!d?.page) return;
  const p = d.page, e = d.event;
  const zone = p.timeZone ?? browserZone();
  const closeDay = p.entriesCloseAt ? dateIn(p.entriesCloseAt, p.timeZone) : p.suggestedClose ? dateIn(p.suggestedClose, p.timeZone) : '';
  const status = p.publishedAt
    ? `<p><b>On the public events list</b> since ${esc(when(p.publishedAt, p.timeZone))}, at <a href="#/e/${esc(p.slug)}">${esc(pageUrl(p.slug!))}</a>.</p><div class="flex flex-wrap gap-2"><button id="unpubB">Take it off the list</button><a class="btn no-underline" href="#/e/${esc(p.slug)}">Open the page</a></div>`
    : `<p><b>A draft.</b> Only this race's people can see it. Publishing puts it on the public events list${p.entriesCloseAt ? ' and opens entries' : ''}. It needs a date and a venue.</p><div class="flex flex-wrap gap-2"><button id="pubB" class="on">Publish</button><a class="btn no-underline" href="#/preview/${id}">Preview</a></div>`;
  app().innerHTML = shell.racePage(d, 'page', `<div class="flex max-w-3xl flex-col gap-6">
    <header class="flex flex-col gap-1"><h2 class="font-display text-[28px] font-bold leading-tight">Event page</h2>
    <p class="q">One page for ${esc(e.name)}'s whole life: anyone can see it, enter from it, and later find the start list and results on it.</p></header>
    <section class="panel flex flex-col gap-3">${status}</section>
    <form id="pageF" class="panel flex flex-col gap-4">
      <h2 class="font-display text-xl font-semibold">Details</h2>
      ${field('name', 'Name', p.name, 'required maxlength="80"')}
      <div class="flex flex-wrap gap-3">${field('date', 'First day', p.date ?? '', 'type="date"')}${field('endDate', 'Last day (if more than one)', p.endDate ?? '', 'type="date"')}${field('timeZone', 'Time zone', zone, 'maxlength="64" placeholder="Pacific/Auckland"')}</div>
      <div class="flex flex-wrap gap-3"><span class="grow">${field('venue', 'Venue', p.venue, 'maxlength="120" placeholder="Mangahao Power Station"')}</span><span class="grow">${field('mapUrl', 'Map link (optional)', p.mapUrl, 'maxlength="500" placeholder="https://…"')}</span></div>
      <label class="f">Race type<select name="raceType"><option value="">Not said</option>${RACE_TYPES.map((t) => `<option value="${t.id}"${t.id === p.raceType ? ' selected' : ''}>${esc(t.group === 'Club race' ? `Club race: ${t.name.toLowerCase()}` : t.name)}</option>`).join('')}</select><span class="q">Shown to paddlers. Changing it leaves the runs as they are.</span></label>
      ${area('description', 'About', p.description, 'What kind of race it is, who it\'s for…')}
      ${area('programme', 'Programme', p.programme, '9:00 briefing\n10:00 first start')}
      ${area('fees', 'Fees and how to pay them', p.fees, '$20 a class, paid to the club\'s account before the day')}
      ${area('contact', 'Contact', p.contact, 'Who to ask, and how')}
      <h2 class="font-display text-xl font-semibold">Entries <a class="text-sm font-normal" href="#/events/${id}/entries">See who has entered</a></h2>
      <label class="check"><input type="checkbox" name="takeEntries" ${p.entriesCloseAt ? 'checked' : ''}> Paddlers enter online, from this page</label>
      <div class="flex flex-wrap items-end gap-3"><label class="f">Entries close at the end of<input name="closeDay" type="date" value="${esc(closeDay)}"></label><span class="q pb-2">${esc(zone || 'UTC')} time${p.suggestedClose ? `. Suggested: ${esc(dateIn(p.suggestedClose, p.timeZone))}, two weeks before` : ''}</span></div>
      <p class="q">After that only the race's leads can add, change or withdraw entries (marked late). Change the date to reopen entries.</p>
      <label class="check"><input type="checkbox" name="hideNames" ${p.hideNames ? 'checked' : ''}> Hide names (a junior race, say): the public page shows how many have entered each class, and bib, club and class only on the start list and results</label>
      <h2 class="font-display text-xl font-semibold">Short address</h2>
      <div class="flex flex-wrap items-center gap-2"><span class="mono q">${esc(location.origin)}/#/e/</span><input name="slug" class="mono" maxlength="60" value="${esc(p.slug ?? '')}" placeholder="made when it's published"></div>
      <div class="flex items-center gap-3"><button class="on">Save</button><span class="q">Saved together. If someone else saved since you opened this, theirs is shown instead.</span></div>
    </form>
    ${classesHtml(d)}
    <section class="panel flex flex-col gap-3"><h2 class="font-display text-xl font-semibold">Lock this race</h2>
      <p class="q">${e.lockedAt ? `Locked ${esc(lockedBy(e.lockedAt, e.lockedBy, e.timeZone))}. Its results are final. This page can still be edited.` : 'When the results are settled. Every run is locked, so no penalty or time can change, and this page shows the results as final. You can unlock it.'}</p>
      <div>${e.lockedAt ? '<button id="unlockRace">Unlock the race</button>' : e.liveSetId ? '<p class="q">A run is live. Stop it on the run sheet first.</p>' : d.sets.some((s) => begun(d!, s)) ? '<button id="lockRace">Lock the race…</button>' : '<p class="q">Nobody has raced yet.</p>'}</div></section>
    <section class="panel flex flex-col gap-3"><h2 class="font-display text-xl font-semibold">Delete this race</h2>
      <p class="q">For a practice, or a race made by mistake. Everything in it goes, for everyone, and it can't be undone.</p>
      <div>${e.liveSetId ? '<p class="q">A run is live. Stop it on the run sheet first.</p>' : e.lockedAt ? '<p class="q">The race is locked. Unlock it first.</p>' : `<button id="delRace" class="danger">Delete ${esc(e.name)}…</button>`}</div></section>
  </div>`);
  const again = async () => { const next = await shell.api().event(id); if (document.getElementById('pageF')) { d = next; render(); } };
  document.getElementById('lockRace')?.addEventListener('click', () => lockDialog(d!, null, again));
  document.getElementById('unlockRace')?.addEventListener('click', () => void unlock(d!, null, again));
  document.getElementById('delRace')?.addEventListener('click', () => void deleteRace());
  $('pageF').onsubmit = (ev) => { ev.preventDefault(); void save($<HTMLFormElement>('pageF'), p); };
  document.getElementById('pubB')?.addEventListener('click', () => void publish(true));
  document.getElementById('unpubB')?.addEventListener('click', () => shell.dialog('Take it off the events list?', '<p>The page goes back to being a draft: its link stops working for everyone but this race\'s people. Entries already made stay.</p>', 'Take it off', () => publish(false)));
  wireClasses();
}

async function save(f: HTMLFormElement, p: EventPage): Promise<void> {
  const v = (n: string) => (f.elements.namedItem(n) as HTMLInputElement).value.trim();
  const on = (n: string) => (f.elements.namedItem(n) as HTMLInputElement).checked;
  const zone = v('timeZone') || null;
  if (zone && !validZone(zone)) { shell.note('That isn\'t a time zone this browser knows. They look like Pacific/Auckland or Europe/London.', true); return; }
  if (on('takeEntries') && !v('closeDay')) { shell.note('Choose the day entries close.', true); return; }
  try {
    await shell.api().setEventPage(id, {
      name: v('name'), date: v('date') || null, endDate: v('endDate') || null, timeZone: zone, venue: v('venue'), mapUrl: v('mapUrl'),
      description: v('description'), programme: v('programme'), fees: v('fees'), contact: v('contact'),
      slug: v('slug') || null, entriesCloseAt: on('takeEntries') ? endOfDayIn(v('closeDay'), zone) : null, hideNames: on('hideNames'), raceType: (v('raceType') || null) as EventPage['raceType'], version: p.version,
    });
    shell.note('Saved.');
  } catch (e) {
    if (shell.signedOut(e)) return;
    shell.note(shell.errText(e), true);
    if (!(e instanceof SlalomError && e.status === 409)) return;
  }
  await load();
}

/** Say what goes, from the race as it is now, then delete it once "delete" is typed. */
async function deleteRace(): Promise<void> {
  let x: EventDetail, entered: number;
  try {
    x = await shell.api().event(id);
    entered = (await shell.api().entries(id)).list.filter((n) => !n.withdrawnAt).length;
  } catch (e) { if (!shell.signedOut(e)) shell.note(shell.errText(e), true); return; }
  const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
  const timed = new Set(x.times.filter((t) => t.time).map((t) => t.runId)).size;
  askDelete(x.event.name, `<p>This deletes <b>${esc(x.event.name)}</b> for everyone on it: ${n(x.sets.length, 'run')} with ${n(x.runs.length, 'boat')}${timed ? `, <b>${timed} with times</b>` : ''}, its penalties, its setup and its event page.</p>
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

async function publish(on: boolean): Promise<boolean> {
  try {
    const p = await shell.api().publish(id, on, d!.page!.version);
    shell.note(on ? `Published at ${pageUrl(p.slug!)}.` : 'Taken off the events list.');
    await load();
    return true;
  } catch (e) {
    if (!shell.signedOut(e)) shell.note(shell.errText(e), true);
    return false;
  }
}

// ---------- classes ----------

const ANYONE: ClassRule = { boat: null, category: null, minAge: null, maxAge: null, ageBy: 'year' };

function classesHtml(x: EventDetail): string {
  const have = new Set(x.classes.map((c) => c.name.toLowerCase()));
  const rows = x.classes.map((c) => `<li class="flex flex-wrap items-center gap-2 text-sm"><span class="cl">${esc(c.name)}</span><span>${esc(describeRule(c.rule ?? ANYONE, x.event.date))}${c.rule?.boat ? ` · ${esc(c.rule.boat)}` : ''}${c.limit ? ` · up to ${c.limit}` : ''}</span><span class="flex-1"></span><button data-cls-edit="${c.id}">Change</button><button data-cls-remove="${c.id}">Remove</button></li>`).join('');
  const group = (g: 'icf' | 'national') => CLASS_LIST.filter((t) => t.group === g && !have.has(t.name.toLowerCase()))
    .map((t) => `<label class="check text-sm"><input type="checkbox" name="tpl" value="${esc(t.name)}"> <b>${esc(t.name)}</b> <span class="q">${esc(t.title)}</span></label>`).join('');
  return `<section class="panel flex flex-col gap-3"><h2 class="font-display text-xl font-semibold">Classes</h2>
    <p class="q">Who can enter each class. Paddlers are offered the classes they can enter, with the narrowest age group suggested. Age is counted by the year of the event (the ICF's rule) unless a class says on the day.</p>
    ${rows ? `<ul class="flex flex-col gap-2">${rows}</ul>` : '<p class="q">No classes yet.</p>'}
    <details><summary class="cursor-pointer font-semibold">Add ready-made classes</summary>
      <form id="tplF" class="mt-3 flex flex-col gap-3"><h3 class="text-sm font-semibold">The ICF's classes</h3><div class="grid gap-1 sm:grid-cols-2">${group('icf') || '<span class="q">All added.</span>'}</div>
      <h3 class="text-sm font-semibold">Common national classes</h3><div class="grid gap-1 sm:grid-cols-2">${group('national') || '<span class="q">All added.</span>'}</div>
      <div><button class="on">Add the ticked classes</button></div></form></details>
    <div><button id="ownCls">Add your own class…</button></div>
  </section>`;
}

function ruleForm(c: Partial<SlalomClass> & { rule?: ClassRule | null }): string {
  const r = c.rule ?? ANYONE;
  const sel = (name: string, opts: [string, string][], cur: string) => `<select name="${name}">${opts.map(([v, l]) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  return `<label class="f">Name<input name="name" required maxlength="24" value="${esc(c.name ?? '')}" placeholder="K1 Novice"></label>
    <div class="flex flex-wrap gap-3"><label class="f">Boat<input name="boat" maxlength="8" value="${esc(r.boat ?? '')}" placeholder="K1, C1, C2 or none" style="width:9rem"></label>
    <label class="f">For${sel('category', [['', 'Anyone'], ['women', 'Women'], ['men', 'Men'], ['mixed', 'A woman and a man (a mixed crew)'], ['open', 'Anyone (an open class)']], r.category ?? '')}</label></div>
    <div class="flex flex-wrap gap-3"><label class="f">Youngest age<input name="minAge" type="number" min="0" max="120" value="${r.minAge ?? ''}" style="width:7rem"></label>
    <label class="f">Oldest age<input name="maxAge" type="number" min="0" max="120" value="${r.maxAge ?? ''}" style="width:7rem"></label>
    <label class="f">Age counted${sel('ageBy', [['year', 'by the year of the event (ICF)'], ['day', 'on the day']], r.ageBy)}</label></div>
    <p class="q">Leave the ages blank for no limit. By the year: under 16 is "oldest 16" (up to the year of the 16th birthday).</p>
    <label class="f">Most entries (optional)<input name="limit" type="number" min="1" max="10000" value="${c.limit ?? ''}" style="width:7rem"></label>`;
}

function readRule(f: HTMLFormElement): { name: string; rule: ClassRule | null; limit: number | null } {
  const v = (n: string) => (f.elements.namedItem(n) as HTMLInputElement).value.trim();
  const num = (n: string) => (v(n) === '' ? null : Number(v(n)));
  const rule: ClassRule = { boat: v('boat') || null, category: (v('category') || null) as ClassRule['category'], minAge: num('minAge'), maxAge: num('maxAge'), ageBy: v('ageBy') as 'year' | 'day' };
  const anyone = !rule.boat && !rule.category && rule.minAge === null && rule.maxAge === null;
  return { name: v('name'), rule: anyone ? null : rule, limit: num('limit') };
}

function wireClasses(): void {
  $('tplF').onsubmit = async (ev) => {
    ev.preventDefault();
    const names = [...$('tplF').querySelectorAll<HTMLInputElement>('input[name=tpl]:checked')].map((i) => i.value);
    if (!names.length) return;
    let added = 0;
    for (const name of names) {
      try { await shell.api().addClass(id, { name }); added++; } catch (e) { if (shell.signedOut(e)) return; shell.note(shell.errText(e), true); }
    }
    if (added) shell.note(`${added} class${added === 1 ? '' : 'es'} added.`);
    await load();
  };
  $('ownCls').onclick = () => shell.dialog('Add a class', ruleForm({}), 'Add', async (f) => {
    const r = readRule(f);
    try { await shell.api().addClass(id, { name: r.name, rule: r.rule ?? (templateFor(r.name) ? undefined : null), limit: r.limit }); await load(); return true; } catch (e) { if (!shell.signedOut(e)) shell.note(shell.errText(e), true); return false; }
  });
  app().querySelectorAll<HTMLElement>('[data-cls-edit]').forEach((b) => { b.onclick = () => editClass(b.dataset.clsEdit!); });
  app().querySelectorAll<HTMLElement>('[data-cls-remove]').forEach((b) => {
    b.onclick = async () => {
      const c = d!.classes.find((x) => x.id === b.dataset.clsRemove)!;
      try { await shell.api().removeClass(c.id, c.version); shell.note(`${c.name} removed.`); } catch (e) { if (!shell.signedOut(e)) shell.note(shell.errText(e), true); }
      await load();
    };
  });
}

function editClass(classId: string): void {
  const c = d!.classes.find((x) => x.id === classId);
  if (!c) return;
  shell.dialog(`Change ${c.name}`, ruleForm(c), 'Save', async (f) => {
    const r = readRule(f);
    try {
      // One field at a time, each with the version the last change left.
      let cur = c;
      if (r.name !== cur.name) cur = await shell.api().changeClass(c.id, { field: 'name', value: r.name, version: cur.version });
      if (JSON.stringify(r.rule) !== JSON.stringify(cur.rule)) cur = await shell.api().changeClass(c.id, { field: 'rule', value: r.rule, version: cur.version });
      if (r.limit !== cur.limit) cur = await shell.api().changeClass(c.id, { field: 'limit', value: r.limit, version: cur.version });
      await load();
      return true;
    } catch (e) {
      if (!shell.signedOut(e)) shell.note(shell.errText(e), true);
      await load();
      return false;
    }
  });
}
