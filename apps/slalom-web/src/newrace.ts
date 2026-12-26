/**
 * New race (`#/new-race`): the race, its timing, what kind of race it is, its classes, how paddlers
 * enter, then check and create. The kind of race makes its runs (Heats, Final…), and it has no gates: the course is set on the day, often
 * by someone else, so Setup › Course takes the gates then. The answers are saved at each step for whoever is making it, and nobody else,
 * so it can be finished later; the race itself is made in one go at the end, unpublished.
 */
import type { ReadableSite } from '@apturo-timing/ledger-client';
import { type EventDetail, type RaceAnswers, type RaceListItem, SlalomError } from '@apturo-timing/slalom-client';
import { CLASS_LIST, RACE_TYPES, raceType, templateFor } from '@apturo-timing/slalom-rules';
import { $, dateIn, day, esc, shell } from './shell.js';
import { option, type Problem, review, showDone, showWizard, Trail, wireReview, type WizardStep } from './wizard.js';

const USUAL = ['K1W', 'K1M', 'C1W', 'C1M'];
const USUAL_TYPE = 'best', CLOSE_DAYS_BEFORE = 14;
const EMPTY: RaceAnswers = { name: '', date: '', venue: '', timing: null, raceType: null, classes: null, entries: 'online', closeDay: null, hideNames: false };

interface State { id: string | null; a: RaceAnswers; reached: number; trail: Trail; races: RaceListItem[]; sites: ReadableSite[]; copied: EventDetail | null }
let st: State | null = null;

/** The steps' names: a laptop's races take no entries online, so it has no Entries step. */
export const newRaceSteps = (): string[] => ['Race', 'Timing', 'Race type', 'Classes', ...(shell.mode() === 'network' ? ['Entries'] : []), 'Check and create'];

const zoneHere = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return undefined; } };
const list = (l: string[]) => (l.length > 1 ? `${l.slice(0, -1).join(', ')} and ${l.at(-1)}` : l[0] ?? '');
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const plus = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const siteOf = (s: State) => {
  const t = s.a.timing;
  if (t?.kind !== 'site') return null;
  const site = s.sites.find((x) => x.id === t.siteId), config = site?.configs.find((c) => c.id === t.configId);
  return site && config ? { site, config } : null;
};
const today = () => dateIn(new Date().toISOString(), zoneHere() ?? null);
/** Two weeks before, or for a race sooner than that the day before it. */
function suggestClose(date: string): { day: string; why: string } {
  if (!date) return { day: '', why: '' };
  const two = plus(date, -CLOSE_DAYS_BEFORE);
  if (two >= today()) return { day: two, why: 'Two weeks before the race' };
  const eve = plus(date, -1);
  return eve >= today() ? { day: eve, why: 'The day before the race' } : { day: date, why: 'The day of the race' };
}

/** The answers with what's suggested where nothing was chosen: the copied race's, or the usual. */
function filled(s: State) {
  const c = s.a.timing?.kind === 'copy' ? s.copied : null;
  const own = !!c?.sets.length;
  return {
    // A race copied from has its own runs to offer; one with none doesn't.
    type: s.a.raceType === 'copied' && !own ? USUAL_TYPE : s.a.raceType ?? (own ? 'copied' as const : USUAL_TYPE),
    classes: s.a.classes ?? (c ? c.classes.map((x) => x.name) : USUAL),
    closeDay: s.a.closeDay ?? suggestClose(s.a.date).day,
    copied: c,
  };
}

// ---------- the steps ----------

