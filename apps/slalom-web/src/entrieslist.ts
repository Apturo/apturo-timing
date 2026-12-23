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
  const active = l.list.filter((x) => !x.withdrawnAt), withdrawn = l.list.filter((x) => x.withdrawnAt);
  const state = l.entries.state === 'open' ? `Entries are open until ${esc(when(l.entries.closesAt, tz))}.`
    : l.entries.state === 'closed' ? `Entries closed ${esc(when(l.entries.closesAt, tz))}. Entries you add now are marked late.`
      : 'This event doesn\'t take entries online: add them here.';
  const how = (x: OrganiserEntry) => (x.byOrganiser ? `added by ${esc(x.enteredBy)}` : `entered by ${esc(x.enteredBy)}`);
  const row = (x: OrganiserEntry, i: number) => `<tr${x.withdrawnAt ? ' class="text-muted"' : ''}>
    <td class="num">${x.withdrawnAt ? '' : i + 1}</td>
    <td class="whitespace-nowrap"><b>${esc(x.name)}</b>${x.partner ? ` &amp; ${esc(x.partner)}` : ''}${x.late ? ' <span class="chip late">late</span>' : ''}</td>
    <td>${esc(x.club)}</td>
    <td class="whitespace-nowrap">${x.run ? `bib <b>${esc(x.run.bib)}</b>${x.run.sched ? ` · ${esc(x.run.sched.slice(0, 5))}` : ''}` : l.startList && !x.withdrawnAt ? `<button data-place="${x.id}" title="After the last start of its class, with the next bib: nobody else moves">Add to start list</button>` : ''}</td>
    <td class="q">${how(x)}, ${esc(when(x.enteredAt, tz))}${x.withdrawnAt ? `<br>withdrawn by ${esc(x.withdrawnBy)}, ${esc(when(x.withdrawnAt, tz))}` : ''}</td>
    <td class="whitespace-nowrap text-right">${x.withdrawnAt ? `<button data-back="${x.id}">Bring back</button>` : `<button data-move="${x.id}">Move…</button> <button data-out="${x.id}">Withdraw</button>`}</td></tr>`;
  const classBlock = (c: EventDetail['classes'][number]) => {
    const here = active.filter((x) => x.classId === c.id);
    const over = c.limit !== null && here.length > c.limit;
    return `<section class="panel flex flex-col gap-2"><h2 class="font-display text-lg font-semibold">${esc(c.name)} <span class="q">${here.length}${c.limit !== null ? ` of ${c.limit}` : ''}</span>${over ? ' <span class="chip late">over the limit</span>' : ''}</h2>
      ${here.length ? `<table class="plain"><tbody>${here.map(row).join('')}</tbody></table>` : '<p class="q">Nobody yet.</p>'}</section>`;
  };
  app().innerHTML = shell.page(`<div class="flex flex-col gap-4">
    <div><a href="#/events/${eventId}" class="text-sm">← Run sheet</a>
      <h1 class="font-display text-2xl font-semibold">Entries: ${esc(d.event.name)}</h1>
      <p class="q">${state} ${active.length} ${active.length === 1 ? 'entry' : 'entries'}${d.page?.slug && d.page.publishedAt ? ` · <a href="#/e/${esc(d.page.slug)}">the public page</a>` : ''}${d.page ? ` · <a href="#/events/${eventId}/page">event page settings</a>` : ''}</p></div>
    ${downloadPanel(l, d.event.timeZone)}
    ${active.length ? (l.startList && l.download?.from
      ? `<div class="panel"><b>Start list:</b> <a href="#/events/${eventId}/sets/${l.startList.setId}">${esc(l.startList.setName)}</a> on the run sheet. <span class="q">It goes on the event page from the hosted app.</span></div>`
      : l.startList
      ? `<div class="panel flex flex-wrap items-center gap-3"><span><b>Start list:</b> <a href="#/events/${eventId}/sets/${l.startList.setId}">${esc(l.startList.setName)}</a> on the run sheet.
          ${l.startList.publishedAt ? 'It\'s on the event page.' : 'Not on the event page yet.'}</span>
          <button id="slPub" class="${l.startList.publishedAt ? '' : 'on'}">${l.startList.publishedAt ? 'Take it off the event page' : 'Put it on the event page'}</button>
          ${l.startList.publishedAt ? '' : '<span class="q w-full">Everyone who entered with an account is emailed their bibs and start times the first time.</span>'}</div>`
      : `<div class="panel flex flex-wrap items-center gap-3"><span>Once entries are in, make the start list from them.</span><a class="btn on" href="#/events/${eventId}/start-list">Make the start list…</a></div>`) : ''}
    ${d.classes.length ? `<form id="addE" class="panel flex flex-wrap items-end gap-3">
      <label>Name<input name="name" required maxlength="60" autocomplete="off"></label>
      <label>Club<input name="club" maxlength="60" autocomplete="off"></label>
      <label>Class<select name="classId">${d.classes.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label>
      <label id="addPartner" hidden>Partner<input name="partnerName" maxlength="60" autocomplete="off"></label>
      <button class="on">Add entry</button>
      <p class="q w-full">For someone without an account, or a late entry. ${l.entries.state === 'closed' ? 'It\'s marked late. ' : ''}Limits don't stop you.</p></form>`
      : `<div class="panel"><p>Add the event's classes first, on <a href="#/events/${eventId}/page">the event page's settings</a>.</p></div>`}
    ${d.classes.map(classBlock).join('')}
    ${withdrawn.length ? `<details class="panel"><summary>${withdrawn.length} withdrawn</summary><table class="plain mt-2"><tbody>${withdrawn.map((x) => row(x, 0).replace('<td class="num"></td>', `<td class="q">${esc(d.classes.find((c) => c.id === x.classId)?.name ?? '')}</td>`)).join('')}</tbody></table></details>` : ''}
  </div>`, true);

  const form = document.getElementById('addE') as HTMLFormElement | null;
  if (form) {
    const el = (n: string) => form.elements.namedItem(n) as HTMLInputElement;
    const sync = () => { $('addPartner').hidden = crewOf(boat.get(el('classId').value) ?? null) !== 2; el('partnerName').required = !$('addPartner').hidden; };
    el('classId').addEventListener('change', sync);
    sync();
    form.onsubmit = async (ev) => {
      ev.preventDefault();
      try {
        const crew = !$('addPartner').hidden;
        const x = await shell.api().addEntry(eventId, { name: el('name').value, club: el('club').value, classId: el('classId').value, ...(crew ? { partnerName: el('partnerName').value } : {}) });
        shell.note(`${x.name} added${x.late ? ' (late)' : ''}.`);
        void entriesPage(eventId).then(() => (document.querySelector<HTMLInputElement>('#addE [name=name]'))?.focus());
      } catch (e) { if (!shell.signedOut(e)) shell.note(shell.errText(e), true); }
    };
  }
  const change = async (x: OrganiserEntry, req: { classId?: string; withdrawn?: boolean }, done: string) => {
    try { await shell.api().changeEntry(eventId, x.id, { ...req, version: x.version }); shell.note(done); }
    catch (e) { if (shell.signedOut(e)) return; shell.note(shell.errText(e), true); }
    void entriesPage(eventId);
  };
  const find = (id: string | undefined) => l.list.find((x) => x.id === id)!;
  document.getElementById('dlMake')?.addEventListener('click', async () => {
    try {
      const k = await shell.api().downloadLink(eventId);
      const box = $('dlBox');
      box.innerHTML = `<label class="f">Download link (shown once: copy it now)<input readonly value="${esc(k.link)}" class="mono"></label>
        <div class="flex gap-2"><button id="dlCopy" class="on">Copy link</button></div>
        <p class="q">On the laptop's slalom app, paste it under Download a race. Making a new link stops this one working.</p>`;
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
    try { await shell.api().publishStartList(eventId, !l.startList!.publishedAt); shell.note(l.startList!.publishedAt ? 'Taken off the event page.' : 'The start list is on the event page.'); }
    catch (e) { if (shell.signedOut(e)) return; shell.note(shell.errText(e), true); }
    void entriesPage(eventId);
  });
  for (const b of app().querySelectorAll<HTMLButtonElement>('[data-place]')) b.onclick = async () => {
    const x = find(b.dataset.place);
    try {
      const p = await shell.api().placeLate(eventId, x.id);
      shell.note(`${x.name}: bib ${p.bib}${p.sched ? `, ${p.sched.slice(0, 5)}` : ''}.${p.clash ? ' That start time isn\'t before the next class starts: change it on the run sheet.' : ''}`, p.clash);
    } catch (e) { if (shell.signedOut(e)) return; shell.note(shell.errText(e), true); }
    void entriesPage(eventId);
  };
  for (const b of app().querySelectorAll<HTMLButtonElement>('[data-out]')) b.onclick = () => { const x = find(b.dataset.out); void change(x, { withdrawn: true }, `${x.name} withdrawn.`); };
  for (const b of app().querySelectorAll<HTMLButtonElement>('[data-back]')) b.onclick = () => { const x = find(b.dataset.back); void change(x, { withdrawn: false }, `${x.name} is back in.`); };
  for (const b of app().querySelectorAll<HTMLButtonElement>('[data-move]')) b.onclick = () => {
    const x = find(b.dataset.move);
    shell.dialog(`Move ${x.name} to another class`, `<label>Class<select name="classId">${d.classes.filter((c) => c.id !== x.classId).map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label>
      <p class="q">Their age and men's or women's classes aren't checked: organisers decide.</p>`, 'Move', async (f) => {
      await change(x, { classId: (f.elements.namedItem('classId') as HTMLSelectElement).value }, `${x.name} moved.`);
    });
  };
}


