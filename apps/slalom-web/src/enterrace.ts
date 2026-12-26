/**
 * Entering a race (`#/e/<address>/enter`): who's racing, which classes, then check and enter. Each
 * paddler is offered only the classes they can enter (by age, and women's or men's), with one in
 * each boat they usually race already ticked. The server checks everything again. Withdrawing and
 * changes stay on the event page.
 */
import type { PublicEvent, YourEntries, YourPaddlerAtEvent } from '@apturo-timing/slalom-client';
import { crewOf } from '@apturo-timing/slalom-rules';
import { livePaddlerForm, noRaces, paddlerForm, readPaddler } from './paddlers.js';
import { fixPrivacyLinks, privacyLink } from './privacy.js';
import { $, app, days, esc, prose, shell, when } from './shell.js';
import { option, type Problem, review, showDone, showWizard, Trail, wireReview, type WizardStep } from './wizard.js';

interface State {
  e: PublicEvent;
  y: YourEntries;
  who: Set<string>;
  /** New classes for each paddler (not the ones they're entered in already). */
  cls: Map<string, Set<string>>;
  /** Who's in the C2 with them: another of your paddlers, or a name. */
  partner: Map<string, { id: string; name: string }>;
  adding: boolean;
  reached: number;
  trail: Trail;
}
let st: State | null = null;
/** Ticked already, from the button that was pressed. */
let first: string | null = null;
/** Entered: Back goes to the event, not into answers that have been used. */
let done = '';

const firstName = (name: string) => name.split(' ')[0] ?? name;
const list = (l: string[]) => (l.length > 1 ? `${l.slice(0, -1).join(', ')} and ${l.at(-1)}` : l[0] ?? '');
const home = (slug: string) => `#/e/${slug}`;

/** Start entering, with this paddler ticked. */
export function openEnter(slug: string, paddlerId?: string): void {
  st = null;
  done = '';
  first = paddlerId ?? null;
  location.hash = `${home(slug)}/enter`;
}

const classOf = (s: State, id: string) => s.e.classes.find((c) => c.id === id)!;
const isIn = (p: YourPaddlerAtEvent, id: string) => p.entries.some((x) => x.classId === id);
const full = (s: State, id: string) => { const c = classOf(s, id); return c.limit !== null && c.entered >= c.limit; };
const canEnter = (s: State, p: YourPaddlerAtEvent) => p.eligible.some((id) => !isIn(p, id) && !full(s, id));
const chosen = (s: State) => s.y.paddlers.filter((p) => s.who.has(p.id));
const picked = (s: State, p: YourPaddlerAtEvent) => p.eligible.filter((id) => s.cls.get(p.id)?.has(id));
const isCrew = (s: State, id: string) => crewOf(classOf(s, id).boat) === 2;
const names = (s: State) => { const l = chosen(s).map((p) => firstName(p.name)); return new Set(l).size === l.length ? list(l) : list(chosen(s).map((p) => p.name)); };

/** Tick a paddler: their suggested classes with them, the first time. */
function tick(s: State, id: string): void {
  s.who.add(id);
  const p = s.y.paddlers.find((x) => x.id === id);
  if (p && !s.cls.has(id)) s.cls.set(id, new Set(p.suggested.filter((c) => !isIn(p, c) && !full(s, c))));
  if (!s.partner.has(id)) s.partner.set(id, { id: s.y.paddlers.find((o) => o.id !== id)?.id ?? '', name: '' });
}

