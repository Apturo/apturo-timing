/**
 * Step by step, one question to a screen, for making something large (a race, an entry): the
 * whole window, the steps down the left ("Step 2 of 5" on phones), and Back and Continue in a bar
 * that never scrolls away. Whoever uses it keeps the answers and gives each step its own address,
 * so the browser's Back goes back a step; this draws the steps and moves between them.
 */
import { $, app, esc } from './shell.js';

/** What's missing or went wrong: said beside `at` (a selector in the step), or above the buttons. */
export interface Problem { text: string; at?: string }

export interface WizardStep {
  /** In the list of steps: "Classes and runs". */
  label: string;
  /** The question: "How will you time it?" */
  title: string;
  hint?(): string;
  body(): string;
  /** Hook up the step's boxes; each change goes straight into the answers. */
  wire?(root: HTMLElement): void;
  /** What's still missing, from the answers (also asked of earlier steps before the last button works). */
  check?(): Problem | null;
  /** What was chosen, under its name in the list. */
  sum?(): string;
}

export interface Wizard {
  /** "New race", and over it, small, what it's for ("Hutt River Club Race"). */
  name: string;
  about?: string;
  steps: WizardStep[];
  /** The step showing and the furthest one reached, from 1. */
  at: number;
  reached: number;
  /** Leave without finishing: "Save and close". */
  leave: { label: string; run(): Promise<Problem | void> | void };
  /** Go to a step (its address); a problem keeps you here. */
  go(step: number): Promise<Problem | void> | void;
  /** The last button: "Create race". */
  finish: { label(): string; run(): Promise<Problem | void> };
}

let cur: Wizard | null = null;
let busy = false;

const tick = '<svg role="img" aria-label="Done" width="13" height="13" viewBox="0 0 13 13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 7l3 3 6-7"/></svg>';
const head = (w: Pick<Wizard, 'name' | 'about'>, where: string, close: string) => `<header class="wizhead"><span class="wizbrand"><span class="font-display text-xl font-semibold">Apturo</span> <span class="text-sm text-muted">Slalom</span></span>
    <span class="wizname">${w.about ? `<span class="q">${esc(w.about)}</span>` : ''}<span><b>${esc(w.name)}</b>${where ? ` <span class="q">${esc(where)}</span>` : ''}</span></span>${close}</header>`;

export function showWizard(w: Wizard): void {
  cur = w;
  busy = false;
  const n = w.steps.length, s = w.steps[w.at - 1]!, hint = s.hint?.() ?? '';
  document.title = `${w.name}: ${s.label}`;
  app().innerHTML = `<div class="wiz">
  ${head(w, `Step ${w.at} of ${n}`, `<button type="button" id="wizLeave" class="quiet">${esc(w.leave.label)}</button>`)}
  <div class="wizbar" aria-hidden="true"><div style="width:${Math.round((w.at / n) * 100)}%"></div></div>
  <div class="wizmid">
    <nav class="wizsteps" aria-label="Steps">${w.steps.map((x, i) => {
    const k = i + 1, on = k === w.at, done = k < w.reached && !on, sum = k < w.reached ? x.sum?.() ?? '' : '';
    return `<button type="button" class="wizstep" data-step="${k}"${on ? ' aria-current="step"' : ''}${k > w.reached ? ' disabled' : ''}><span class="wiznum${done ? ' ok' : ''}">${done ? tick : k}</span><span class="min-w-0"><b>${esc(x.label)}</b>${sum ? `<span class="q block">${esc(sum)}</span>` : ''}</span></button>`;
  }).join('')}</nav>
    <main class="wizmain"><div class="wizbody"><div><h1 id="wizH" tabindex="-1">${esc(s.title)}</h1>${hint ? `<p class="text-muted">${esc(hint)}</p>` : ''}</div>${s.body()}</div></main>
  </div>
  <footer class="wizfoot"><p id="wizErr" class="wizerr" role="alert"></p><span class="q wiznext">${w.at < n ? `Next: ${esc(w.steps[w.at]!.label.toLowerCase())}` : ''}</span>
    ${w.at > 1 ? '<button type="button" id="wizBack" class="big">Back</button>' : ''}<button type="button" id="wizGo" class="on big">${esc(w.at === n ? w.finish.label() : 'Continue')}</button></footer></div>`;
  const body = app().querySelector<HTMLElement>('.wizbody')!;
  s.wire?.(body);
  // Changing an answer takes back what was said about it.
  body.addEventListener('input', () => { for (const e of body.querySelectorAll('.wizsay')) e.remove(); for (const e of body.querySelectorAll('[aria-invalid]')) e.removeAttribute('aria-invalid'); $('wizErr').textContent = ''; });
  // Enter in a box is Continue (a form inside a step looks after its own).
  body.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement;
    if (e.key === 'Enter' && t.tagName === 'INPUT' && !t.closest('form')) { e.preventDefault(); void forward(); }
  });
  $('wizGo').onclick = () => void forward();
  $('wizLeave').onclick = () => void run(() => w.leave.run());
  if (w.at > 1) $('wizBack').onclick = () => void run(() => w.go(w.at - 1));
  for (const b of app().querySelectorAll<HTMLButtonElement>('[data-step]')) b.onclick = () => {
    const to = Number(b.dataset.step);
    if (to === w.at) return;
    const p = to > w.at ? s.check?.() : null;
    if (p) say(p); else void run(() => w.go(to));
  };
  window.scrollTo(0, 0);
  $('wizH').focus({ preventScroll: true });
}