/** Downloading to a laptop: the hosted app's link, or (on the laptop) where the race came from. */
function downloadPanel(l: OrganiserEntries, tz: string | null): string {
  if (l.download?.from) {
    return `<div class="panel flex flex-wrap items-center gap-3"><span>Downloaded from <b>${esc(l.download.from)}</b>${l.download.fromAt ? `, last on ${esc(when(l.download.fromAt, tz))}` : ''}. Changes made there since don't come here by themselves.</span>
      <button id="dlAgain">Get latest entries</button>
      <span class="q w-full">New entries are added and withdrawals marked; nothing on the run sheet moves. Add a late entry to the start list below.</span></div>`;
  }
  if (shell.mode() !== 'network') return '';
  const d = l.download;
  return `<details class="panel"${d?.linkMadeAt ? ' open' : ''}><summary class="cursor-pointer font-semibold">Timing on a laptop</summary>
    <div class="mt-2 flex flex-col gap-2">
      <p class="q">If the race is timed by a slalom app on a laptop at the course, that laptop downloads it from here with a link: details, classes, entries and start list (never dates of birth or email addresses). From then on the laptop is the race.</p>
      ${d?.linkMadeAt ? `<p>A download link was made ${esc(when(d.linkMadeAt, tz))}${d.downloadedAt ? `; a laptop last downloaded the race ${esc(when(d.downloadedAt, tz))}` : '; no laptop has used it yet'}.</p>` : ''}
      <div id="dlBox"><button id="dlMake">${d?.linkMadeAt ? 'Make a new link (the old one stops working)' : 'Make a download link'}</button></div>
    </div></details>`;
}
