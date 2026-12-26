/**
 * Choose who goes through (`#/events/<id>/results/through/<run>`): fills an empty semi-final or
 * final from the round before. The rules are `promotion.ts` in slalom-rules, which the server
 * works out again before anything is saved.
 */
import type { EventDetail, SlalomClient } from '@apturo-timing/slalom-client';
import { goThrough, type PromotionChoice, promotionFrom, promotionList } from '@apturo-timing/slalom-rules';
import { $, app, esc, shell } from './shell.js';

const cap = (s: string) => s.slice(0, 1).toUpperCase() + s.slice(1);
let stream: EventSource | null = null;
export function leavePromote(): void { stream?.close(); stream = null; }

export async function promotePage(eventId: string, setId: string, background: () => SlalomClient): Promise<void> {
  leavePromote();
  const here = () => location.hash === `#/events/${eventId}/results/through/${setId}`;
  const back = `#/events/${eventId}/results`;
  /** How many from each class (blank until said), and who's been taken out. */
  const count = new Map<string | null, number>(), out = new Set<string>();
  const start = { first: '', every: '2', gap: '5', order: 'slowest' as PromotionChoice['order'] };
  let d: EventDetail, frame = '', made: { ids: string[]; first: string } | null = null;

  const choice = (): PromotionChoice => {
    const n = (s: string, least: number, most: number, or: number) => { const v = Number(s); return s.trim() && Number.isFinite(v) ? Math.min(most, Math.max(least, v)) : or; };
    return { classes: from().classes.map((c) => ({ classId: c.classId, count: count.get(c.classId) ?? 0, out: [...out].filter((id) => c.ranked.some((r) => r.runId === id)) })), first: start.first, every: n(start.every, 0.1, 60, 2), gap: n(start.gap, 0, 600, 5), order: start.order };
  };
  const from = () => promotionFrom(d, setId)!;
  /** "the final" for a run called Final; a name of their own stays as it is. */
  const name = () => { const n = d.sets.find((s) => s.id === setId)!.name; return /^(semi-?)?final$/i.test(n.trim()) ? `the ${n.trim().toLowerCase()}` : n; };
  const clsName = (id: string | null) => d.classes.find((c) => c.id === id)?.name ?? 'No class';
  const page = (body: string) => { app().innerHTML = shell.racePage(d, 'results', `<div class="flex flex-col gap-4"><div><a href="${back}" class="inline-flex min-h-[44px] items-center">Back to results</a><h2 class="part-title">Who goes through to ${esc(name())}</h2></div>${body}</div>`); };

  /** Everything that changes as you choose; the boxes themselves stay, so typing is never interrupted. */
  const update = () => {
    const p = from(), runs = new Map(d.runs.map((r) => [r.id, r])), list = promotionList(p.classes, choice());
    p.classes.forEach((c, i) => {
      const n = count.get(c.classId) ?? 0, thru = new Set(goThrough(c.ranked, n, out).map((r) => r.runId)), first = new Set(goThrough(c.ranked, n).map((r) => r.runId));
      const wait = [c.toCome ? `${c.toCome} ${c.toCome === 1 ? 'run' : 'runs'} still to finish` : '', c.unmarked ? `${c.unmarked} ${c.unmarked === 1 ? 'run' : 'runs'} missing a gate` : ''].filter(Boolean).join(' and ');
      const notes = [wait ? `${wait[0]!.toUpperCase()}${wait.slice(1)}, so places can still change.` : '', n && thru.size > n ? `Level on the last place, so ${thru.size} go through instead of ${n}.` : ''].filter(Boolean);
      let cut = false;
      $(`thN${i}`).innerHTML = notes.map((x) => `<p class="thnote">${esc(x)}</p>`).join('');
      $(`thR${i}`).innerHTML = c.ranked.map((r) => {
        const x = runs.get(r.runId)!, off = out.has(r.runId), go = thru.has(r.runId), line = !go && !off && !cut && thru.size > 0;
        cut ||= line;
        const tag = off ? 'Not racing' : go && !first.has(r.runId) ? 'Moved up' : '';
        return `<li class="${go ? '' : 'no'}${line ? ' cut' : ''}"><b class="mono">${r.rank}</b><span class="mono bib">${esc(x.bib)}</span><span class="min-w-0"><b>${esc(x.name)}</b>${x.club ? `<small>${esc(x.club)}</small>` : ''}${tag ? `<small class="text-violet">${tag}</small>` : ''}</span><span class="mono">${esc(r.result)}</span><span>${go || off ? `<button type="button" class="quiet" data-flip="${r.runId}" aria-label="${off ? 'Put back' : 'Take out'} ${esc(x.name)}">${off ? 'Put back' : 'Take out'}</button>` : ''}</span></li>`;
      }).join('') || '<li class="none">Nobody has a result yet.</li>';
    });
    $('thList').innerHTML = list.map((x) => { const r = runs.get(x.runId)!; return `<li><span class="mono">${x.sched ? esc(x.sched.endsWith(':00') ? x.sched.slice(0, 5) : x.sched) : '–'}</span><span class="mono text-muted">${esc(r.bib)}</span><span class="min-w-0">${esc(r.name)}</span><span class="text-muted">${esc(clsName(x.classId))}</span></li>`; }).join('');
    $('thNone').hidden = !!list.length;
    const go = $<HTMLButtonElement>('thGo');
    go.disabled = !list.length;
    go.textContent = list.length ? `Put ${list.length === 1 ? 'this paddler' : `these ${list.length}`} in ${name()}` : `Put them in ${name()}`;
    for (const b of app().querySelectorAll<HTMLButtonElement>('[data-flip]')) {
      b.onclick = () => {
        const id = b.dataset.flip!;
        if (!out.delete(id)) out.add(id);
        update();
        document.querySelector<HTMLElement>(`[data-flip="${id}"]`)?.focus({ preventScroll: true });
      };
    }
  };

  const draw = () => {
    if (!d.sets.some((s) => s.id === setId)) { location.replace(back); return; }
    const p = promotionFrom(d, setId), boats = d.runs.filter((r) => r.setId === setId);
    if (made && boats.length) {
      frame = '';
      page(`<div class="panel flex flex-col gap-3" role="status" style="border-color:var(--ap-success)"><div><b>${boats.length} ${boats.length === 1 ? 'paddler is' : 'paddlers are'} in ${esc(name())}.</b> <span class="text-muted">${made.first ? `First start ${esc(made.first.slice(0, 5))}. ` : ''}You can change bibs, times and the order on the run sheet and in Setup.</span></div>
        <div class="flex flex-wrap gap-2"><a class="btn on" href="#/events/${eventId}/sets/${setId}">Open the run sheet</a><button type="button" id="thUndo">Undo</button></div></div>`);
      $('thUndo').onclick = () => void undo();
      return;
    }
    if (!p) { page(`<p class="q">Who's in ${esc(name())} doesn't depend on another run. <a href="#/events/${eventId}/setup/start-list/sets/${setId}">Add its boats in Setup</a>.</p>`); return; }
    if (boats.length) { frame = ''; page(`<p class="q">${esc(cap(name()))} has ${boats.length} ${boats.length === 1 ? 'boat' : 'boats'} in it already. <a href="#/events/${eventId}/setup/start-list/sets/${setId}">Change its start list in Setup</a>.</p>`); return; }
    // Same classes as before: only the lists change, and the boxes keep what's typed.
    const next = JSON.stringify([d.event.version, d.event.liveSetId, name(), p.classes.map((c) => [c.classId, clsName(c.classId)])]);
    if (next !== frame) {
      frame = next;
      const box = (id: string, label: string, attrs: string) => `<label class="f">${label}<input id="${id}" ${attrs}></label>`;
      page(`<p class="text-muted" style="max-width:62ch">Set how many go through in each class. Take out anyone who isn't racing and the next paddler moves up.</p>
        <div class="thru"><div class="flex min-w-0 flex-col gap-4">${p.classes.map((c, i) => `<section class="panel thcard"><div class="flex flex-wrap items-center gap-x-3 gap-y-2"><h3 class="font-display text-xl font-bold">${esc(clsName(c.classId))}</h3><span class="text-muted">${c.ranked.length} with a result</span><span class="flex-1"></span>
            <div class="flex items-center gap-2" role="group" aria-label="How many go through in ${esc(clsName(c.classId))}"><button type="button" class="step" data-step="-1" data-i="${i}" aria-label="One fewer">−</button><input class="mono" id="thC${i}" data-count="${i}" inputmode="numeric" maxlength="4" placeholder="0" value="${count.get(c.classId) ?? ''}" aria-label="How many go through"><button type="button" class="step" data-step="1" data-i="${i}" aria-label="One more">+</button><span>through</span></div></div>
            <div id="thN${i}" aria-live="polite"></div><ol id="thR${i}"></ol></section>`).join('') || `<p class="q">Nobody is in ${esc(p.from)}, so there's nobody to choose from yet.</p>`}</div>
          <aside class="panel flex flex-col gap-3" aria-label="Start list"><h3 class="font-display text-xl font-bold">Start list</h3>
            <div class="grid grid-cols-2 items-end gap-3">${box('thFirst', 'First start', `type="time" value="${start.first}"`)}${box('thEvery', 'Minutes between boats', `inputmode="decimal" value="${esc(start.every)}"`)}${box('thGap', 'Minutes between classes', `inputmode="decimal" value="${esc(start.gap)}"`)}
              <label class="f">Order<select id="thOrder"><option value="slowest">Fastest last</option><option value="fastest"${start.order === 'fastest' ? ' selected' : ''}>Fastest first</option></select></label></div>
            <p class="q" id="thNone">Nobody yet. Set how many go through.</p><ol id="thList" class="thlist"></ol>
            <p class="q">Everyone keeps their bib.</p><button type="button" class="on" id="thGo"></button></aside></div>`);
      for (const f of app().querySelectorAll<HTMLInputElement>('[data-count]')) {
        f.oninput = () => { f.value = f.value.replace(/\D/g, ''); count.set(from().classes[Number(f.dataset.count)]!.classId, Number(f.value)); update(); };
        f.onfocus = () => f.select();
      }
      for (const b of app().querySelectorAll<HTMLButtonElement>('[data-step]')) {
        b.onclick = () => {
          const c = from().classes[Number(b.dataset.i)]!, n = Math.max(0, Math.min(c.ranked.length, (count.get(c.classId) ?? 0) + Number(b.dataset.step)));
          count.set(c.classId, n);
          $<HTMLInputElement>(`thC${b.dataset.i}`).value = String(n);
          update();
        };
      }
      const on = (id: string, set: (v: string) => void) => { const e = $<HTMLInputElement>(id); e.oninput = () => { set(e.value); update(); }; };
      on('thFirst', (v) => { start.first = v; }); on('thEvery', (v) => { start.every = v; }); on('thGap', (v) => { start.gap = v; });
      on('thOrder', (v) => { start.order = v as PromotionChoice['order']; });
      $('thGo').onclick = () => void save();
    }
    update();
  };
  const load = async (quiet: boolean) => { const x = await (quiet ? background() : shell.api()).event(eventId); if (here()) { d = x; draw(); } };
  const save = async () => {
    const b = $<HTMLButtonElement>('thGo'), c = choice(), list = promotionList(from().classes, c);
    b.disabled = true;
    try {
      const runs = await shell.api().promote(setId, { ...c, classes: c.classes.map((x) => ({ ...x, out: [...x.out] })), expect: list.map((x) => x.runId) });
      made = { ids: runs.map((r) => r.id), first: list[0]!.sched };
    } catch (e) { if (shell.signedOut(e)) return; shell.note(shell.errText(e), true); }
    await load(false).catch(() => { b.disabled = false; });
    if (made) window.scrollTo(0, 0);
  };
  const undo = async () => {
    try { await shell.api().undoPromotion(setId, made!.ids); made = null; shell.note(`${cap(name())} is empty again.`); } catch (e) { if (shell.signedOut(e)) return; shell.note(shell.errText(e), true); }
    await load(false).catch(() => undefined);
  };

  try { await load(false); } catch (e) {
    if (!shell.signedOut(e)) app().innerHTML = shell.page(`<div class="panel"><p>${esc(shell.errText(e))}</p></div>`);
    return;
  }
  if (!here()) return;
  const es = new EventSource(`/v1/events/${eventId}/changes`);
  stream = es;
  let t: ReturnType<typeof setTimeout> | undefined;
  es.addEventListener('changed', () => { clearTimeout(t); t = setTimeout(() => { if (stream === es) void load(true).catch(() => undefined); }, 250); });
}
