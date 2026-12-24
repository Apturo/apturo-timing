/**
 * Entering on an event's public page: sign in with Apturo, then enter yourself or your children.
 * Each paddler is offered the classes they can enter (by age and men's or women's classes), with
 * a class in each boat they usually race already ticked. The server checks everything again.
 */
import type { PublicEvent, YourEntries, YourPaddlerAtEvent } from '@apturo-timing/slalom-client';
import { privacyLink } from './privacy.js';
import { crewOf } from '@apturo-timing/slalom-rules';
import { $, esc, shell, when } from './shell.js';

const first = (name: string) => name.split(' ')[0] ?? name;

export async function fillEnter(e: PublicEvent, rerender: () => void): Promise<void> {
  const slot = document.getElementById('enterSlot');
  if (!slot || !e.slug) return;
  const open = e.entries.state === 'open';
  if (shell.mode() !== 'network') { slot.innerHTML = '<p class="q">Ask the organisers to enter.</p>'; return; }
  if (!shell.person()) {
    slot.innerHTML = `<p>Enter with an Apturo account: it's free, uses a passkey instead of a password, and remembers your details for next time. Parents enter their children from their own account.</p>
      <div class="mt-3"><button id="enterSignIn" class="on">Sign in to enter</button></div>`;
    $('enterSignIn').onclick = () => { location.href = `/auth/sign-in?next=${encodeURIComponent(location.pathname + location.hash)}`; };
    return;
  }
  let y: YourEntries;
  try { y = await shell.api().yourEntries(e.slug); } catch (err) { if (!shell.signedOut(err)) slot.innerHTML = `<p class="text-danger">${esc(shell.errText(err))}</p>`; return; }
  if (!y.paddlers.length) {
    if (!open) { slot.closest('section')?.remove(); return; }
    sessionStorage.setItem('backTo', JSON.stringify({ hash: location.hash, name: e.name }));
    slot.innerHTML = `<p>First add who's racing (you, your children or both) under <b>Your paddlers</b>. Then come back here to enter them.</p><div class="mt-3"><a class="btn on" href="#/paddlers">Add paddlers</a></div>`;
    return;
  }
  const byId = new Map(e.classes.map((c) => [c.id, c]));
  const canEnter = (p: YourPaddlerAtEvent) => p.eligible.some((id) => !p.entries.some((x) => x.classId === id));
  // One solid button: the first paddler not entered yet.
  const firstNew = open ? y.paddlers.find((p) => !p.entries.length && canEnter(p))?.id : undefined;
  const line = (p: YourPaddlerAtEvent) => {
    if (p.entries.length) {
      const placed = p.entries.filter((x) => x.run);
      return placed.length ? placed.map((x) => `Bib ${esc(x.run!.bib)}, starts ${esc(x.run!.sched.slice(0, 5))}${p.entries.length > 1 ? ` (${esc(x.className)})` : ''}`).join(' · ') : 'Entered';
    }
    return p.eligible.length ? 'Not entered' : `None of the classes fit ${esc(first(p.name))}'s age and classes`;
  };
  slot.innerHTML = `<div class="paddlers">${y.paddlers.map((p) => `<div class="prow">
      <div class="who"><b>${esc(p.name)}</b><span class="q">${line(p)}</span></div>
      ${p.entries.map((x) => `<span class="cl" title="${x.partner ? `With ${esc(x.partner)}` : ''}">${esc(x.className)}</span>`).join('')}
      ${!open ? '' : p.entries.length ? `<button data-change="${p.id}" aria-label="Change ${esc(p.name)}'s entry">Change</button>`
        : canEnter(p) ? `<button data-enter="${p.id}"${p.id === firstNew ? ' class="on"' : ''}>Enter ${esc(first(p.name))}</button>` : ''}
    </div>`).join('')}</div>
    <p class="q mt-3">Not who you expected? Change details, add a child or move them to their own account under <a href="#/paddlers">Your paddlers</a>.</p>`;

  const find = (id: string | undefined) => y.paddlers.find((p) => p.id === id)!;
  for (const b of slot.querySelectorAll<HTMLButtonElement>('[data-enter]')) b.onclick = () => enterDialog(e, y, find(b.dataset.enter), byId, rerender);
  for (const b of slot.querySelectorAll<HTMLButtonElement>('[data-change]')) b.onclick = () => changeDialog(e, y, find(b.dataset.change), byId, rerender);
}