function whoStep(s: State, redraw: () => void): WizardStep {
  const none = !s.y.paddlers.length, open = s.adding || none;
  return {
    label: 'Who\'s racing', title: 'Who\'s racing?', hint: () => (none ? 'Add who\'s racing: you, a child you enter, or both. They\'re remembered for next time.' : ''),
    body: () => `${none ? '' : `<div role="group" aria-label="Your paddlers" class="opts" id="eWho">${s.y.paddlers.map((p) => {
      const can = canEnter(s, p), now = p.entries.map((x) => x.className);
      return option({ type: 'checkbox', name: 'who', value: p.id, label: p.name, on: s.who.has(p.id), off: !can,
        sub: now.length ? `Already entered in ${list(now)}${can ? '' : ', with no other classes to enter'}` : can ? 'Not entered yet' : p.eligible.length ? 'Their classes are full' : `None of the classes fit ${firstName(p.name)}'s age and classes` });
    }).join('')}</div>`}
      ${open ? `<form id="addF" class="panel flex flex-col gap-4" novalidate><h2 class="m-0 font-display text-xl font-semibold">Add a paddler</h2>${paddlerForm({}, !s.y.paddlers.some((p) => p.self))}
        <div class="flex gap-2">${none ? '' : '<button type="button" id="addNo" class="step flex-1">Cancel</button>'}<button class="step flex-1">Add</button></div></form>`
    : '<button type="button" id="addB" class="quiet step">Add a paddler</button>'}`,
    wire: (root) => {
      root.addEventListener('change', (ev) => {
        const i = ev.target as HTMLInputElement;
        if (i.name === 'who') { if (i.checked) tick(s, i.value); else s.who.delete(i.value); }
      });
      const show = (v: boolean) => { s.adding = v; redraw(); (v ? document.querySelector<HTMLElement>('#addF input') : document.getElementById('addB'))?.focus(); };
      document.getElementById('addB')?.addEventListener('click', () => show(true));
      document.getElementById('addNo')?.addEventListener('click', () => show(false));
      const f = document.getElementById('addF') as HTMLFormElement | null;
      if (!f) return;
      livePaddlerForm(f);
      f.onsubmit = async (ev) => {
        ev.preventDefault();
        if (!f.reportValidity() || noRaces(f)) return;
        const b = f.querySelector<HTMLButtonElement>('button:not([type=button])')!;
        b.disabled = true;
        try {
          const p = await shell.api().addPaddler(readPaddler(f));
          s.y = await shell.api().yourEntries(s.e.slug!);
          s.adding = false;
          const at = s.y.paddlers.find((x) => x.id === p.id);
          if (at && canEnter(s, at)) tick(s, p.id);
          else shell.note(`${p.name} is added, but can't enter any of this race's classes.`, true);
          redraw();
        } catch (x) { b.disabled = false; if (!shell.signedOut(x)) shell.note(shell.errText(x), true); }
      };
    },
    check: () => {
      // Something typed but not added yet would be lost.
      const nm = document.querySelector<HTMLInputElement>('#addF input[name=name]')?.value.trim();
      if (nm) return { text: `Press Add to add ${nm} first.`, at: '#addF' };
      return chosen(s).length ? null : { text: none ? 'Add who\'s racing to continue.' : 'Tick at least one paddler.', at: none ? '#addF' : '#eWho' };
    },
    sum: () => list(chosen(s).map((p) => p.name)),
  };
}

