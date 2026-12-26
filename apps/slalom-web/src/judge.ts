/**
 * A judge's phone. `#/judge/<code>` (the race's QR code) gives this phone a pass; `#/judge-race/<id>`
 * is judging: choose a section, or your gates, then 0, 2 or 50 beside each gate for each boat.
 * Nothing here leads to the run sheet, and the pass only works for penalties.
 *
 * Every tap is kept on the phone until the app has it, so a patch with no signal loses nothing.
 */
import { type JudgeBoat, type JudgeRace, SlalomClient, SlalomError } from '@apturo-timing/slalom-client';
import { signInHere } from './place.js';
import { LOCK } from './locks.js';
import { $, app, esc, shell } from './shell.js';

type Value = 0 | 2 | 50;
interface Pass { pass: string; name: string; eventName: string }
/** The gates chosen, for a course laid out like `course`: another layout means choosing again. */
interface Choice { course: string; gates: number[]; section: number | null }
interface Tap { runId: string; gate: number; value: Value | null; at: number }

const POLL_MS = 2500, HIDDEN_MS = 15_000;
const read = <T>(k: string): T | null => { try { return JSON.parse(localStorage.getItem(k) ?? 'null') as T | null; } catch { return null; } };
const write = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* full or blocked: this page still has it */ } };
const key = (id: string, what: string) => `slalom.judge.${what}.${id}`;
/** A phone keeps its own time; the answer to a slow request mustn't hang the queue. */
const quick = (init?: RequestInit): RequestInit => ({ ...init, signal: AbortSignal.timeout(12_000) });

let stop: (() => void) | null = null;
export function leaveJudge(): void { stop?.(); stop = null; }

const bare = (body: string) => `<main class="jd"><div class="jdwrap">${body}</div></main>`;
const problem = (title: string, text: string) => bare(`<h1 class="jdh">${esc(title)}</h1><p class="text-muted">${esc(text)}</p>`);

export async function judgePage(token: string | null, id: string | null): Promise<void> {
  leaveJudge();
  document.title = 'Judging · Apturo Slalom';
  if (id) { judging(id); return; }
  await joining(token!);
}

async function joining(token: string): Promise<void> {
  const here = location.hash;
  app().innerHTML = bare('<p class="text-muted">Opening…</p>');
  let l;
  try { l = await shell.api().judgingLink(token); } catch (e) {
    if (location.hash === here) app().innerHTML = problem('Can\'t open judging', shell.errText(e));
    return;
  }
  if (location.hash !== here) return;
  const go = () => location.replace(`#/judge-race/${l.eventId}`);
  // Scanned it before, and that pass still works: straight back in.
  const had = read<Pass>(key(l.eventId, 'pass'));
  if (had) {
    try { await new SlalomClient({ baseUrl: '', judgePass: had.pass }).judgeRace(); go(); return; } catch { /* join again */ }
    if (location.hash !== here) return;
  }
  const join = async (name?: string) => {
    const j = await shell.api().joinJudging(token, name);
    write(key(j.eventId, 'pass'), { pass: j.pass, name: j.name, eventName: j.eventName } satisfies Pass);
    go();
  };
  const head = `<div><p class="text-muted">${esc(l.eventName)}</p><h1 class="jdh">Judge the gates</h1></div>`;
  if (l.signIn) {
    app().innerHTML = bare(`${head}<p>Sign in with your Apturo account to judge this race. You come straight back here.</p><button id="jdSign" class="on jdbig">Sign in with Apturo</button>`);
    $('jdSign').onclick = () => signInHere();
    return;
  }
  if (l.you) {
    try { await join(); } catch (e) { app().innerHTML = problem('Can\'t open judging', shell.errText(e)); }
    return;
  }
  app().innerHTML = bare(`${head}<form id="jdJoin" class="flex flex-col gap-4"><p>Watch your gates and enter each boat's penalties.</p>
    <label class="f">Your name<input id="jdName" autocomplete="name" maxlength="60" required value="${esc(had?.name ?? shell.me())}"></label>
    <button class="on jdbig">Start judging</button></form>`);
  $('jdJoin').onsubmit = (e) => {
    e.preventDefault();
    const name = $<HTMLInputElement>('jdName').value.trim();
    if (name) void join(name).catch((x: unknown) => shell.note(shell.errText(x), true));
  };
}