const field = (id: string, label: string, input: string, hint = '') => `<label class="wizf" for="${id}"><span>${label}</span>${input}${hint ? `<span class="q" id="${id}Q">${esc(hint)}</span>` : ''}</label>`;
/** Cards, the first few and the one chosen, with a button for the rest. */
function few(cards: ((hidden: boolean) => string)[], chosen: number, most = 5): string {
  return cards.map((c, i) => c(i >= most && i !== chosen)).join('') + (cards.length > most ? `<button type="button" class="quiet self-start" data-all>Show all ${cards.length}</button>` : '');
}
const wireAll = (root: HTMLElement) => { for (const b of root.querySelectorAll<HTMLButtonElement>('[data-all]')) b.onclick = () => { for (const o of b.parentElement!.querySelectorAll<HTMLElement>('.opt[hidden]')) o.hidden = false; b.remove(); }; };

function raceStep(s: State): WizardStep {
  return {
    label: 'Race', title: 'What\'s the race?', hint: () => 'You can change any of this later.',
    body: () => field('rName', 'Name', `<input id="rName" maxlength="80" autocomplete="off" placeholder="Mangahao Club Race" value="${esc(s.a.name)}">`)
      + `<div class="max-w-[280px]">${field('rDate', 'Date', `<input id="rDate" type="date" value="${esc(s.a.date)}">`)}</div>`
      + field('rVenue', 'Venue', `<input id="rVenue" maxlength="120" autocomplete="off" placeholder="Mangahao" value="${esc(s.a.venue)}">`),
    wire: () => {
      $<HTMLInputElement>('rName').oninput = (e) => { s.a.name = (e.target as HTMLInputElement).value; };
      $<HTMLInputElement>('rDate').oninput = (e) => { s.a.date = (e.target as HTMLInputElement).value; };
      $<HTMLInputElement>('rVenue').oninput = (e) => { s.a.venue = (e.target as HTMLInputElement).value; };
    },
    check: () => (!s.a.name.trim() ? { text: 'Give the race a name to continue.', at: '#rName' } : !s.a.date ? { text: 'Choose the race date to continue.', at: '#rDate' } : null),
    sum: () => day(s.a.date),
  };
}

function timingWords(s: State): { a: string; b: string } {
  const t = s.a.timing, here = siteOf(s);
  if (t?.kind === 'site') return here ? { a: `${here.site.name} · ${here.config.name}`, b: points(here.config) } : { a: 'A site\'s setup', b: '' };
  if (t?.kind === 'copy') return { a: `Copied from ${s.copied?.event.name ?? s.races.find((r) => r.id === t.eventId)?.name ?? 'an earlier race'}`, b: 'Timing points, classes and runs' };
  return t ? { a: 'Set up timing later', b: 'Do this in Setup before race day' } : { a: '', b: '' };
}
const points = (c: ReadableSite['configs'][number]) => list(c.columns.filter((x) => x.role !== 'ignored').map((x) => x.name));

