/**
 * The app's nav, the same as the ledger console's: a sidebar from 1024 px up, and below that a
 * 56 px bar whose menu button opens the same links as a drop-down. The run sheet keeps that bar
 * at every width (it needs the whole width for its columns), with the menu at the right.
 */
import { esc, isOrganiser } from './shell.js';
import { privacyLink } from './privacy.js';

export interface NavState {
  mode: 'local' | 'network';
  person: { name: string; email: string | null } | null;
  /** Local mode: the name changes are recorded against ('' until it's typed). */
  me: string;
  /** How many of your uploaders need looking at (the red count beside Uploaders). */
  problems: number;
}

const svg = (d: string) => `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON = {
  races: svg('<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><path d="M4 22v-7"/>'),
  events: svg('<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>'),
  uploaders: svg('<circle cx="12" cy="14" r="8"/><path d="M12 14v-4M10 2h4"/>'),
  sites: svg('<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>'),
  assistants: svg('<path d="M21 12a8 8 0 0 1-8 8H4l2-3a8 8 0 1 1 15-5Z"/><path d="M9 12h.01M13 12h.01M17 12h.01"/>'),
  signout: svg('<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>'),
  menu: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16"/></svg>',
};

/** "Hine Ngata" → "HN". */
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';

/** Which link a page belongs to: a race's pages belong to Your races. */
function section(hash: string): string {
  const h = hash || '#/';
  if (h.startsWith('#/sites')) return 'sites';
  if (h === '#/assistants') return 'assistants';
  if (h.startsWith('#/uploaders')) return 'uploaders';
  if (h === '#/' || h === '#' || h.startsWith('#/events/') || h.startsWith('#/preview/')) return 'races';
  return '';
}

/** "2", red, with what it means. */
export const countHtml = (n: number) => (n ? `<span class="navcount" title="${n} of your uploaders need looking at">${n}<span class="sr-only"> need looking at</span></span>` : '');

/** Whether the drop-down is open (kept across the page's redraws; a new page closes it). */
let open = false;

export function navHtml(s: NavState, compact: boolean, hash = location.hash): string {
  const on = section(hash);
  const link = (key: string, href: string, label: string, icon: string, extra = '') =>
    `<a href="${href}" class="navi${on === key ? ' on' : ''}"${on === key ? ' aria-current="page"' : ''}>${icon}<span class="flex-1">${label}</span>${extra}</a>`;
  const group = (title: string, links: string) => `<div class="flex flex-col gap-0.5"><p class="navh">${title}</p>${links}</div>`;
  const racing = (s.mode === 'local' || s.person ? link('races', '#/', 'Your races', ICON.races) : '')
    + link('events', '#/events', 'Public events', ICON.events);
  const timing = s.mode === 'local' || s.person ? group('Timing', link('sites', '#/sites', 'Sites', ICON.sites) + link('uploaders', '#/uploaders', 'Uploaders', ICON.uploaders, `<span id="upCount">${countHtml(s.problems)}</span>`)) : '';
  const help = s.mode === 'local' || s.person ? group('Help', link('assistants', '#/assistants', 'AI assistants', ICON.assistants)) : '';
  const avatar = (name: string) => `<span class="avatar" aria-hidden="true">${esc(initials(name))}</span>`;
  const who = s.mode === 'network'
    ? s.person
      ? `<div class="flex items-center gap-3">${avatar(s.person.name)}
          <div class="min-w-0 flex-1"><p class="m-0 truncate text-sm font-semibold text-ink">${esc(s.person.name)}</p>${s.person.email ? `<p class="m-0 truncate text-xs text-muted">${esc(s.person.email)}</p>` : ''}</div>
          <button type="button" id="signOutB" class="iconb" aria-label="Sign out" title="Sign out">${ICON.signout}</button></div>`
      : '<button type="button" id="signInB" class="w-full">Sign in</button>'
    : s.me
      ? `<div class="flex items-center gap-3">${avatar(s.me)}
          <div class="min-w-0 flex-1"><p class="m-0 text-xs text-muted">You are</p><p class="m-0 truncate text-sm font-semibold text-ink">${esc(s.me)}</p></div>
          <button type="button" id="chNameB" title="Every change you make is recorded against this name">Change</button></div>`
      : '';
  const foot = who || s.mode === 'network'
    ? `<div class="mt-auto flex flex-col gap-3 border-t border-line p-4">${who}${s.mode === 'network' ? `<p class="m-0 text-xs text-muted">${privacyLink()}</p>` : ''}</div>`
    : '';
  const mark = (size: string) => `<span class="font-display ${size} font-semibold tracking-tight text-ink">Apturo</span><span class="text-sm font-medium text-muted">Slalom</span>`;
  return `<div class="navcol${compact ? ' compact' : ''}">
  <header class="navbar">
    <a href="#/" class="flex items-baseline gap-1.5 no-underline">${mark('text-lg')}</a>
    <button type="button" data-menu-toggle class="iconb size-11" aria-label="${open ? 'Close menu' : 'Open menu'}" aria-expanded="${open}" aria-controls="sidebar">${ICON.menu}</button>
  </header>
  <aside id="sidebar" class="sidebar${open ? ' open' : ''}">
    ${compact ? '' : `<a href="#/" class="sidebrand">${mark('text-xl')}</a>`}
    <nav aria-label="Apturo Slalom" class="flex flex-col gap-6 px-3 py-4">${group('Racing', racing)}${timing}${help}</nav>
    ${foot}
  </aside>