const courseOf = (r: JudgeRace) => JSON.stringify([r.gates, r.sections.map((s) => [s.first, s.last])]);
/** "5 to 8", or "5, 6 and 9". */
function gatesText(g: readonly number[]): string {
  if (g.length === 1) return `Gate ${g[0]}`;
  const run = g.every((x, i) => i === 0 || x === g[i - 1]! + 1);
  return `Gates ${run && g.length > 2 ? `${g[0]} to ${g.at(-1)}` : `${g.slice(0, -1).join(', ')} and ${g.at(-1)}`}`;
}
const stateText = (b: JudgeBoat) => ({ wait: b.sched ? `Starts at ${b.sched.slice(0, 5)}` : 'Not started yet', course: 'On the course', done: 'Finished', out: 'Not starting' })[b.state];
const chip = (v: Value | undefined) => (v === undefined ? '<span class="g"></span>' : v === 0 ? '<span class="g z" aria-label="0"></span>' : `<span class="g ${v === 2 ? 't' : 'm'}">${v}</span>`);

function judging(id: string): void {
  const pass = read<Pass>(key(id, 'pass'));
  if (!pass) { app().innerHTML = problem('Scan the judging code', 'This phone hasn\'t joined this race. Scan the race\'s judging code to start.'); return; }
  /** Its marks count as someone at work (the app stays awake); its refreshes don't. A sleeping or unreachable app never covers the page. */
  const marksApi = new SlalomClient({ baseUrl: '', judgePass: pass.pass, fetch: (u, i) => fetch(u, quick(i)) });
  const pollApi = new SlalomClient({ baseUrl: '', judgePass: pass.pass, fetch: (u, i) => { const h = new Headers(i?.headers); h.set('x-apturo-background', '1'); return fetch(u, { ...quick(i), headers: h }); } });

  let race = read<JudgeRace>(key(id, 'race'));
  let choice = read<Choice>(key(id, 'gates'));
  let picking: Set<number> | null = null, list = false, boatId: string | null = null, runId: string | null = race?.run?.id ?? null;
  let online = true, ended = '', gone = false;
  const cell = (r: string, g: number) => `${r}|${g}`;
  /** Tapped and not sent yet (kept on the phone), and sent but not in the race we last fetched. */
  const queue = new Map((read<Tap[]>(key(id, 'queue')) ?? []).map((t) => [cell(t.runId, t.gate), t]));
  const sent = new Map<string, Tap & { ack: number }>();
  const keep = () => write(key(id, 'queue'), [...queue.values()]);
  /** Penalties that reached the app after the run was locked: the judge has to tell someone. */
  let late = read<string[]>(key(id, 'late')) ?? [];
  const setLate = (l: string[]) => { late = l; write(key(id, 'late'), l); };

  const valueAt = (r: string, g: number): Value | undefined => {
    const t = queue.get(cell(r, g)) ?? sent.get(cell(r, g));
    if (t) return t.value ?? undefined;
    return race?.marks.find((m) => m.runId === r && m.gate === g)?.value;
  };
  const mineAt = (r: string, g: number): boolean => {
    const t = queue.get(cell(r, g)) ?? sent.get(cell(r, g));
    return t ? t.value !== null : !!race?.marks.find((m) => m.runId === r && m.gate === g)?.mine;
  };
  const boats = () => race?.boats ?? [];
  /** The boat to judge now: the first one on the course; else the next to start; else the last. */
  const now = () => boats().find((b) => b.state === 'course') ?? boats().find((b) => b.state === 'wait') ?? boats().at(-1);

  // ---------- sending and fetching ----------

  let sending = false, sendTimer: ReturnType<typeof setTimeout> | undefined, pollTimer: ReturnType<typeof setTimeout> | undefined;
  const failedWith = (e: unknown) => {
    if (e instanceof SlalomError && e.status === 401) { ended = shell.errText(e); return; }
    online = false;
    // Apturo's hosted app may have gone to sleep: ask it to start, and carry on meanwhile.
    if (e instanceof SlalomError && e.status >= 502) void fetch('/v1/wake', { method: 'POST' }).catch(() => undefined);
  };
  const flush = async () => {
    clearTimeout(sendTimer);
    if (sending || gone || ended || !queue.size) return;
    sending = true;
    const batch = [...queue.values()].sort((a, b) => a.at - b.at).slice(0, 50);
    try {
      const t = Date.now();
      const r = await marksApi.judgeMarks({ marks: batch.map((x) => ({ runId: x.runId, gate: x.gate, value: x.value, agoMs: Math.min(6 * 86_400_000, Math.max(0, t - x.at)) })) });
      online = true;
      const no = new Set(r.refused.map((x) => cell(x.runId, x.gate)));
      for (const x of batch) {
        const k = cell(x.runId, x.gate);
        if (!no.has(k)) sent.set(k, { ...x, ack: Date.now() });
        // Tapped again while this was going: that one still has to go.
        if (queue.get(k) === x) queue.delete(k);
      }
      keep();
      const shut = r.refused.filter((x) => x.locked);
      const missed = shut.flatMap((x) => { const t = batch.find((y) => y.runId === x.runId && y.gate === x.gate); return t && t.value !== null ? [`${t.value} for bib ${boats().find((b) => b.runId === x.runId)?.bib ?? '?'} at gate ${x.gate}`] : []; });
      if (missed.length) setLate([...late, ...missed]);
      const other = r.refused.find((x) => !x.locked);
      if (other && !gone) shell.note(`${other.message}.`, true);
    } catch (e) { failedWith(e); }
    sending = false;
    if (gone) return;
    draw();
    if (queue.size && !ended) sendTimer = setTimeout(() => void flush(), online ? 50 : 3000);
  };
  const poll = async () => {
    clearTimeout(pollTimer);
    const began = Date.now();
    try {
      const r = await pollApi.judgeRace(race?.rev, race && choice?.course === courseOf(race) ? choice.gates : []);
      if (gone) return;
      const was = online;
      online = true;
      ended = '';
      let changed = !was;
      if (r) { race = r; write(key(id, 'race'), r); changed = true; }
      for (const [k, x] of sent) if (x.ack < began) sent.delete(k);
      if (changed) draw();
    } catch (e) { if (gone) return; failedWith(e); draw(); }
    pollTimer = setTimeout(() => void poll(), document.hidden ? HIDDEN_MS : POLL_MS);
    if (queue.size) void flush();
  };

  // ---------- the screens ----------

  const status = () => {
    const n = queue.size;
    if (ended) return '<span class="jdst bad"><i></i>Stopped</span>';
    if (!online) return `<span class="jdst warn"><i></i>No signal${n ? `, ${n} waiting` : ''}</span>`;
    return `<span class="jdst"><i></i>${n ? 'Sending' : 'Online'}</span>`;
  };
  const top = (title: string, right = '') => `<header class="jdtop"><div class="min-w-0"><p class="text-muted truncate text-sm">${esc(race?.eventName ?? pass.eventName)}${race?.run ? `, ${esc(race.run.name)}` : ''}</p><h1 class="jdh">${esc(title)}</h1></div><div class="flex shrink-0 flex-col items-end gap-1">${status()}${right}</div></header>`;
  const endedHtml = () => (ended ? `<p class="jdmsg" role="alert">${esc(ended)}${queue.size ? ` ${queue.size} ${queue.size === 1 ? 'penalty is' : 'penalties are'} waiting on this phone and will be sent once you're back in.` : ''}</p>` : '');

  const lateHtml = () => (late.length ? `<div class="jdmsg" role="alert"><p><b>Not counted, because the run was locked:</b> ${late.map(esc).join(', ')}. Tell the race's officials.</p><button type="button" class="mt-2" data-jd="told">I've told them</button></div>` : '');
  const chooseHtml = (r: JudgeRace) => {
    if (!r.gates) return `${top('Judge the gates')}<p>The course isn't set yet. Your gates show here as soon as the organiser has said how many there are.</p>`;
    if (r.sections.length) {
      return `${top('Choose your section')}<div class="flex flex-col gap-3">${r.sections.map((s) => `<button type="button" class="jdsec" data-jd-sec="${s.number}"${choice?.section === s.number && choice.course === courseOf(r) ? ' aria-current="true"' : ''}><b>Section ${s.number}</b><span>${gatesText(Array.from({ length: s.last - s.first + 1 }, (_, i) => s.first + i))}</span></button>`).join('')}</div>`;
    }
    const p = picking ??= new Set(choice?.course === courseOf(r) ? choice.gates : []);
    return `${top('Choose your gates')}<p class="text-muted">Tap the gates you can see well. Three or four is plenty.</p>
      <div class="jdpick">${Array.from({ length: r.gates }, (_, i) => i + 1).map((g) => `<button type="button" data-jd-pick="${g}" aria-pressed="${p.has(g)}">${g}</button>`).join('')}</div>
      <div class="jdfoot"><button type="button" class="on jdbig" id="jdPicked"${p.size ? '' : ' disabled'}>${p.size ? `Judge ${gatesText([...p].sort((a, b) => a - b)).toLowerCase()}` : 'Choose your gates'}</button></div>`;
  };

  const listHtml = (gates: number[]) => `${top('All boats', '<button type="button" class="jdlink" data-jd="back">Back</button>')}<ul class="jdlist">${boats().map((b) => `<li><button type="button" data-jd-boat="${b.runId}"${b.runId === boatId ? ' aria-current="true"' : ''}><b class="jdbib">${esc(b.bib)}</b><span class="min-w-0"><span class="block truncate">${esc(b.name ?? b.cls ?? '')}</span><small class="text-muted">${stateText(b)}</small></span><span class="jdchips">${b.state === 'out' ? '' : gates.map((g) => chip(valueAt(b.runId, g))).join('')}</span></button></li>`).join('')}</ul>`;

  const boatHtml = (r: JudgeRace, gates: number[]) => {
    const title = choice!.section ? `Section ${choice!.section}` : gatesText(gates);
    const head = top(title, '<button type="button" class="jdlink" data-jd="gates">Change gates</button>');
    const all = boats(), i = all.findIndex((b) => b.runId === boatId), b = all[i];
    if (!b) return `${head}<p>${r.run ? 'There are no boats in this run yet.' : 'Racing hasn\'t been set up yet.'} They show here as soon as there are.</p>`;
    const near = (d: 1 | -1) => { for (let k = i + d; all[k]; k += d) if (all[k]!.state !== 'out') return all[k]; return undefined; };
    const next = near(1), before = near(-1), left = gates.filter((g) => valueAt(b.runId, g) === undefined).length;
    const onCourse = all.filter((x) => x.state === 'course' && x.runId !== b.runId);
    const shut = !!r.run?.locked;
    return `${head}${endedHtml()}${lateHtml()}${shut ? `<p class="jdshut" role="status">${LOCK}<span><b>${esc(r.run!.name)} is locked.</b> Penalties are closed.</span></p>` : ''}
      <section class="jdboat ${b.state}" aria-label="Boat"><b class="jdbig-bib">${esc(b.bib)}</b><div class="min-w-0"><p class="truncate text-lg font-semibold">${esc(b.name ?? '')}</p><p class="text-muted">${b.cls ? `${esc(b.cls)}, ${stateText(b).toLowerCase()}` : stateText(b)}</p></div></section>
      ${onCourse.length ? `<div class="jdalso"><span class="text-muted">Also on the course</span>${onCourse.map((x) => `<button type="button" data-jd-boat="${x.runId}">${esc(x.bib)}</button>`).join('')}</div>` : ''}
      <div class="jdgates">${gates.map((g) => {
        const v = valueAt(b.runId, g), other = v !== undefined && !mineAt(b.runId, g);
        return `<div class="jdgate" role="group" aria-label="Gate ${g}"><b>${g}</b>${([0, 2, 50] as const).map((x) => `<button type="button" class="p${x}" data-jd-mark="${g}" data-v="${x}" aria-pressed="${v === x}"${shut ? ' disabled' : ''}>${x}</button>`).join('')}${other ? '<small>Entered by someone else</small>' : ''}</div>`;
      }).join('')}</div>
      <div class="flex min-h-6 items-center justify-between gap-3 text-sm"><span class="text-muted" role="status">${shut ? '' : left ? `${left} ${left === 1 ? 'gate' : 'gates'} to go for ${esc(b.bib)}` : `All done for ${esc(b.bib)}`}</span>${!shut && gates.some((g) => mineAt(b.runId, g)) ? '<button type="button" class="jdlink" data-jd="clear">Wrong boat? Clear these</button>' : ''}</div>
      <div class="jdfoot"><div class="jdnav"><button type="button" class="jdbig" data-jd-boat="${before?.runId ?? ''}"${before ? '' : ' disabled'} aria-label="${before ? `Back to ${esc(before.bib)}` : 'No boat before'}">‹ ${esc(before?.bib ?? '')}</button><button type="button" class="jdbig${left ? '' : ' on'}" data-jd-boat="${next?.runId ?? ''}"${next ? '' : ' disabled'}>${next ? `Next boat, ${esc(next.bib)}` : 'Last boat'}</button><button type="button" class="jdbig" data-jd="list">All</button></div></div>`;
  };

  const draw = () => {
    if (gone) return;
    if (!race) {
      app().innerHTML = bare(`${top('Judge the gates')}${ended ? endedHtml() : `<p class="text-muted">${online ? 'Opening…' : 'No signal. Trying again…'}</p>`}`);
      return;
    }
    // Another run: start from its first boats (and on another course, choose gates again).
    if (runId !== (race.run?.id ?? null)) { runId = race.run?.id ?? null; boatId = null; list = false; }
    if (!boatId || !boats().some((b) => b.runId === boatId)) boatId = now()?.runId ?? null;
    const chosen = choice && choice.course === courseOf(race) && !picking ? choice.gates : null;
    const focus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const back = focus && ['data-jd-mark', 'data-jd-pick', 'data-jd-boat', 'data-jd'].filter((a) => focus.hasAttribute(a)).map((a) => `[${a}="${focus.getAttribute(a)}"]`).join('') + (focus.dataset.v ? `[data-v="${focus.dataset.v}"]` : '');
    app().innerHTML = bare(!chosen ? chooseHtml(race) : list ? listHtml(chosen) : boatHtml(race, chosen));
    if (back) app().querySelector<HTMLElement>(back)?.focus({ preventScroll: true });
  };

  const choose = (gates: number[], section: number | null) => {
    choice = { course: courseOf(race!), gates, section };
    write(key(id, 'gates'), choice);
    void poll(); // So the officials see who's on these gates.
    picking = null;
    boatId = null;
    draw();
    window.scrollTo(0, 0);
  };
  const tap = (gate: number, value: Value | null) => {
    const t: Tap = { runId: boatId!, gate, value, at: Date.now() };
    queue.set(cell(t.runId, gate), t);
  };
  const click = (e: MouseEvent) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('button');
    if (!b || !race) return;
    const d = b.dataset;
    if (d.jd === 'told') { setLate([]); draw(); return; }
    if (d.jdMark) {
      const g = Number(d.jdMark), v = Number(d.v) as Value;
      // The one that's on already: nothing to change, so a double tap does no harm.
      if (valueAt(boatId!, g) === v && mineAt(boatId!, g)) return;
      tap(g, v);
    } else if (d.jd === 'clear') for (const g of choice!.gates) { if (mineAt(boatId!, g)) tap(g, null); }
    else if (d.jdSec) { const s = race.sections.find((x) => x.number === Number(d.jdSec))!; choose(Array.from({ length: s.last - s.first + 1 }, (_, i) => s.first + i), s.number); return; }
    else if (d.jdPick) { const g = Number(d.jdPick); if (!picking!.delete(g)) picking!.add(g); draw(); return; }
    else if (b.id === 'jdPicked') { choose([...picking!].sort((x, y) => x - y), null); return; }
    else if (d.jdBoat) { boatId = d.jdBoat; list = false; draw(); window.scrollTo(0, 0); return; }
    else if (d.jd === 'gates') { picking = new Set(choice?.gates); draw(); window.scrollTo(0, 0); return; }
    else if (d.jd === 'list') { list = true; draw(); app().querySelector('[aria-current]')?.scrollIntoView({ block: 'center' }); return; }
    else if (d.jd === 'back') { list = false; draw(); return; }
    else return;
    keep();
    draw();
    void flush();
  };

  // Keep the screen on while judging, where the phone allows it.
  let awake: WakeLockSentinel | null = null;
  const lock = async () => { try { if (!document.hidden && !gone) awake = await navigator.wakeLock?.request('screen') ?? null; } catch { /* not allowed */ } };
  const back = () => { if (!document.hidden) { void lock(); void poll(); } };
  document.addEventListener('click', click);
  document.addEventListener('visibilitychange', back);
  window.addEventListener('online', back);
  stop = () => {
    gone = true;
    clearTimeout(sendTimer); clearTimeout(pollTimer);
    document.removeEventListener('click', click);
    document.removeEventListener('visibilitychange', back);
    window.removeEventListener('online', back);
    void awake?.release().catch(() => undefined);
  };
  void lock();
  draw();
  void poll();
}