function timingStep(s: State): WizardStep {
  const setups = s.sites.flatMap((site) => site.configs.map((config) => ({ site, config })));
  const key = () => { const t = s.a.timing; return !t ? '' : t.kind === 'site' ? `site|${t.siteId}|${t.configId}` : t.kind; };
  return {
    label: 'Timing', title: 'How will you time it?', hint: () => 'This sets up the start, splits and finish for you.',
    body: () => {
      const cur = key(), at = setups.findIndex((x) => `site|${x.site.id}|${x.config.id}` === cur);
      const old = s.a.timing?.kind === 'copy' ? s.a.timing.eventId : null;
      return `<div role="radiogroup" aria-label="Timing" class="opts" id="rTiming">
        ${few(setups.map((x) => (hidden: boolean) => option({ type: 'radio', name: 'timing', value: `site|${x.site.id}|${x.config.id}`, label: `${x.site.name} · ${x.config.name}`, sub: points(x.config), on: cur === `site|${x.site.id}|${x.config.id}`, hidden })), at)}
        ${s.races.length ? option({ type: 'radio', name: 'timing', value: 'copy', label: 'Copy an earlier race', sub: 'Same timing points, classes and runs', on: cur === 'copy' }) : ''}
        ${option({ type: 'radio', name: 'timing', value: 'later', label: 'Set up timing later', sub: 'Do this in Setup before race day', on: cur === 'later' })}</div>
      ${setups.length ? '' : '<p class="q">Sites with a saved setup appear here too. Make them under Sites, or save one from a race\'s Setup.</p>'}
      <div id="rCopy"${cur === 'copy' ? '' : ' hidden'}><div role="radiogroup" aria-label="Which race?" class="opts" id="rOld"><span class="lab2">Which race?</span>
        ${few(s.races.map((r) => (hidden: boolean) => option({ type: 'radio', name: 'old', value: r.id, label: r.name, sub: [day(r.date), r.venue || r.siteName].filter(Boolean).join(' · '), on: r.id === old, hidden })), s.races.findIndex((r) => r.id === old))}</div>
        <p class="q mt-3">Copies its timing points, classes and runs. Start lists, times and gates aren't copied.</p></div>`;
    },
    wire: (root) => {
      wireAll(root);
      // Another race copied, or none: its runs and classes are filled in again.
      const set = (t: RaceAnswers['timing']) => {
        if (s.a.timing?.kind === 'copy' || t?.kind === 'copy') { s.a.raceType = null; s.a.classes = null; }
        s.a.timing = t;
      };
      root.addEventListener('change', (e) => {
        const i = e.target as HTMLInputElement;
        if (i.name === 'timing') {
          const [kind, siteId, configId] = i.value.split('|');
          const picked = root.querySelector<HTMLInputElement>('input[name=old]:checked')?.value ?? null;
          set(kind === 'site' ? { kind, siteId: siteId!, configId: configId! } : kind === 'copy' ? { kind, eventId: picked } : { kind: 'later' });
          $('rCopy').hidden = kind !== 'copy';
        } else if (i.name === 'old') set({ kind: 'copy', eventId: i.value });
      });
    },
    check: () => {
      const t = s.a.timing;
      if (!t) return { text: 'Choose how you\'ll time it to continue.', at: '#rTiming' };
      if (t.kind === 'copy' && !s.races.some((r) => r.id === t.eventId)) return { text: 'Choose the race to copy.', at: '#rOld' };
      if (t.kind === 'site' && !siteOf(s)) return { text: 'That setup isn\'t on the ledger any more. Choose another way to time it.', at: '#rTiming' };
      return null;
    },
    sum: () => timingWords(s).a,
  };
}

const typeRuns = (s: State, type: string): string[] => (type === 'copied' ? s.copied!.sets.map((x) => x.name) : raceType(type)!.runs.map((r) => r.name));
const typeName = (s: State, type: string): string => (type === 'copied' ? raceType(s.copied!.event.raceType)?.name ?? `As ${s.copied!.event.name}` : raceType(type)!.name);

function typeStep(s: State): WizardStep {
  return {
    label: 'Race type', title: 'What kind of race?', hint: () => 'This makes the runs, as tabs on the run sheet. You can add, rename or delete runs later in Setup and on the run sheet.',
    body: () => {
      const on = filled(s).type, c = filled(s).copied;
      const card = (id: string, label: string, about: string) => option({ type: 'radio', name: 'rtype', value: id, label, sub: `${about}.\n${typeRuns(s, id).length > 1 ? 'Runs' : 'Run'}: ${typeRuns(s, id).join(', ')}`, on: on === id });
      const group = (g: string, cards: string) => `<div class="flex flex-col gap-2.5"><span class="lab2">${g}</span>${cards}</div>`;
      return `<div role="radiogroup" aria-label="Race type" class="flex flex-col gap-7" id="rType">
        ${c?.sets.length ? group('The race you copied', card('copied', `Same as ${c.event.name}`, raceType(c.event.raceType)?.about ?? 'The same runs')) : ''}
        ${(['Club race', 'Heats and finals'] as const).map((g) => group(g, RACE_TYPES.filter((t) => t.group === g).map((t) => card(t.id, t.name, `${t.about}${t.like ? `, as at ${t.like}` : ''}`)).join(''))).join('')}</div>`;
    },
    wire: (root) => root.addEventListener('change', (e) => { const i = e.target as HTMLInputElement; if (i.name === 'rtype') s.a.raceType = i.value as RaceAnswers['raceType']; }),
    sum: () => typeName(s, filled(s).type),
  };
}