function classesStep(s: State): WizardStep {
  return {
    label: 'Classes', title: 'Which classes?',
    body: () => chosen(s).map((p) => {
      const others = s.y.paddlers.filter((o) => o.id !== p.id), mate = s.partner.get(p.id) ?? { id: '', name: '' };
      const crew = picked(s, p).some((id) => isCrew(s, id));
      return `<section role="group" aria-label="${esc(p.name)}" class="flex flex-col gap-3" id="p-${p.id}" data-p="${p.id}"><h2 class="m-0 font-display text-xl font-semibold">${esc(p.name)}</h2>
        ${p.eligible.map((id) => {
    const c = classOf(s, id), had = isIn(p, id), no = !had && full(s, id);
    return option({ type: 'checkbox', name: `cls-${p.id}`, value: id, label: c.name, on: had || !!s.cls.get(p.id)?.has(id), off: had || no,
      sub: `${c.title !== c.name ? c.title : c.who}${had ? ', already entered' : no ? ', full' : p.suggested.includes(id) ? ', suggested' : ''}` });
  }).join('')}
        <div class="flex flex-col gap-4" data-crew${crew ? '' : ' hidden'}>
          <label class="wizf"><span>${esc(firstName(p.name))}'s partner in the C2</span><select name="partner">${others.map((o) => `<option value="${o.id}"${o.id === mate.id ? ' selected' : ''}>${esc(o.name)}</option>`).join('')}<option value=""${mate.id ? '' : ' selected'}>Someone else…</option></select></label>
          <label class="wizf" data-pname${mate.id ? ' hidden' : ''}><span>Partner's name</span><input name="partnerName" maxlength="60" autocomplete="off" value="${esc(mate.name)}"></label></div></section>`;
    }).join(''),
    wire: (root) => {
      for (const sec of root.querySelectorAll<HTMLElement>('[data-p]')) {
        const id = sec.dataset.p!, sel = sec.querySelector('select')!, nm = sec.querySelector<HTMLInputElement>('input[name=partnerName]')!;
        const keep = () => {
          s.cls.set(id, new Set([...sec.querySelectorAll<HTMLInputElement>('input[type=checkbox]:checked:not(:disabled)')].map((i) => i.value)));
          s.partner.set(id, { id: sel.value, name: nm.value.trim() });
          sec.querySelector<HTMLElement>('[data-crew]')!.hidden = ![...s.cls.get(id)!].some((c) => isCrew(s, c));
          sec.querySelector<HTMLElement>('[data-pname]')!.hidden = !!sel.value;
        };
        sec.addEventListener('input', keep);
        sec.addEventListener('change', keep);
      }
    },
    check: () => {
      for (const p of chosen(s)) {
        if (!picked(s, p).length) return { text: `Choose a class for ${firstName(p.name)}.`, at: `[id="p-${p.id}"]` };
        const mate = s.partner.get(p.id);
        if (picked(s, p).some((id) => isCrew(s, id)) && !mate?.id && !mate?.name) return { text: `Who's paddling the C2 with ${firstName(p.name)}?`, at: `[id="p-${p.id}"] input[name=partnerName]` };
      }
      return null;
    },
    sum: () => list([...new Set(chosen(s).flatMap((p) => picked(s, p).map((id) => classOf(s, id).name)))]),
  };
}

const mateName = (s: State, p: YourPaddlerAtEvent) => { const m = s.partner.get(p.id); return m?.id ? s.y.paddlers.find((o) => o.id === m.id)?.name ?? '' : m?.name ?? ''; };