</div>`;
}

/**
 * The public side's frame: a bar with only what a paddler or parent needs (the events, their
 * paddlers, signing in or out). Organisers also get a way back to Your races. How it works is the
 * website (timing.apturo.app), in the bar only for people who haven't signed in.
 */
export function publicFrame(s: Pick<NavState, 'mode' | 'person'>, body: string, hash = location.hash): string {
  const link = (href: string, label: string) => `<a href="${href}"${hash === href ? ' aria-current="page"' : ''}>${label}</a>`;
  // Pages that ask people to sign in have their own button.
  const canSignIn = s.mode === 'network' && !s.person && /^(#\/?|#\/events|#\/privacy|#\/e\/.*)?$/.test(hash);
  return `<div class="frame pub"><header class="pubbar"><div class="pubwrap">
      <a href="#/events" class="brand" aria-label="Apturo Slalom: all events"><b class="font-display">Apturo</b><span>Slalom</span></a>
      <nav aria-label="Apturo Slalom">${s.person || s.mode === 'local' ? '' : '<a href="https://timing.apturo.app/">How it works</a>'}${isOrganiser() ? link('#/', 'Your races') : ''}${s.person ? link('#/paddlers', 'Your paddlers') : ''}</nav>
      ${s.person ? `<span class="me" title="${esc(s.person.email ?? '')}">${esc(s.person.name)}</span><button type="button" id="signOutB" class="iconb" aria-label="Sign out" title="Sign out ${esc(s.person.name)}">${ICON.signout}</button>` : canSignIn ? '<button type="button" id="pubSignInB">Sign in</button>' : ''}
    </div></header>
    <main class="pubwrap py-8">${body}</main>
    <footer class="pubwrap flex flex-wrap gap-x-6 gap-y-2"><a href="https://timing.apturo.app/">How the timing works</a>${privacyLink()}</footer></div>`;
}

/** Open or close the drop-down (below 1024 px, and over the run sheet). */
export function setMenu(v: boolean) {
  open = v;
  const btn = document.querySelector<HTMLElement>('[data-menu-toggle]');
  document.getElementById('sidebar')?.classList.toggle('open', v);
  btn?.setAttribute('aria-expanded', String(v));
  btn?.setAttribute('aria-label', v ? 'Close menu' : 'Open menu');
}

/** A new page: the drop-down starts closed. */
export const closeMenu = () => { open = false; };

document.addEventListener('click', (e) => {
  const t = e.target as HTMLElement;
  if (t.closest('[data-menu-toggle]')) { setMenu(!open); return; }
  // Following a link closes it, and so does a click anywhere else.
  if (open && (t.closest('#sidebar a') || !t.closest('#sidebar'))) setMenu(false);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && open) { setMenu(false); document.querySelector<HTMLElement>('[data-menu-toggle]')?.focus(); }
});