function classStep(s: State): WizardStep {
  return {
    label: 'Classes', title: 'Which classes?',
    hint: () => { const c = filled(s).copied; return c ? `Filled in from ${c.event.name}. Change what's different.` : 'We\'ve picked the usual ones for a club race. Change what\'s different.'; },
    body: () => {
      const f = filled(s), on = new Set(f.classes.map((c) => c.toLowerCase()));
      // A copied race's own classes are offered with the ready-made ones.
      const own = [...new Set([...(f.copied?.classes.map((c) => c.name) ?? []), ...f.classes])].filter((n) => !templateFor(n));
      const card = (name: string, sub: string) => option({ type: 'checkbox', name: 'cls', value: name, label: name, sub, on: on.has(name.toLowerCase()) });
      const main = CLASS_LIST.filter((t) => t.minAge === null && t.maxAge === null), aged = CLASS_LIST.filter((t) => !main.includes(t));
      return `<div role="group" aria-label="Classes" class="flex flex-col gap-3" id="rCls"><span class="lab2">Classes</span>
          <div class="optgrid">${own.map((n) => card(n, 'From the race you copied')).join('')}${main.map((t) => card(t.name, t.title)).join('')}</div>
          <details${aged.some((t) => on.has(t.name.toLowerCase())) ? ' open' : ''}><summary>Age groups and masters</summary><div class="optgrid mt-3">${aged.map((t) => card(t.name, t.title)).join('')}</div></details></div>`;
    },
    wire: (root) => {
      root.addEventListener('change', (e) => {
        if ((e.target as HTMLInputElement).name === 'cls') s.a.classes = [...root.querySelectorAll<HTMLInputElement>('input[name=cls]:checked')].map((i) => i.value);
      });
    },
    sum: () => count(filled(s).classes.length, 'class', 'classes'),
  };
}

function entriesStep(s: State): WizardStep {
  return {
    label: 'Entries', title: 'How will paddlers enter?', hint: () => 'Nothing is public until you publish its public page.',
    body: () => {
      const f = filled(s), sug = suggestClose(s.a.date);
      return `<div role="radiogroup" aria-label="Entries" class="opts">
          ${option({ type: 'radio', name: 'ent', value: 'online', label: 'Paddlers enter online', sub: 'From the public page', on: s.a.entries === 'online' })}
          ${option({ type: 'radio', name: 'ent', value: 'lead', label: 'I\'ll add the entries', sub: 'Type them in or paste a list', on: s.a.entries === 'lead' })}</div>
        <div id="rOnline" class="flex flex-col gap-7"${s.a.entries === 'online' ? '' : ' hidden'}><div class="max-w-[280px]">${field('rClose', 'Entries close at the end of', `<input id="rClose" type="date" value="${esc(f.closeDay)}">`, f.closeDay === sug.day ? sug.why : day(f.closeDay))}</div>
        ${option({ type: 'checkbox', name: 'hide', value: '1', label: 'Hide paddlers\' names', sub: 'For junior races. The public page shows bibs, clubs and classes only.', on: s.a.hideNames })}</div>`;
    },
    wire: (root) => {
      root.addEventListener('change', (e) => {
        const i = e.target as HTMLInputElement;
        if (i.name === 'ent') { s.a.entries = i.value as RaceAnswers['entries']; $('rOnline').hidden = i.value !== 'online'; }
        if (i.name === 'hide') s.a.hideNames = i.checked;
      });
      $<HTMLInputElement>('rClose').oninput = (e) => {
        const sug = suggestClose(s.a.date), v = (e.target as HTMLInputElement).value;
        s.a.closeDay = v === sug.day ? null : v;
        $('rCloseQ').textContent = v === sug.day ? sug.why : day(v);
      };
    },
    check: () => {
      if (s.a.entries !== 'online') return null;
      const c = filled(s).closeDay;
      return !c ? { text: 'Choose the day entries close.', at: '#rClose' } : c < today() && s.a.date >= today() ? { text: 'That day has gone, so nobody could enter. Choose a later one.', at: '#rClose' } : null;
    },
    sum: () => entryWords(s).a,
  };
}
const entryWords = (s: State) => (s.a.entries === 'online'
  ? { a: 'Paddlers enter online', b: `Close ${day(filled(s).closeDay)}${s.a.hideNames ? ', names hidden' : ''}` }
  : { a: 'I\'ll add the entries', b: 'Type them in or paste a list' });

