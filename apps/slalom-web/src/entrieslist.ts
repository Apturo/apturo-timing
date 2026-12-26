/**
 * An event's entries, for its people (`#/events/<id>/entries`): everyone entered, class by class,
 * how they entered, late entries and classes over their limit. Leads add someone with no account
 * (a name and class are enough), move an entry to another class, withdraw it or bring it back,
 * before or after entries close.
 */
import type { EventDetail, OrganiserEntries, OrganiserEntry } from '@apturo-timing/slalom-client';
import { crewOf } from '@apturo-timing/slalom-rules';
import { $, app, esc, shell, when } from './shell.js';

export async function entriesPage(eventId: string): Promise<void> {
  let d: EventDetail, l: OrganiserEntries;
  try { [d, l] = await Promise.all([shell.api().event(eventId), shell.api().entries(eventId)]); }
  catch (e) { if (!shell.signedOut(e)) app().innerHTML = shell.page(`<div class="panel"><p>${esc(shell.errText(e))}</p></div>`); return; }
  const tz = d.page?.timeZone ?? null;
  const boat = new Map(d.classes.map((c) => [c.id, c.rule?.boat ?? null]));
  const className = new Map(d.classes.map((c) => [c.id, c.name]));
  const classOrder = new Map(d.classes.map((c, i) => [c.id, i]));
  const lead = shell.mode() === 'local' || !!shell.person()?.operator || d.event.myRole === 'lead';
  const active = l.list.filter((x) => !x.withdrawnAt), withdrawn = l.list.filter((x) => x.withdrawnAt);
  // In start order once there's a start list (anyone not on it yet last); before that, class by class as they entered.
  const sorted = [...active].sort((a, b) => (a.run && b.run
    ? a.run.sched.localeCompare(b.run.sched) || a.run.bib.localeCompare(b.run.bib, undefined, { numeric: true })
    : a.run ? -1 : b.run ? 1 : (classOrder.get(a.classId) ?? 0) - (classOrder.get(b.classId) ?? 0) || a.enteredAt.localeCompare(b.enteredAt)));
  const notOn = l.startList ? active.filter((x) => !x.run).length : 0;
  const over = d.classes.map((c) => ({ c, n: active.filter((x) => x.classId === c.id).length })).filter((x) => x.c.limit !== null && x.n > x.c.limit!);

  // On a laptop's copy, names from the hosted app end "(online)".
  const who = (x: OrganiserEntry) => {
    const m = /^(.*) \((online)\)$/.exec(x.enteredBy);
    return x.byOrganiser ? `Organiser (${esc(m ? `${m[1]}, online` : x.enteredBy)})` : esc(x.enteredBy);
  };
  const row = (x: OrganiserEntry) => `<tr${x.withdrawnAt ? ' class="text-muted"' : ''}>
    <th scope="row" class="mono">${x.run ? esc(x.run.bib) : ''}</th>
    <td class="font-medium">${esc(x.name)}${x.partner ? ` &amp; ${esc(x.partner)}` : ''}${x.late ? ' <span class="chip late">late</span>' : ''}</td>
    <td><span class="cl">${esc(className.get(x.classId) ?? '')}</span></td>
    <td class="mono">${x.run?.sched ? esc(x.run.sched.slice(0, 5)) : ''}</td>
    <td>${esc(x.club)}</td>
    <td class="text-muted" title="${x.withdrawnAt ? `Withdrawn by ${esc(x.withdrawnBy)}, ${esc(when(x.withdrawnAt, tz))}` : `${x.byOrganiser ? 'Added' : 'Entered'} ${esc(when(x.enteredAt, tz))}`}">${who(x)}</td>
    <td class="more">${lead ? `<button class="dots" data-more="${x.id}" aria-haspopup="menu" aria-label="${x.withdrawnAt ? 'Bring back' : 'Move or withdraw'} ${esc(x.name)}"><svg aria-hidden="true" width="18" height="4" viewBox="0 0 18 4" fill="currentColor"><circle cx="2" cy="2" r="2"/><circle cx="9" cy="2" r="2"/><circle cx="16" cy="2" r="2"/></svg></button>` : ''}</td></tr>`;
  const table = (rows: OrganiserEntry[]) => `<div class="overflow-x-auto"><table class="tb" style="min-width:860px"><thead><tr><th scope="col" style="width:7%">Bib</th><th scope="col" style="width:28%">Name</th><th scope="col" style="width:11%">Class</th><th scope="col" style="width:10%">Start</th><th scope="col" style="width:16%">Club</th><th scope="col">Entered by</th><th scope="col" style="width:60px"><span class="font-normal">More</span></th></tr></thead><tbody>${rows.map(row).join('')}</tbody></table></div>`;

  // Where things are up to: entries, the start list, the timing laptop.
  const card = (title: string, text: string, action = '') => `<div class="panel flex flex-col gap-1"><b class="text-[15px]">${title}</b><span class="q">${text}</span>${action ? `<div class="mt-1">${action}</div>` : ''}</div>`;
  const pageLink = (label: string) => (lead && d.page ? `<a href="#/events/${eventId}/page" class="text-sm">${label}</a>` : '');
  const entriesCard = l.download?.from ? card('Entries come from the hosted app', `Entered there, at ${esc(l.download.from)}. Get latest entries for new ones; add late entries here.`)
    : l.entries.state === 'open' ? card('Entries are open', `Close ${esc(when(l.entries.closesAt, tz))}`, pageLink('Change the date'))
    : l.entries.state === 'closed' ? card('Entries are closed', `Closed ${esc(when(l.entries.closesAt, tz))}. Entries added now are marked late.`, pageLink('Change the date'))
      : card('No online entries', 'Add entries here.', pageLink('Take entries online'));
  const slName = l.startList ? `<a href="#/events/${eventId}/sets/${l.startList.setId}">${esc(l.startList.setName)}</a>` : '';
  const newOnes = notOn ? ` ${notOn} ${notOn === 1 ? 'entry isn\'t' : 'entries aren\'t'} on it yet: More › Add to start list.` : '';
  const startCard = !l.startList ? card('No start list yet', active.length ? 'Make it from the entries once they\'re in.' : 'Once entries are in, make the start list from them.')
    : l.download?.from ? card(`Start list: ${esc(l.startList.setName)}`, `${slName} on the run sheet. It goes on the public page from the hosted app.${newOnes}`)
      : l.startList.publishedAt ? card('Start list is public', `${slName}, on the public page.${newOnes}`, lead ? '<button id="slPub" class="link-btn">Take it off the public page</button>' : '')
        : card('Start list isn\'t public yet', `${slName}, on the run sheet. Putting it on the public page emails everyone who entered with an account their bibs and start times, the first time.${newOnes}`, lead ? '<button id="slPub" class="link-btn">Put it on the public page</button>' : '');
  const laptopCard = downloadCard(l, tz, lead);

  const makeOrChange = !lead ? '' : l.startList
    ? `<a class="btn no-underline" href="#/events/${eventId}/sets/${l.startList.setId}" title="On the run sheet: bibs, start order and start times">Change start list</a>`
    : active.length ? `<a class="btn no-underline" href="#/events/${eventId}/start-list">Make start list</a>` : '';
  app().innerHTML = shell.racePage(d, 'entries', `<div class="flex flex-col gap-[18px]">
    <div class="flex flex-wrap items-center gap-3"><h2 class="part-title flex-[1_1_200px]">${active.length} ${active.length === 1 ? 'entry' : 'entries'}</h2>${makeOrChange}${lead && d.classes.length ? '<button id="addB" class="on">Add an entry</button>' : ''}</div>
    <section aria-label="Where things are up to" class="grid gap-3.5" style="grid-template-columns:repeat(auto-fit,minmax(240px,1fr))">${entriesCard}${startCard}${laptopCard}</section>
    <div id="dlBox" class="flex flex-col gap-2 empty:hidden"></div>
    ${d.classes.length ? '' : `<div class="panel"><p>Add the event's classes first${lead ? `, on <a href="#/events/${eventId}/page">the public page's settings</a>` : ''}.</p></div>`}
    ${over.length ? `<div class="warnbar" role="status"><span>Over the limit: ${over.map((x) => `<b>${esc(x.c.name)}</b> (${x.n} of ${x.c.limit})`).join(', ')}. Limits don't stop organisers adding entries.</span></div>` : ''}
    ${active.length ? table(sorted) : '<p class="q">Nobody has entered yet.</p>'}
    ${withdrawn.length ? `<details><summary class="cursor-pointer text-muted">${withdrawn.length} withdrawn</summary><div class="mt-2">${table(withdrawn)}</div></details>` : ''}
  </div>`);

  const change = async (x: OrganiserEntry, req: { classId?: string; withdrawn?: boolean }, done: string) => {
    try { await shell.api().changeEntry(eventId, x.id, { ...req, version: x.version }); shell.note(done); }
    catch (e) { if (shell.signedOut(e)) return; shell.note(shell.errText(e), true); }
    void entriesPage(eventId);
  };
  const find = (id: string | undefined) => l.list.find((x) => x.id === id)!;
  const move = (x: OrganiserEntry) => shell.dialog(`Move ${x.name} to another class`, `<label class="f">Class<select name="classId">${d.classes.filter((c) => c.id !== x.classId).map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label>
      <p class="q">Their age and men's or women's classes aren't checked: organisers decide.</p>`, 'Move', async (f) => {
    await change(x, { classId: (f.elements.namedItem('classId') as HTMLSelectElement).value }, `${x.name} moved.`);
  });
  const place = async (x: OrganiserEntry) => {
    try {
      const p = await shell.api().placeLate(eventId, x.id);
      shell.note(`${x.name}: bib ${p.bib}${p.sched ? `, ${p.sched.slice(0, 5)}` : ''}.${p.clash ? ' That start time isn\'t before the next class starts: change it on the run sheet.' : ''}`, p.clash);
    } catch (e) { if (shell.signedOut(e)) return; shell.note(shell.errText(e), true); }
    void entriesPage(eventId);
  };
  for (const b of app().querySelectorAll<HTMLButtonElement>('[data-more]')) b.onclick = () => {
    const x = find(b.dataset.more);
    const r = b.getBoundingClientRect();
    shell.menu(r.right - 220, r.bottom + 4, x.withdrawnAt
      ? [['Bring back', () => void change(x, { withdrawn: false }, `${x.name} is back in.`)]]
      : [
        ...(l.startList && !x.run ? [['Add to start list', () => void place(x)] as [string, () => void]] : []),
        ...(d.classes.length > 1 ? [['Move to another class…', () => move(x)] as [string, () => void]] : []),
        '-' as const,
        ['Withdraw', () => void change(x, { withdrawn: true }, `${x.name} withdrawn.`)],
      ]);
  };
  document.getElementById('addB')?.addEventListener('click', () => addEntry(eventId, d, l, boat));
  document.getElementById('dlMake')?.addEventListener('click', async () => {
    try {
      const k = await shell.api().downloadLink(eventId);
      const box = $('dlBox');
      box.innerHTML = `<div class="panel flex flex-col gap-2"><label class="f">Download link (shown once: copy it now)<input readonly value="${esc(k.link)}" class="mono"></label>
        <div class="flex gap-2"><button id="dlCopy" class="on">Copy link</button></div>
        <p class="q">On the laptop's slalom app, paste it under Download a race. It brings the race's details, classes, entries and start list (never dates of birth or email addresses); from then on the laptop is the race. Making a new link stops this one working.</p></div>`;
      $('dlCopy').onclick = () => void navigator.clipboard.writeText(k.link).then(() => shell.note('Copied.'));
      box.querySelector('input')!.select();
    } catch (e) { if (!shell.signedOut(e)) shell.note(shell.errText(e), true); }
  });
  document.getElementById('dlAgain')?.addEventListener('click', async (ev) => {
    const b = ev.currentTarget as HTMLButtonElement;
    b.disabled = true;
    try {
      const r = await shell.api().latestEntries(eventId);
      const bits = [`${r.added} new`, `${r.withdrawn} withdrawn`].concat(r.startList ? ['and the start list'] : []);
      shell.note(r.added || r.withdrawn || r.startList ? `Latest entries: ${bits.join(', ')}.` : 'Nothing new since last time.');
    } catch (e) { if (shell.signedOut(e)) return; shell.note(shell.errText(e), true); }
    void entriesPage(eventId);
  });
  document.getElementById('slPub')?.addEventListener('click', async () => {
    try { await shell.api().publishStartList(eventId, !l.startList!.publishedAt); shell.note(l.startList!.publishedAt ? 'Taken off the public page.' : 'The start list is on the public page.'); }
    catch (e) { if (shell.signedOut(e)) return; shell.note(shell.errText(e), true); }
    void entriesPage(eventId);
  });
}