/** A paddler's entries: withdraw from a class, or enter another. */
function changeDialog(e: PublicEvent, y: YourEntries, p: YourPaddlerAtEvent, byId: Map<string, PublicEvent['classes'][number]>, rerender: () => void): void {
  const more = p.eligible.some((id) => !p.entries.some((x) => x.classId === id));
  shell.dialog(`${p.name}'s entries`, `<div class="paddlers">${p.entries.map((x) => `<div class="prow">
      <div class="who"><b>${esc(x.className)}</b><span class="q">${x.partner ? `With ${esc(x.partner)}` : x.run ? `Bib ${esc(x.run.bib)}, starts ${esc(x.run.sched.slice(0, 5))}` : 'Entered'}</span></div>
      <button type="button" data-withdraw="${x.id}">Withdraw</button></div>`).join('')}</div>
    <p class="q">You can withdraw until entries close${more ? ', and enter again' : ''}.</p>`, more ? 'Enter another class' : '', async () => {
    setTimeout(() => enterDialog(e, y, p, byId, rerender));
  });
  for (const b of $<HTMLFormElement>('dlgF').querySelectorAll<HTMLButtonElement>('[data-withdraw]')) b.onclick = () => {
    const x = p.entries.find((en) => en.id === b.dataset.withdraw)!;
    shell.dialog(`Withdraw ${p.name} from ${x.className}?`, `<p>${x.partner ? `${esc(x.partner)} comes out of the ${esc(x.className)} too. ` : ''}You can enter again while entries are open.</p>`, 'Withdraw', async () => {
      try { await shell.api().withdraw(e.slug!, x.id); shell.note('Withdrawn.'); rerender(); }
      catch (err) { if (!shell.signedOut(err)) shell.note(shell.errText(err), true); return false; }
    });
  };
}

function enterDialog(e: PublicEvent, y: YourEntries, p: YourPaddlerAtEvent, byId: Map<string, PublicEvent['classes'][number]>, rerender: () => void): void {
  const entered = new Set(p.entries.map((x) => x.classId));
  const others = y.paddlers.filter((o) => o.id !== p.id);
  const row = (id: string) => {
    const c = byId.get(id)!;
    const full = c.limit !== null && c.entered >= c.limit && !entered.has(id);
    return `<label class="check"><input type="checkbox" name="cls" value="${id}"${entered.has(id) ? ' checked disabled' : p.suggested.includes(id) && !full ? ' checked' : ''}${full ? ' disabled' : ''}>
      <span><b>${esc(c.name)}</b> <span class="q">${esc(c.title !== c.name ? c.title : c.who)}${entered.has(id) ? ' · entered' : full ? ' · full' : p.suggested.includes(id) ? ' · suggested' : ''}</span></span></label>`;
  };
  shell.dialog(`Enter ${p.name}`, `
    <fieldset class="flex flex-col gap-1"><legend class="text-sm text-muted">Classes ${esc(first(p.name))} can enter</legend>${p.eligible.map(row).join('')}</fieldset>
    <div id="crewBox" hidden class="flex flex-col gap-2">
      <label class="f">Partner in the C2<select name="partner">${others.map((o) => `<option value="${o.id}">${esc(o.name)}</option>`).join('')}<option value="">Someone else…</option></select></label>
      <label class="f" id="partnerNameL"${others.length ? ' hidden' : ''}>Partner's name<input name="partnerName" maxlength="60" autocomplete="off"></label>
    </div>
    <p class="q">${e.hideNames ? 'Names aren\'t shown on this event\'s page: only how many have entered each class.' : `${esc(p.shown)} will be on the event's public entered list with their club and class.`}
      Entries close ${esc(when(e.entries.closesAt, e.timeZone))}; until then you can withdraw here.
      Organisers see the name, club and class, never the date of birth. ${privacyLink('How entries are kept')}</p>`, 'Enter', async (f) => {
    const classIds = [...f.querySelectorAll<HTMLInputElement>('input[name=cls]:checked:not(:disabled)')].map((i) => i.value);
    if (!classIds.length) { shell.note('Tick a class first.', true); return false; }
    const crew = classIds.some((id) => crewOf(byId.get(id)?.boat ?? null) === 2);
    const sel = f.elements.namedItem('partner') as HTMLSelectElement, nm = (f.elements.namedItem('partnerName') as HTMLInputElement).value.trim();
    try {
      await shell.api().enter(e.slug!, { paddlerId: p.id, classIds, ...(crew ? (sel.value ? { partnerId: sel.value } : { partnerName: nm }) : {}) });
      shell.note(`${p.name} is entered.`);
      rerender();
    } catch (err) { if (!shell.signedOut(err)) shell.note(shell.errText(err), true); return false; }
  });
  const f = $<HTMLFormElement>('dlgF');
  const sync = () => {
    const crew = [...f.querySelectorAll<HTMLInputElement>('input[name=cls]:checked:not(:disabled)')].some((i) => crewOf(byId.get(i.value)?.boat ?? null) === 2);
    $('crewBox').hidden = !crew;
    $('partnerNameL').hidden = !!(f.elements.namedItem('partner') as HTMLSelectElement).value;
  };
  f.addEventListener('change', sync);
  sync();
}