function checkStep(s: State, go: (n: number) => void): WizardStep {
  return {
    label: 'Check and create', title: 'Check and create', hint: () => 'Everything here can be changed after you create the race.',
    body: () => {
      const f = filled(s), t = timingWords(s);
      return review([
        { step: 1, what: 'Race', a: s.a.name.trim(), b: [day(s.a.date), s.a.venue.trim()].filter(Boolean).join(', ') },
        { step: 2, what: 'Timing', a: t.a, b: t.b },
        { step: 3, what: 'Race type', a: typeName(s, f.type), b: typeRuns(s, f.type).join(', ') },
        { step: 4, what: 'Classes', a: f.classes.join(', ') || 'No classes yet' },
        ...(shell.mode() === 'network' ? [{ step: 5, what: 'Entries', ...entryWords(s) }] : []),
      ]);
    },
    wire: (root) => wireReview(root, go),
  };
}

// ---------- opening, saving and creating ----------

const sorry = (e: unknown, what: string): Problem | void => (shell.signedOut(e) ? undefined : { text: `${what} ${shell.errText(e)}` });
const href = (id: string | null, step: number) => `#/new-race/${id}/${step}`;

/** Keep the answers. The first time, this page's address becomes the unfinished race's. */
async function save(s: State, step: number): Promise<void> {
  const body = { step, answers: s.a };
  if (s.id) { await shell.api().saveRaceDraft(s.id, body); return; }
  s.id = (await shell.api().addRaceDraft(body)).id;
  history.replaceState(null, '', href(s.id, 1));
}

/** Get what the copied race has, so its classes can be filled in. */
async function loadCopied(s: State): Promise<void> {
  const id = s.a.timing?.kind === 'copy' ? s.a.timing.eventId : null;
  if (!id) s.copied = null;
  else if (s.copied?.event.id !== id) s.copied = await shell.api().event(id);
}

/** The setup of the last race, or the only one there is. Nothing to go on: left for them to choose. */
function usualTiming(races: RaceListItem[], sites: ReadableSite[]): RaceAnswers['timing'] {
  const all = sites.flatMap((s) => s.configs.map((c) => ({ kind: 'site' as const, siteId: s.id, configId: c.id })));
  for (const r of races) { const x = all.find((c) => c.siteId === r.siteId && c.configId === r.configId); if (x) return x; }
  return all.length === 1 ? all[0]! : null;
}