/** Add an entry: someone without an account, or a late entry. Labels above their boxes. */
function addEntry(eventId: string, d: EventDetail, l: OrganiserEntries, boat: Map<string, string | null>): void {
  shell.dialog('Add an entry', `<label class="f">Name<input name="name" required maxlength="60" autocomplete="off"></label>
    <label class="f">Club<input name="club" maxlength="60" autocomplete="off" placeholder="Optional"></label>
    <label class="f">Class<select name="classId">${d.classes.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label>
    <label class="f" id="addPartner" hidden>Partner<input name="partnerName" maxlength="60" autocomplete="off"></label>
    <p class="q">For someone without an account, or a late entry. ${l.entries.state === 'closed' ? 'It\'s marked late. ' : ''}Limits don't stop you.</p>`, 'Add entry', async (form) => {
    const el = (n: string) => form.elements.namedItem(n) as HTMLInputElement;
    try {
      const crew = !$('addPartner').hidden;
      const x = await shell.api().addEntry(eventId, { name: el('name').value, club: el('club').value, classId: el('classId').value, ...(crew ? { partnerName: el('partnerName').value } : {}) });
      shell.note(`${x.name} added${x.late ? ' (late)' : ''}.`);
      void entriesPage(eventId);
      return true;
    } catch (e) { if (!shell.signedOut(e)) shell.note(shell.errText(e), true); return false; }
  });
  const f = $<HTMLFormElement>('dlgF');
  const el = (n: string) => f.elements.namedItem(n) as HTMLInputElement;
  const sync = () => { $('addPartner').hidden = crewOf(boat.get(el('classId').value) ?? null) !== 2; el('partnerName').required = !$('addPartner').hidden; };
  el('classId').addEventListener('change', sync);
  sync();
}

