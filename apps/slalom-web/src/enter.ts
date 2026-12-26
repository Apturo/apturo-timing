/**
 * Entries on an event's public page: signing in, who of your paddlers is entered and in what, and
 * withdrawing. Entering itself is step by step (enterrace.ts).
 */
import { signInHere } from './place.js';
import type { PublicEvent, YourEntries, YourPaddlerAtEvent } from '@apturo-timing/slalom-client';
import { openEnter } from './enterrace.js';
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
    $('enterSignIn').onclick = () => signInHere();
    return;
  }
  let y: YourEntries;
  try { y = await shell.api().yourEntries(e.slug); } catch (err) { if (!shell.signedOut(err)) slot.innerHTML = `<p class="text-danger">${esc(shell.errText(err))}</p>`; return; }
  if (!y.paddlers.length) {
    if (!open) { slot.closest('section')?.remove(); return; }
    slot.innerHTML = `<p>Enter yourself, your children or both. You add who's racing on the way, once, and they're remembered for next time.</p><div class="mt-3"><button id="enterGo" class="on">Enter this race</button></div>`;
    $('enterGo').onclick = () => openEnter(e.slug!);
    return;
  }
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
  for (const b of slot.querySelectorAll<HTMLButtonElement>('[data-enter]')) b.onclick = () => openEnter(e.slug!, b.dataset.enter);
  for (const b of slot.querySelectorAll<HTMLButtonElement>('[data-change]')) b.onclick = () => changeDialog(e, find(b.dataset.change), rerender);
}

/** A paddler's entries: withdraw from a class, or enter another. */
function changeDialog(e: PublicEvent, p: YourPaddlerAtEvent, rerender: () => void): void {
  const more = p.eligible.some((id) => !p.entries.some((x) => x.classId === id));
  shell.dialog(`${p.name}'s entries`, `<div class="paddlers">${p.entries.map((x) => `<div class="prow">
      <div class="who"><b>${esc(x.className)}</b><span class="q">${x.partner ? `With ${esc(x.partner)}` : x.run ? `Bib ${esc(x.run.bib)}, starts ${esc(x.run.sched.slice(0, 5))}` : 'Entered'}</span></div>
      <button type="button" data-withdraw="${x.id}">Withdraw</button></div>`).join('')}</div>
    <p class="q">You can withdraw until entries close${more ? ', and enter again' : ''}.</p>`, more ? 'Enter another class' : '', async () => {
    openEnter(e.slug!, p.id);
  });
  for (const b of $<HTMLFormElement>('dlgF').querySelectorAll<HTMLButtonElement>('[data-withdraw]')) b.onclick = () => {
    const x = p.entries.find((en) => en.id === b.dataset.withdraw)!;
    shell.dialog(`Withdraw ${p.name} from ${x.className}?`, `<p>${x.partner ? `${esc(x.partner)} comes out of the ${esc(x.className)} too. ` : ''}You can enter again while entries are open.</p>`, 'Withdraw', async () => {
      try { await shell.api().withdraw(e.slug!, x.id); shell.note('Withdrawn.'); rerender(); }
      catch (err) { if (!shell.signedOut(err)) shell.note(shell.errText(err), true); return false; }
    });
  };
}
