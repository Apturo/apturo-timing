/**
 * Making the start list from the entries (`#/events/<id>/start-list`, the event's leads): the
 * classes' order, a draw or the order entered, bibs, start times and gaps, with a live preview
 * and warnings for paddlers starting too close together. It goes into the first run with no boats yet.
 */
import type { EventDetail, OrganiserEntries, StartListPreview, StartListRequest } from '@apturo-timing/slalom-client';
import { $, app, esc, shell } from './shell.js';

const newSeed = () => Math.floor(Math.random() * 2 ** 31);

export async function startListPage(eventId: string): Promise<void> {
  let d: EventDetail, l: OrganiserEntries;
  try { [d, l] = await Promise.all([shell.api().event(eventId), shell.api().entries(eventId)]); }
  catch (e) { if (!shell.signedOut(e)) app().innerHTML = shell.page(`<div class="panel"><p>${esc(shell.errText(e))}</p></div>`); return; }
  if (l.startList) { location.hash = `#/events/${eventId}/entries`; return; }
  // The run it's for: the first with no boats yet (Run 1, or Heats).
  const waiting = d.sets.filter((x) => !d.runs.some((r) => r.setId === x.id));
  const count = new Map<string, number>();
  for (const x of l.list) if (!x.withdrawnAt) count.set(x.classId, (count.get(x.classId) ?? 0) + 1);
  // Classes with entries first, in the event's order; empty ones can be ticked too.
  let order = d.classes.map((c) => c.id);
  const on = new Set(d.classes.filter((c) => count.get(c.id)).map((c) => c.id));
  let seed = newSeed();
  const name = new Map(d.classes.map((c) => [c.id, c.name]));

  app().innerHTML = shell.racePage(d, 'entries', `<div class="flex flex-col gap-4">
    <div><h2 class="font-display text-[28px] font-bold leading-tight">Make the start list</h2>
      <p class="q">From the ${[...count.values()].reduce((a, b) => a + b, 0)} entries of ${esc(d.event.name)}, for one run on the run sheet. Change anything there afterwards; late entries are added to it from Entries.</p></div>
    <div class="grid gap-4 md:grid-cols-[22rem_1fr]">
      <form id="slF" class="panel flex flex-col gap-3">
        ${waiting.length ? `<label class="f">For<select name="setName">${waiting.map((x) => `<option>${esc(x.name)}</option>`).join('')}</select></label>` : '<label class="f">Name of the run<input name="setName" value="Run 1" maxlength="40"></label>'}
        <fieldset class="flex flex-col gap-1"><legend class="text-sm text-muted">Classes, in start order</legend><div id="clsList" class="flex flex-col gap-1"></div></fieldset>
        <fieldset class="flex flex-col gap-1"><legend class="text-sm text-muted">Within each class</legend>
          <label class="check"><input type="radio" name="order" value="draw" checked> A draw <button type="button" id="redraw" class="ml-2">Draw again</button></label>
          <label class="check"><input type="radio" name="order" value="entered"> The order they entered</label></fieldset>
        <div class="flex gap-3"><label class="f">First bib<input name="firstBib" type="number" min="0" value="1" class="w-24"></label>
          <label class="f flex-1">Bibs to skip<input name="skipBibs" placeholder="e.g. 13, 20-25"></label></div>
        <div class="flex gap-3"><label class="f">First start<input name="firstStart" placeholder="10:00" class="w-28"></label>
          <label class="f">Every (seconds)<input name="interval" type="number" min="0" value="60" class="w-24"></label></div>
        <div class="flex gap-3"><label class="f">Extra gap between classes (seconds)<input name="classGap" type="number" min="0" value="0" class="w-24"></label></div>
        <label class="f">Warn when one paddler's starts are less than (minutes)<input name="warnWithinMinutes" type="number" min="0" value="10" class="w-24"></label>
        <button id="makeB" class="on">Make the start list</button>
      </form>
      <div id="pv" class="panel flex flex-col gap-2"><p class="q">Working out the preview…</p></div>
    </div></div>`);

  const f = $<HTMLFormElement>('slF');
  const el = (n: string) => f.elements.namedItem(n) as HTMLInputElement;
  const drawClasses = () => {
    $('clsList').innerHTML = order.map((id, i) => `<div class="flex items-center gap-2">
      <label class="check flex-1"><input type="checkbox" data-on="${id}"${on.has(id) ? ' checked' : ''}> <b>${esc(name.get(id))}</b> <span class="q">${count.get(id) ?? 0}</span></label>
      <button type="button" data-up="${i}" title="Earlier"${i === 0 ? ' disabled' : ''}>↑</button><button type="button" data-down="${i}" title="Later"${i === order.length - 1 ? ' disabled' : ''}>↓</button></div>`).join('');
    for (const b of $('clsList').querySelectorAll<HTMLInputElement>('[data-on]')) b.onchange = () => { if (b.checked) on.add(b.dataset.on!); else on.delete(b.dataset.on!); void preview(); };
    const swap = (i: number, j: number) => { [order[i], order[j]] = [order[j]!, order[i]!]; drawClasses(); void preview(); };
    for (const b of $('clsList').querySelectorAll<HTMLButtonElement>('[data-up]')) b.onclick = () => swap(Number(b.dataset.up), Number(b.dataset.up) - 1);
    for (const b of $('clsList').querySelectorAll<HTMLButtonElement>('[data-down]')) b.onclick = () => swap(Number(b.dataset.down), Number(b.dataset.down) + 1);
  };
  const req = (): StartListRequest => ({
    setName: el('setName').value.trim() || 'Run 1', classOrder: order.filter((id) => on.has(id)),
    order: (f.querySelector<HTMLInputElement>('input[name=order]:checked')?.value ?? 'draw') as 'draw' | 'entered', seed,
    firstBib: Number(el('firstBib').value) || 0, skipBibs: el('skipBibs').value, firstStart: el('firstStart').value.trim(),
    interval: Number(el('interval').value) || 0, classGap: Number(el('classGap').value) || 0, warnWithinMinutes: Number(el('warnWithinMinutes').value) || 0,
  });
  let asked = 0;
  const preview = async () => {
    const mine = ++asked;
    const r = req();
    if (!r.classOrder.length) { $('pv').innerHTML = '<p>Tick at least one class.</p>'; return; }
    let p: StartListPreview;
    try { p = await shell.api().previewStartList(eventId, r); } catch (e) { if (mine === asked && !shell.signedOut(e)) $('pv').innerHTML = `<p class="text-danger">${esc(shell.errText(e))}</p>`; return; }
    if (mine !== asked) return;
    $('pv').innerHTML = `<h2 class="font-display text-lg font-semibold">Preview <span class="q">${p.rows.length} starts${p.leftOut ? `; ${p.leftOut} in classes not ticked are left off` : ''}</span></h2>
      ${p.warnings.length ? `<div class="flex flex-col gap-1 rounded border p-2 text-sm" style="border-color:var(--ap-amber)">${p.warnings.map((w) => `<span>⚠ ${esc(w.text)}</span>`).join('')}</div>` : ''}
      <table class="plain"><thead><tr><th class="num">Bib</th><th>Start</th><th>Class</th><th>Name</th><th>Club</th></tr></thead>
      <tbody>${p.rows.map((x) => `<tr><td class="num">${esc(x.bib)}</td><td class="mono">${esc(x.sched)}</td><td>${esc(x.className)}</td><td>${esc(x.name)}</td><td>${esc(x.club)}</td></tr>`).join('')}</tbody></table>`;
  };
  drawClasses();
  f.addEventListener('input', () => void preview());
  f.addEventListener('change', () => void preview());
  $('redraw').onclick = () => { seed = newSeed(); void preview(); };
  f.onsubmit = async (ev) => {
    ev.preventDefault();
    try {
      const made = await shell.api().makeStartList(eventId, req());
      shell.note(`Start list made: ${made.runs} starts in ${req().setName}.`);
      location.hash = `#/events/${eventId}/sets/${made.setId}`;
    } catch (e) { if (!shell.signedOut(e)) shell.note(shell.errText(e), true); }
  };
  void preview();
}