/** The timing laptop: the hosted app's download link, or (on the laptop) where the race came from. */
function downloadCard(l: OrganiserEntries, tz: string | null, lead: boolean): string {
  const card = (title: string, text: string, action = '') => `<div class="panel flex flex-col gap-1"><b class="text-[15px]">${title}</b><span class="q">${text}</span>${action ? `<div class="mt-1">${action}</div>` : ''}</div>`;
  if (l.download?.from) {
    return card(`Downloaded from ${esc(l.download.from)}`, `${l.download.fromAt ? `Last on ${esc(when(l.download.fromAt, tz))}. ` : ''}Changes made there since don't come here by themselves. New entries are added and withdrawals marked; nothing on the run sheet moves.`,
      lead ? '<button id="dlAgain">Get latest entries</button>' : '');
  }
  if (shell.mode() !== 'network') return '';
  const d = l.download;
  const make = (label: string) => (lead ? `<button id="dlMake" class="link-btn">${label}</button>` : '');
  if (d?.downloadedAt) return card('Timing laptop has a copy', `Last downloaded ${esc(when(d.downloadedAt, tz))}`, make('Make a new download link'));
  if (d?.linkMadeAt) return card('Download link made', `Made ${esc(when(d.linkMadeAt, tz))}; no laptop has used it yet.`, make('Make a new download link'));
  return card('Timing on a laptop?', 'A slalom app on a laptop at the course can download this race with a link.', make('Make a download link'));
}
