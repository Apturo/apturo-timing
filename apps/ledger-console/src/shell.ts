/**
 * The app shell (from the design handoff): a sidebar at lg (1024 px and up), and below
 * that a 56 px top bar whose menu button opens the same links as a drop-down. Pages render
 * into #app; layout() says whether they sit beside the nav, alone in the middle (signing
 * in), or across the whole width (the race sheet, which needs every pixel at the course).
 */
import type { User } from '@apturo-timing/auth/api';
import type { UploaderWithKeys } from '@apturo-timing/ledger-client';
import { promoNavHtml } from './promotion.js';

export type Layout = 'nav' | 'bare' | 'wide';

export interface NavState {
  mode: 'local' | 'network';
  me: User | null;
  /** Local mode: the name changes are recorded against. */
  actor: string;
  /** How many of your uploaders need looking at (the red count on Uploaders). */
  problems: number;
  /** Whether the Dashboard page exists yet (it's the home page once it does). */
  dashboard: boolean;
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const svg = (d: string) => `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON = {
  dashboard: svg('<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>'),
  events: svg('<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><path d="M4 22v-7"/>'),
  apps: svg('<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>'),
  sites: svg('<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>'),
  uploaders: svg('<circle cx="12" cy="14" r="8"/><path d="M12 14v-4M10 2h4"/>'),
  organisations: svg('<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>'),
  account: svg('<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>'),
  people: svg('<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 11h-6M20 8v6"/>'),
  audit: svg('<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/>'),
  signout: svg('<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>'),
  menu: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16"/></svg>',
};

const ITEM = 'flex items-center gap-3 h-10 px-3 rounded-sm text-sm font-medium no-underline';
const ACTIVE = `${ITEM} bg-raised text-ink`;
const IDLE = `${ITEM} text-muted hover:bg-raised hover:text-ink`;

/** Which nav item a page belongs to. */
function section(hash: string, dashboard: boolean): string {
  const h = hash || '#/';
  if (h === '#/' || h === '#') return dashboard ? 'dashboard' : 'events';
  for (const s of ['events', 'sites', 'uploaders', 'organisations', 'account', 'people', 'apps', 'audit']) if (h.startsWith(`#/${s}`)) return s;
  return '';
}

/** "Warren Cheetham" → "WC". */
export const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';

/**
 * The nav. compact: the top bar and its drop-down menu at every width (the race sheet, which
 * needs the whole width for its columns); otherwise a sidebar from 1024 px up.
 */
export function navHtml(s: NavState, hash = location.hash, compact = false): string {
  const on = section(hash, s.dashboard);
  const link = (key: string, href: string, label: string, icon: string, extra = '') =>
    `<a href="${href}" class="${on === key ? ACTIVE : IDLE}"${on === key ? ' aria-current="page"' : ''}>${icon}<span class="flex-1">${label}</span>${extra}</a>`;
  const group = (title: string, links: string) => `<div class="flex flex-col gap-0.5"><p class="t-overline m-0 px-3 pb-1.5 text-subtle">${title}</p>${links}</div>`;
  const badge = s.problems ? `<span class="tag bg-danger-soft text-danger" title="${s.problems} of your uploaders need looking at">${s.problems}<span class="sr-only"> need looking at</span></span>` : '';
  const admin = s.mode === 'network' && s.me
    ? group('Admin', link('organisations', '#/organisations', 'Organisations', ICON.organisations) + link('account', '#/account', 'Account', ICON.account)
      + (s.me.role === 'admin' ? link('people', '#/people', 'People', ICON.people) + link('apps', '#/apps', 'Connected apps', ICON.apps) + link('audit', '#/audit', 'Audit log', ICON.audit) : ''))
    : '';
  const who = s.mode === 'network' && s.me
    ? `<div class="flex items-center gap-3">
        <span class="flex size-9 shrink-0 items-center justify-center rounded-full bg-track text-sm font-semibold text-ink" aria-hidden="true">${esc(initials(s.me.displayName))}</span>
        <div class="min-w-0 flex-1"><p class="m-0 truncate text-sm font-semibold text-ink">${esc(s.me.displayName)}</p><p class="m-0 truncate text-xs text-muted">${esc(s.me.email ?? '')}</p></div>
        <button type="button" id="signout" aria-label="Sign out" title="Sign out" class="flex size-9 items-center justify-center rounded-sm border-0 bg-transparent text-muted hover:bg-raised hover:text-ink">${ICON.signout}</button>
      </div>`
    : `<div class="flex items-center gap-3">
        <span class="flex size-9 shrink-0 items-center justify-center rounded-full bg-track text-sm font-semibold text-ink" aria-hidden="true">${esc(initials(s.actor))}</span>
        <div class="min-w-0 flex-1"><p class="m-0 text-xs text-muted">You are</p><p class="m-0 truncate text-sm font-semibold text-ink">${esc(s.actor)}</p></div>
        <button type="button" id="chname" class="btn btn-secondary h-9 px-3" title="Every change is recorded against this name">Change</button>
      </div>`;
  const home = s.dashboard ? '#/' : '#/';
  const mark = (size: string) => `<span class="font-display ${size} font-semibold tracking-tight text-ink">Apturo</span><span class="text-sm font-medium text-muted">Ledger</span>`;
  const lg = (cls: string) => (compact ? '' : cls);
  return `<div class="relative w-full bg-ground font-sans text-ink ${lg('lg:sticky lg:top-0 lg:h-screen')}">
  <header class="flex h-14 items-center justify-between border-b border-line px-4 ${lg('lg:hidden')}">
    <a href="${home}" class="flex items-baseline gap-1.5 no-underline">${mark('text-lg')}</a>
    <button type="button" data-menu-toggle aria-label="Open menu" aria-expanded="false" aria-controls="sidebar" class="flex size-11 items-center justify-center rounded-md border-0 bg-transparent text-ink hover:bg-raised">${ICON.menu}</button>
  </header>
  <aside id="sidebar" class="hidden flex-col bg-ground ${lg('lg:static lg:flex lg:h-full')}"${compact ? ' data-compact="1"' : ''}>
    ${compact ? '' : `<a href="${home}" class="hidden h-16 items-baseline gap-1.5 px-5 pt-6 no-underline lg:flex">${mark('text-xl')}</a>`}
    <nav aria-label="Main" class="flex flex-col gap-6 px-3 py-4">
      ${s.dashboard ? `<div class="flex flex-col gap-0.5">${link('dashboard', '#/', 'Dashboard', ICON.dashboard)}</div>` : ''}
      ${group('Timing', link('events', s.dashboard ? '#/events' : '#/', 'Events', ICON.events) + link('sites', '#/sites', 'Sites', ICON.sites) + link('uploaders', '#/uploaders', 'Uploaders', ICON.uploaders, badge))}
      ${admin}
    </nav>
    <div class="mt-auto flex flex-col gap-3 border-t border-line p-4">${who}${promoNavHtml()}</div>
  </aside>
</div>`;
}