function checkStep(s: State, go: (n: number) => void): WizardStep {
  const e = s.e;
  return {
    label: 'Check and enter', title: 'Check and enter',
    body: () => {
      const shown = list(chosen(s).map((p) => p.shown));
      const one = chosen(s).length === 1;
      return `${review(chosen(s).map((p) => ({ step: 2, bare: true, what: `${p.name}'s classes`, a: p.name, b: picked(s, p).map((id) => { const c = classOf(s, id); return `${c.name}${c.title !== c.name ? `, ${c.title}` : ''}${isCrew(s, id) ? `, with ${mateName(s, p)}` : ''}`; }).join(' and ') })))}
      <div class="wizfacts">${e.fees.trim() ? `<div><b>Fees</b><div class="prose">${prose(e.fees)}</div></div>` : ''}
        <div><b>Changes</b><p>You can withdraw, or enter other classes, until entries close ${esc(when(e.entries.closesAt, e.timeZone))}.</p></div>
        <div><b>Who sees it</b><p>${e.hideNames ? 'Names aren\'t shown on this event\'s page: only how many have entered each class, then bibs, clubs and classes on the start list and results.'
    : `${esc(shown)} will be on the event's public entered list with ${one ? 'their club and class' : 'their clubs and classes'}.`} Organisers see the name, club and class, never the date of birth. ${privacyLink('How entries are kept')}</p></div></div>`;
    },
    wire: (root) => { wireReview(root, go); fixPrivacyLinks(); },
  };
}

export async function enterRacePage(slug: string, step: number): Promise<void> {
  if (done === slug) { location.replace(home(slug)); return; }
  const at = location.hash;
  if (!st || st.e.slug !== slug) {
    if (step > 1) { location.replace(`${home(slug)}/enter/1`); return; } // Reloaded half way: the answers were only on this page.
    app().innerHTML = shell.publicPage('<p class="q">Loading…</p>');
    try {
      const [e, y] = await Promise.all([shell.api().publicEvent(slug), shell.api().yourEntries(slug)]);
      if (location.hash !== at) return;
      if (e.entries.state !== 'open') { shell.note('Entries aren\'t open for this race.', true); location.replace(home(slug)); return; }
      st = { e, y, who: new Set(), cls: new Map(), partner: new Map(), adding: false, reached: 1, trail: new Trail((n) => `${home(slug)}/enter/${n}`) };
      // The one asked for, or the only one there is.
      const can = y.paddlers.filter((p) => canEnter(st!, p)), start = can.find((p) => p.id === first) ?? (can.length === 1 ? can[0] : undefined);
      if (start) tick(st, start.id);
      first = null;
    } catch (x) { if (!shell.signedOut(x)) { shell.note(shell.errText(x), true); location.replace(home(slug)); } return; }
  }
  const s = st;
  if (step > s.reached) { location.replace(`${home(slug)}/enter/${s.reached}`); return; }
  s.trail.shown(step);
  const go = (n: number) => { s.reached = Math.max(s.reached, n); s.trail.go(step, n); };
  const draw = () => showWizard({
    name: 'Enter', about: s.e.name, at: step, reached: s.reached, go,
    steps: [whoStep(s, draw), classesStep(s), checkStep(s, go)],
    leave: { label: 'Close', run: () => { st = null; location.hash = home(slug); } },
    finish: { label: () => `Enter ${names(s)}`, run: () => enterAll(s) },
  });
  draw();
}

/** Enter them one at a time, so one that's refused doesn't stop the others; then say who's in and who isn't. */
async function enterAll(s: State): Promise<Problem | void> {
  const slug = s.e.slug!, inNow: YourPaddlerAtEvent[] = [], out: { p: YourPaddlerAtEvent; why: string }[] = [];
  for (const p of chosen(s)) {
    const classIds = picked(s, p), mate = s.partner.get(p.id);
    try {
      s.y = await shell.api().enter(slug, { paddlerId: p.id, classIds, ...(classIds.some((id) => isCrew(s, id)) ? (mate?.id ? { partnerId: mate.id } : { partnerName: mate?.name }) : {}) });
      inNow.push(p);
    } catch (x) {
      if (shell.signedOut(x)) return;
      out.push({ p, why: shell.errText(x) });
    }
  }
  if (!inNow.length) return { text: `${out.length > 1 ? 'Nobody was entered. ' : `${out[0]!.p.name} wasn't entered. `}${[...new Set(out.map((o) => o.why))].join(' ')}` };
  const title = `${list(inNow.map((p) => firstName(p.name)))} ${inNow.length > 1 ? 'are' : 'is'} entered`;
  const rows = [
    ...inNow.map((p) => `<div><span class="v"><b>${esc(p.name)}</b><span class="q block">Entered in ${esc(list(picked(s, p).map((id) => classOf(s, id).name)))}</span></span></div>`),
    ...out.map((o) => `<div><span class="v"><b>${esc(o.p.name)}</b><span class="wizerr block">Not entered. ${esc(o.why)}</span></span></div>`),
  ].join('');
  showDone('Entered', s.e.name, out.length ? `${title}, but not ${list(out.map((o) => firstName(o.p.name)))}` : title,
    `<div class="panel wizsum">${rows}</div><p class="text-muted">${esc([days(s.e.date, s.e.endDate), s.e.venue].filter(Boolean).join(' at '))}. Bibs and start times appear on the event page once the start list is out.</p>
    <div class="flex flex-wrap gap-2">${out.length ? `<button id="eAgain">Change ${esc(list(out.map((o) => firstName(o.p.name))))}'s entry</button>` : ''}<a class="btn on" href="${home(slug)}">Back to the event</a></div>`, home(slug));
  if (!out.length) { st = null; done = slug; return; }
  // The ones left: their classes again, with their answers and how full each class is now.
  s.who = new Set(out.map((o) => o.p.id));
  s.reached = 2;
  $('eAgain').onclick = async () => {
    try { s.e = await shell.api().publicEvent(slug); } catch { /* as it was */ }
    for (const p of chosen(s)) s.cls.set(p.id, new Set(picked(s, p).filter((id) => !full(s, id))));
    s.trail.go(3, 2);
  };
}
