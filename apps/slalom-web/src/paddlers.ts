/**
 * Your paddlers (`#/paddlers`, network mode): you and the children you enter, registered once with
 * a date of birth so every event can suggest their classes. A child old enough for their own
 * account is moved there with a one-time code.
 */
import { privacyLink } from './privacy.js';
import { type MyPaddler, shownName } from '@apturo-timing/slalom-client';
import { RACES } from '@apturo-timing/slalom-rules';
import { $, app, esc, shell } from './shell.js';

const raceLabel = (code: string) => RACES.find((r) => r.code === code)?.label ?? code;

function form(p: Partial<MyPaddler>, first: boolean): string {
  const v = (x: unknown) => esc(x ?? '');
  return `<label class="f">Name<input name="name" required maxlength="60" autocomplete="${first ? 'name' : 'off'}" value="${v(p.name)}"></label>
    <label class="f">Date of birth<input name="birthDate" type="date" required value="${v(p.birthDate)}"></label>
    <fieldset class="flex flex-col gap-1"><legend class="text-sm text-muted">Usually races <span class="q">(most tick one)</span></legend>
      <div class="grid grid-cols-2 gap-x-6 gap-y-1">${RACES.map((r) => `<label class="check"><input type="checkbox" name="races" value="${r.code}" data-sex="${r.sex ?? ''}"${p.races?.includes(r.code) ? ' checked' : ''}> ${esc(r.label)}</label>`).join('')}</div>
    </fieldset>
    <label class="f">Club<input name="club" maxlength="60" value="${v(p.club)}" placeholder="Optional"></label>
    <fieldset class="flex flex-col gap-1"><legend class="text-sm text-muted">Name on public lists and results</legend>
      <label class="check"><input type="radio" name="showAs" value="full"${p.showAs !== 'initial' ? ' checked' : ''}> In full</label>
      <label class="check"><input type="radio" name="showAs" value="initial"${p.showAs === 'initial' ? ' checked' : ''}> First name and initial <span class="q" data-eg></span></label>
    </fieldset>
    <label class="check"><input type="checkbox" name="self"${p.self || first ? ' checked' : ''}> This is me</label>
    <p class="q">Each event suggests the class that fits their age in these boats (K1M U16, K1M Junior…); they can still enter others. The date of birth is only for that (age groups go by the year you were born). Organisers never see it. ${privacyLink('Privacy')}</p>`;
}

function read(f: HTMLFormElement) {
  const el = (n: string) => f.elements.namedItem(n) as HTMLInputElement;
  return {
    name: el('name').value.trim(), birthDate: el('birthDate').value,
    races: [...f.querySelectorAll<HTMLInputElement>('input[name=races]:checked')].map((i) => i.value) as ('K1W' | 'K1M' | 'C1W' | 'C1M' | 'C2X')[],
    club: el('club').value.trim(), showAs: (f.querySelector<HTMLInputElement>('input[name=showAs]:checked')?.value ?? 'full') as 'full' | 'initial',
    self: el('self').checked,
  };
}

/** Ticking a women's class unticks the men's ones and the other way round: never both. */
function oneSex(): void {
  const f = $<HTMLFormElement>('dlgF');
  f.addEventListener('change', (ev) => {
    const t = ev.target as HTMLInputElement;
    if (t.name !== 'races' || !t.checked || !t.dataset.sex) return;
    for (const i of f.querySelectorAll<HTMLInputElement>('input[name=races]')) if (i.dataset.sex && i.dataset.sex !== t.dataset.sex) i.checked = false;
  });
}

/** Nothing ticked: say so and keep the dialog open. */
function noRaces(f: HTMLFormElement): boolean {
  if (f.querySelector('input[name=races]:checked')) return false;
  shell.note('Tick what they usually race: K1 men, C1 women…', true);
  return true;
}

/** The example beside "First name and initial", from what's typed. */
function liveExample(): void {
  oneSex();
  const f = $<HTMLFormElement>('dlgF'), eg = f.querySelector<HTMLElement>('[data-eg]'), name = f.elements.namedItem('name') as HTMLInputElement | null;
  if (!eg || !name) return;
  const show = () => { eg.textContent = name.value.trim().includes(' ') ? `(${shownName(name.value, 'initial')})` : ''; };
  name.addEventListener('input', show);
  show();
}

const age = (birth: string | null) => {
  if (!birth) return '';
  const b = new Date(`${birth}T12:00:00Z`), n = new Date();
  return String(n.getUTCFullYear() - b.getUTCFullYear() - (n.getUTCMonth() * 100 + n.getUTCDate() < b.getUTCMonth() * 100 + b.getUTCDate() ? 1 : 0));
};