/** Below lg: open or close the drop-down menu. */
function setMenu(open: boolean) {
  const btn = document.querySelector<HTMLElement>('[data-menu-toggle]');
  const panel = document.getElementById('sidebar');
  if (!btn || !panel) return;
  btn.setAttribute('aria-expanded', String(open));
  btn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  panel.classList.toggle('hidden', !open);
  panel.classList.toggle('flex', open);
  for (const c of ['absolute', 'inset-x-0', 'top-14', 'z-40', 'border-b', 'border-line', 'shadow-pop']) panel.classList.toggle(c, open);
  // Over the race sheet on a wide screen: a menu at the right, not a band across the page.
  if (panel.dataset.compact) for (const c of ['sm:left-auto', 'sm:right-4', 'sm:w-72', 'sm:rounded-lg', 'sm:border']) panel.classList.toggle(c, open);
}

document.addEventListener('click', (e) => {
  const t = e.target as HTMLElement;
  if (t.closest('[data-menu-toggle]')) { setMenu(document.querySelector('[data-menu-toggle]')?.getAttribute('aria-expanded') !== 'true'); return; }
  // Following a link in the drop-down closes it.
  if (t.closest('#sidebar a')) setMenu(false);
});

let last: NavState | null = null;

/** Draws the nav (or hides it) and sizes the page for the layout. */
export function layout(kind: Layout, s?: NavState): void {
  const nav = document.getElementById('nav')!;
  const main = document.getElementById('main')!;
  const app = document.getElementById('app')!;
  document.body.dataset.layout = kind;
  if (s) last = s;
  nav.hidden = kind === 'bare';
  // The race sheet: the top bar above it at every width, so its columns get the whole width.
  document.getElementById('shell')!.classList.toggle('lg:flex-row', kind !== 'wide');
  nav.className = kind === 'wide' ? 'shrink-0' : 'shrink-0 lg:w-64 lg:border-r lg:border-line';
  if (kind !== 'bare' && last) nav.innerHTML = navHtml(last, location.hash, kind === 'wide');
  main.className = kind === 'wide' ? 'min-w-0 flex-1' : 'min-w-0 flex-1 px-4 py-6 sm:px-6 lg:px-10 lg:py-8';
  app.className = kind === 'wide' ? 'wrap' : kind === 'bare' ? 'mx-auto max-w-[560px]' : 'mx-auto max-w-[1200px]';
}

/** Redraws the nav with a new problem count, if it's showing. */
export function setProblems(n: number): void {
  if (!last || last.problems === n) return;
  last = { ...last, problems: n };
  const nav = document.getElementById('nav');
  if (nav && !nav.hidden) nav.innerHTML = navHtml(last, location.hash, document.body.dataset.layout === 'wide');
}

/**
 * An uploader of yours (you're one of its admins; anyone's in local mode) that needs looking at: online but can't reach its device, or
 * with impulses it never received (the last 12 hours). One that's simply switched off
 * between races isn't a problem.
 */
export const needsLooking = (u: UploaderWithKeys, meId: string | null) =>
  (meId ? u.admins.some((a) => a.id === meId) : u.canManage) && !!u.status && ((u.status.online && u.status.deviceConnected === false) || u.status.missed.length > 0);