export async function newRacePage(id: string | null, step: number): Promise<void> {
  const at = location.hash;
  if (!st || !id || st.id !== id) {
    try {
      const [races, sites, drafts] = await Promise.all([shell.api().events(), shell.sites(), id ? shell.api().raceDrafts() : []]);
      if (location.hash !== at) return;
      const d = drafts.find((x) => x.id === id);
      // Already made or discarded (Back after creating it, say).
      if (id && !d) { location.replace('#/'); return; }
      races.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
      const s: State = {
        id, a: d?.answers ?? { ...EMPTY, timing: usualTiming(races, sites) }, reached: d?.step ?? 1, races, sites, copied: null,
        trail: new Trail((n) => href(s.id, n)),
      };
      st = s;
      await loadCopied(s).catch(() => { if (s.a.timing?.kind === 'copy') s.a.timing.eventId = null; });
      if (location.hash !== at) return;
    } catch (e) { if (!shell.signedOut(e)) { shell.note(shell.errText(e), true); location.replace('#/'); } return; }
  }
  const s = st, last = newRaceSteps().length;
  s.reached = Math.min(s.reached, last);
  if (step > s.reached) { location.replace(href(s.id, s.reached)); return; }
  s.trail.shown(step);
  const go = async (n: number): Promise<Problem | void> => {
    try {
      await loadCopied(s);
      s.reached = Math.max(s.reached, n);
      await save(s, s.reached);
    } catch (e) { return sorry(e, 'That wasn\'t saved, so you\'re still on this step.'); }
    s.trail.go(step, n);
  };
  const jump = (n: number) => void go(n).then((p) => { if (p) shell.note(p.text, true); });
  showWizard({
    name: 'New race', at: step, reached: s.reached, go,
    steps: [raceStep(s), timingStep(s), typeStep(s), classStep(s), ...(shell.mode() === 'network' ? [entriesStep(s)] : []), checkStep(s, jump)],
    leave: { label: 'Save and close', run: async () => {
      if (s.id || s.a.name.trim() || s.a.date || s.a.venue.trim()) {
        try { await save(s, Math.max(s.reached, step)); } catch (e) { return sorry(e, 'That wasn\'t saved.'); }
        shell.note('Kept under Your races, where only you see it until it\'s created.');
      }
      st = null;
      location.hash = '#/';
    } },
    finish: { label: () => 'Create race', run: () => create(s) },
  });
}

async function create(s: State): Promise<Problem | void> {
  const f = filled(s), t = s.a.timing, online = shell.mode() === 'network' && s.a.entries === 'online';
  let d: EventDetail;
  try {
    d = await shell.api().createEvent({
      name: s.a.name.trim(), date: s.a.date, venue: s.a.venue.trim(), classes: f.classes, gates: 0, ...(f.type === 'copied' ? {} : { raceType: f.type }),
      ...(t?.kind === 'site' ? { fromConfig: { siteId: t.siteId, configId: t.configId } } : { timeZone: zoneHere() }),
      ...(t?.kind === 'copy' ? { copyFrom: t.eventId! } : {}),
      ...(online ? { entriesCloseDay: f.closeDay, hideNames: s.a.hideNames } : {}),
      ...(s.id ? { draftId: s.id } : {}),
    });
  } catch (e) {
    if (e instanceof SlalomError && e.status === 409) { st = null; shell.note(shell.errText(e), true); location.hash = '#/'; return; }
    return sorry(e, 'The race wasn\'t created. Your answers are kept: try again.');
  }
  st = null;
  const id = d.event.id;
  const next = (title: string, sub: string, to: string, label: string, main = false) => `<div><span class="v"><b>${title}</b><span class="q block">${sub}</span></span><a class="btn${main ? ' on' : ''}" href="${to}">${label}</a></div>`;
  showDone('New race', '', `${d.event.name} is created`, `<p class="text-muted">It's in Your races, with ${d.sets.length > 1 ? 'runs' : 'one run'}: ${esc(list(d.sets.map((x) => x.name)))}. Here's what usually comes next.</p><div class="panel wizsum">
    ${shell.mode() === 'network' ? next('Public page', 'Add the programme and fees, then publish it', `#/events/${id}/page`, 'Open public page', true) : ''}
    ${next('Setup', d.points.length ? 'Check the timing channels, and add the gates once the course is set' : 'Add the timing points, and the gates once the course is set', `#/events/${id}/setup/points`, 'Open setup', shell.mode() !== 'network')}
    ${shell.mode() === 'network' && online ? '' : next('Start list', 'Type it in or paste it from Excel', `#/events/${id}/setup/start-list`, 'Add the start list')}</div>`, '#/');
}