export async function paddlersPage(): Promise<void> {
  if (shell.mode() !== 'network') {
    app().innerHTML = shell.page(`<div class="panel flex flex-col gap-3"><h1 class="font-display text-2xl font-semibold">Your paddlers</h1>
      <p>Paddlers register with an Apturo account on the hosted app, then enter events there. This app runs on its own, so its races are set up by their organisers.</p></div>`);
    return;
  }
  let list: MyPaddler[];
  try { list = await shell.api().myPaddlers(); } catch (e) { if (!shell.signedOut(e)) shell.note(shell.errText(e), true); return; }
  const hasSelf = list.some((p) => p.self);
  let back: { hash: string; name: string } | null = null;
  try { back = JSON.parse(sessionStorage.getItem('backTo') ?? 'null'); } catch { /* ignore */ }
  app().innerHTML = shell.page(`<div class="flex flex-col gap-4">
    ${back && list.length ? `<div class="panel flex flex-wrap items-center gap-3" style="border-color:var(--ap-success)"><span>Ready to enter?</span><a class="btn on" href="${esc(back.hash)}" id="backTo">Back to ${esc(back.name)}</a></div>` : ''}
    <div><h1 class="font-display text-2xl font-semibold">Your paddlers</h1>
      <p class="q">You, and any children you enter. Their details are kept for every event, so entering takes a tap or two.</p></div>
    <div class="panel flex flex-col gap-2">
      ${list.length ? list.map((p) => `<div class="flex flex-wrap items-center gap-3 border-b border-line py-2 last:border-0">
        <div class="flex-1"><b>${esc(p.name)}</b>${p.self ? ' <span class="q">(you)</span>' : ''}
          <div class="q">${p.races.length ? '' : '<span class="text-danger">Tick what they race (Change) </span>'}${esc([p.races.map(raceLabel).join(', '), p.birthDate ? `age ${age(p.birthDate)}` : '', p.club, p.showAs === 'initial' ? `shown as ${shownName(p.name, 'initial')}` : ''].filter(Boolean).join(' · '))}</div></div>
        <button data-edit="${p.id}">Change</button>
        ${p.self ? '' : `<button data-give="${p.id}" title="For a child old enough to have their own Apturo account">Move to their own account…</button>`}
        <button data-del="${p.id}">Delete</button></div>`).join('')
      : '<p>No paddlers yet. Add yourself if you race, and any children you enter.</p>'}
      <div class="flex flex-wrap gap-2 pt-2"><button id="addP" class="on">${hasSelf || list.length ? 'Add a paddler' : 'Add yourself'}</button><button id="claimP">I have a code…</button></div>
    </div></div>`);

  document.getElementById('backTo')?.addEventListener('click', () => sessionStorage.removeItem('backTo'));
  const add = () => {
    shell.dialog(list.length ? 'Add a paddler' : 'Add yourself', form({}, !hasSelf), 'Add', async (f) => {
      if (noRaces(f)) return false;
      try { await shell.api().addPaddler(read(f)); shell.note('Added.'); void paddlersPage(); }
      catch (e) { if (!shell.signedOut(e)) shell.note(shell.errText(e), true); return false; }
    });
    if (hasSelf) ($<HTMLFormElement>('dlgF').elements.namedItem('self') as HTMLInputElement).checked = false;
    liveExample();
  };
  $('addP').onclick = add;
  $('claimP').onclick = () => shell.dialog('Use a code', `<p>A parent who entered you can give you a code to move you to your own account, with your details.</p>
    <label class="f">Code<input name="code" required maxlength="20" autocomplete="off" placeholder="ABCD-EFGH" style="text-transform:uppercase"></label>`, 'Use it', async (f) => {
    try {
      const p = await shell.api().claimPaddler((f.elements.namedItem('code') as HTMLInputElement).value);
      shell.note(`${p.name} is now on your account.`); void paddlersPage();
    } catch (e) { if (!shell.signedOut(e)) shell.note(shell.errText(e), true); return false; }
  });
  for (const b of app().querySelectorAll<HTMLButtonElement>('[data-edit]')) b.onclick = () => {
    const p = list.find((x) => x.id === b.dataset.edit)!;
    shell.dialog(`Change ${p.name}`, form(p, false), 'Save', async (f) => {
      if (noRaces(f)) return false;
      try { await shell.api().updatePaddler(p.id, { ...read(f), version: p.version }); shell.note('Saved.'); void paddlersPage(); }
      catch (e) { if (!shell.signedOut(e)) { shell.note(shell.errText(e), true); void paddlersPage(); } }
    });
    liveExample();
  };
  for (const b of app().querySelectorAll<HTMLButtonElement>('[data-give]')) b.onclick = async () => {
    const p = list.find((x) => x.id === b.dataset.give)!;
    try {
      const c = await shell.api().transferCode(p.id);
      shell.dialog(`Move ${p.name} to their own account`, `<p>Once ${esc(p.name.split(' ')[0])} has signed in with their own Apturo account, they open <b>Your paddlers</b>, choose <b>I have a code…</b> and type:</p>
        <p class="text-center font-mono text-3xl tracking-widest">${esc(c.code)}</p>
        <p class="q">It works once, for a week. Their details and entries move with them, and they'll no longer be on your list. Asking again makes a new code.</p>`, '', async () => true);
    } catch (e) { if (!shell.signedOut(e)) shell.note(shell.errText(e), true); }
  };
  for (const b of app().querySelectorAll<HTMLButtonElement>('[data-del]')) b.onclick = () => {
    const p = list.find((x) => x.id === b.dataset.del)!;
    shell.dialog(`Delete ${p.name}?`, `<p>Their date of birth and details are deleted. Their name stays on start lists and results already made.</p>`, 'Delete', async () => {
      try { await shell.api().removePaddler(p.id); shell.note(`${p.name} deleted.`); void paddlersPage(); }
      catch (e) { if (!shell.signedOut(e)) shell.note(shell.errText(e), true); return false; }
    });
  };
}