/** What the last button's label says now (its step's answers changed). */
export const relabel = () => { if (cur && cur.at === cur.steps.length) { const b = document.getElementById('wizGo'); if (b) b.textContent = cur.finish.label(); } };

function say(p: Problem): void {
  const body = app().querySelector<HTMLElement>('.wizbody'), foot = document.getElementById('wizErr');
  if (!body || !foot) return;
  for (const e of body.querySelectorAll('.wizsay')) e.remove();
  foot.textContent = '';
  const el = p.at ? body.querySelector<HTMLElement>(p.at) : null;
  if (!el) { foot.textContent = p.text; return; }
  const m = document.createElement('span');
  m.className = 'wizerr wizsay';
  m.id = 'wizSay';
  m.setAttribute('role', 'alert');
  m.textContent = p.text;
  const box = el.matches('input,select,textarea') ? el : el.querySelector<HTMLElement>('input:not(:disabled),select,button');
  if (el === box) el.after(m); else el.append(m);
  box?.setAttribute('aria-invalid', 'true');
  box?.setAttribute('aria-describedby', 'wizSay');
  box?.focus();
  m.scrollIntoView({ block: 'nearest' });
}

async function run(f: () => Promise<Problem | void> | void): Promise<void> {
  if (busy) return;
  busy = true;
  const b = document.getElementById('wizGo') as HTMLButtonElement | null;
  b?.setAttribute('aria-busy', 'true');
  try {
    const p = await f();
    if (p) say(p);
  } finally { busy = false; b?.removeAttribute('aria-busy'); }
}

async function forward(): Promise<void> {
  const w = cur;
  if (!w) return;
  if (w.at < w.steps.length) {
    const p = w.steps[w.at - 1]!.check?.();
    if (p) say(p); else await run(() => w.go(w.at + 1));
    return;
  }
  // Something an earlier step still needs (an unfinished one opened at its last step): go and say so.
  for (const [i, s] of w.steps.entries()) {
    const p = s.check?.();
    if (!p) continue;
    if (i + 1 !== w.at) { await run(() => w.go(i + 1)); setTimeout(() => say(p), 60); } else say(p);
    return;
  }
  await run(() => w.finish.run());
}

/** Finished: what happened, and what usually comes next. */
export function showDone(name: string, about: string, title: string, body: string, close: string): void {
  cur = null;
  document.title = title;
  app().innerHTML = `<div class="wiz">${head({ name, about }, '', `<a class="btn quiet" href="${esc(close)}">Close</a>`)}
  <div class="wizmid"><main class="wizmain"><div class="wizbody" role="status"><div><h1 id="wizH" tabindex="-1">${esc(title)}</h1></div>${body}</div></main></div></div>`;
  window.scrollTo(0, 0);
  $('wizH').focus({ preventScroll: true });
}

/**
 * The addresses of a wizard's steps, so that Back in the browser and Back on the page do the same.
 * `go` adds a page for the next step; going back to the one just before is the browser's own Back.
 */
export class Trail {
  private readonly past: number[] = [];
  constructor(private readonly href: (step: number) => string) {}
  go(from: number, to: number): void {
    if (this.past.at(-1) === to) { this.past.pop(); history.back(); return; }
    this.past.push(from);
    location.hash = this.href(to);
  }
  /** A step is showing: if the browser went back to it, forget it was left. */
  shown(step: number): void { if (this.past.at(-1) === step) this.past.pop(); }
}

/** One choice of several, as a card: a radio button or tick box, its name and a line about it. */
export function option(o: { type: 'radio' | 'checkbox'; name: string; value: string; label: string; sub?: string; on: boolean; off?: boolean; hidden?: boolean }): string {
  return `<label class="opt"${o.hidden ? ' hidden' : ''}><input type="${o.type}" name="${esc(o.name)}" value="${esc(o.value)}"${o.on ? ' checked' : ''}${o.off ? ' disabled' : ''}><span class="min-w-0"><b>${esc(o.label)}</b>${o.sub ? `<span class="q block whitespace-pre-line">${esc(o.sub)}</span>` : ''}</span></label>`;
}

/** Every answer on the last step, each with a Change button (data-change: its step). `bare`: the answer says what it is by itself. */
export const review = (rows: { step: number; what: string; a: string; b?: string; bare?: boolean }[]) => `<div class="panel wizsum">${rows.map((r) => `<div>${r.bare ? '' : `<span class="q k">${esc(r.what)}</span>`}<span class="v"><b>${esc(r.a)}</b>${r.b ? `<span class="q block">${esc(r.b)}</span>` : ''}</span><button type="button" class="quiet" data-change="${r.step}" aria-label="Change ${esc(r.what.toLowerCase())}">Change</button></div>`).join('')}</div>`;
export const wireReview = (root: HTMLElement, go: (step: number) => void) => { for (const b of root.querySelectorAll<HTMLButtonElement>('[data-change]')) b.onclick = () => go(Number(b.dataset.change)); };
