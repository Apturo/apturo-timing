/**
 * Entering on an event's public page: sign in with Apturo, then enter yourself or your children.
 * Each paddler is offered the classes they can enter (by age and men's or women's classes), with
 * a class in each boat they usually race already ticked. The server checks everything again.
 */
import type { PublicEvent, YourEntries, YourPaddlerAtEvent } from '@apturo-timing/slalom-client';
import { privacyLink } from './privacy.js';
import { crewOf } from '@apturo-timing/slalom-rules';
import { $, esc, shell } from './shell.js';

const first = (name: string) => name.split(' ')[0] ?? name;

export async function fillEnter(e: PublicEvent, rerender: () => void): Promise<void> {
  const slot = document.getElementById('enterSlot');
  if (!slot || !e.slug) return;
  if (shell.mode() !== 'network') { slot.innerHTML = '<p class="q">Ask the organisers to enter.</p>'; return; }
  if (!shell.person()) {
    slot.innerHTML = `<p>Enter with an Apturo account: it's free, uses a passkey instead of a password, and remembers your details for next time. Parents enter their children from their own account.</p>
      <div><button id="enterSignIn" class="on">Sign in to enter</button></div>`;
    $('enterSignIn').onclick = () => { location.href = `/auth/sign-in?next=${encodeURIComponent(location.pathname + location.hash)}`; };
    return;
  }
  let y: YourEntries;
  try { y = await shell.api().yourEntries(e.slug); } catch (err) { if (!shell.signedOut(err)) slot.innerHTML = `<p class="text-danger">${esc(shell.errText(err))}</p>`; return; }
  if (!y.paddlers.length) {
    sessionStorage.setItem('backTo', JSON.stringify({ hash: location.hash, name: e.name }));
    slot.innerHTML = `<p>First add who's racing (you, your children or both) under <b>Your paddlers</b>. Then come back here to enter them.</p><div><a class="btn on" href="#/paddlers">Add paddlers</a></div>`;
    return;
  }
  const byId = new Map(e.classes.map((c) => [c.id, c]));
  slot.innerHTML = `<div class="flex flex-col gap-2">${y.paddlers.map((p) => `<div class="flex flex-wrap items-center gap-2 border-t border-line pt-2">
      <b class="min-w-32">${esc(p.name)}</b>
      ${p.entries.map((x) => `<span class="chip">${esc(x.className)}${x.partner ? ` with ${esc(x.partner)}` : ''} <button class="link" data-withdraw="${x.id}" title="Withdraw from ${esc(x.className)}">×</button></span>`).join('')}
      ${p.eligible.some((id) => !p.entries.some((x) => x.classId === id))
        ? `<button data-enter="${p.id}" class="${p.entries.length ? '' : 'on'}">${p.entries.length ? 'Enter another class…' : `Enter ${esc(first(p.name))}…`}</button>`
        : p.eligible.length ? '' : `<span class="q">None of the classes fit ${esc(first(p.name))}'s age and classes.</span>`}
    </div>`).join('')}
    <p class="q">Not who you expected? Change details, add a child or move them to their own account under <a href="#/paddlers">Your paddlers</a>.</p></div>`;

  for (const b of slot.querySelectorAll<HTMLButtonElement>('[data-withdraw]')) b.onclick = () => {
    const x = y.paddlers.flatMap((p) => p.entries.map((en) => ({ p, en }))).find((o) => o.en.id === b.dataset.withdraw)!;
    shell.dialog(`Withdraw ${x.p.name} from ${x.en.className}?`, '<p>You can enter again while entries are open.</p>', 'Withdraw', async () => {
      try { await shell.api().withdraw(e.slug!, x.en.id); shell.note('Withdrawn.'); rerender(); }
      catch (err) { if (!shell.signedOut(err)) shell.note(shell.errText(err), true); return false; }
    });
  };
  for (const b of slot.querySelectorAll<HTMLButtonElement>('[data-enter]')) b.onclick = () => enterDialog(e, y, y.paddlers.find((p) => p.id === b.dataset.enter)!, byId, rerender);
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
      <label>Partner in the C2<select name="partner">${others.map((o) => `<option value="${o.id}">${esc(o.name)}</option>`).join('')}<option value="">Someone else…</option></select></label>
      <label id="partnerNameL"${others.length ? ' hidden' : ''}>Partner's name<input name="partnerName" maxlength="60" autocomplete="off"></label>
    </div>
    <p class="q">${e.hideNames ? 'Names aren\'t shown on this event\'s page: only how many have entered each class.' : `${esc(p.shown)} will be on the event's public entered list with their club and class.`}
      Entries close ${esc(new Date(e.entries.closesAt!).toLocaleDateString('en-NZ', { day: 'numeric', month: 'long' }))}; until then you can withdraw here.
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
