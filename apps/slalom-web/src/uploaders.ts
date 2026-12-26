/**
 * Uploaders and sites without leaving the app: the same pages as the ledger's
 * (packages/uploader-pages), asked through this app as the person signed in; the red count beside
 * Uploaders in the nav; and, from a race's Setup, adding an uploader by its code and saving the
 * race's timing points as a site's setup.
 */
import { LedgerClient, LedgerError, type ReadableSite, type UploaderWithKeys } from '@apturo-timing/ledger-client';
import { ConsoleClient, type SiteSummary, todayIn } from '@apturo-timing/race-sheet';
import type { EventDetail } from '@apturo-timing/slalom-client';
import { initSitePages, initUploaderPages, needsLooking, setupFromPoints } from '@apturo-timing/uploader-pages';
import { signInHere } from './place.js';
import { app, esc, shell } from './shell.js';

export interface UploadersContext {
  /** What people do (wakes a sleeping app), and refreshes nobody asked for. */
  fetch: typeof fetch;
  background: typeof fetch;
  /** Local mode: the name typed. */
  me(): string;
  /** The nav's red count changed. */
  onCount(n: number): void;
  /** A site or its setups changed here, so lists of them kept elsewhere are out of date. */
  onSites(): void;
}

/** Why uploaders, and sites, can only be looked at just now, as the app last said (its x-uploaders-look-only header). */
let lookOnly: string | null = null;
let sitesLookOnly: string | null = null;
const onSites = () => location.hash.startsWith('#/sites');

export function initUploaders(ctx: UploadersContext) {
  const through = (f: typeof fetch): typeof fetch => async (input, init) => {
    const headers = new Headers(init?.headers);
    if (shell.mode() === 'local' && ctx.me()) headers.set('x-actor', encodeURIComponent(ctx.me()));
    const r = await f(input, { ...init, headers });
    if (r.ok && (!init?.method || init.method === 'GET') && /\/v1\/uploaders(\/[0-9a-f-]{36})?$/.test(String(input))) lookOnly = r.headers.get('x-uploaders-look-only');
    if (r.ok && /\/v1\/console\/sites(\/|$)/.test(String(input))) {
      if (init?.method && init.method !== 'GET') ctx.onSites();
      else if (/\/sites(\/[0-9a-f-]{36})?$/.test(String(input))) sitesLookOnly = r.headers.get('x-uploaders-look-only');
    }
    return r;
  };
  const ledger = new LedgerClient({ baseUrl: '', fetch: through(ctx.fetch) });
  const bgLedger = new LedgerClient({ baseUrl: '', fetch: through(ctx.background) });

  /** What went wrong, in words. If the permission has ended, the page says so and offers to sign in. */
  function errText(e: unknown): string {
    if (!(e instanceof LedgerError)) return shell.errText(e);
    const b = e.body as { message?: string | string[]; signInAgain?: boolean } | null;
    if ((b?.signInAgain && (onSites() ? sitesLookOnly : lookOnly) === null) || (e.status === 401 && shell.mode() === 'network')) setTimeout(() => { if (onSites() || location.hash.startsWith('#/uploaders')) shell.route(); }, 0);
    const m = b?.message;
    return Array.isArray(m) ? m.join('. ') : m ?? 'The app isn\'t answering. Try again in a minute.';
  }

  const notice = (why: string | null, what: 'uploaders' | 'sites'): string | null => {
    if (!why) return null;
    const all: Record<string, string> = {
      'sign-in': `<span>Sign in again to add or change ${what} here. You only need to do this once.</span><button type="button" class="on" data-up-signin>Sign in again</button>`,
      'not-given': `<span>The ledger doesn't let this app change ${what}. An operator can allow it under Connected apps in the ledger; then sign in here again.</span><button type="button" data-up-signin>Sign in again</button>`,
      'online-ledger': `<span>This app follows an online ledger, so ${what} can only be looked at here. Add and change them in Apturo Slalom online.</span>`,
    };
    return all[why] ?? all['online-ledger']!;
  };
  document.addEventListener('click', (e) => { if ((e.target as HTMLElement).closest('[data-up-signin]')) signInHere(); });

  const mine = (u: UploaderWithKeys) => shell.mode() === 'local' || u.canManage || u.admins.some((a) => a.id === shell.person()?.id);
  const look = {
    draw: (html: string) => { app().innerHTML = shell.page(`<div class="uppages">${html}</div>`, true); },
    header: (html: string) => `<div class="phead">${html}</div>`, home: '',
    toast: (m: string) => shell.note(m), errText,
    ask: (title: string, html: string, ok: string, go: () => void) => shell.dialog(title, `<div class="uppages">${html}</div>`, ok, async () => { go(); }),
  };
  const pages = initUploaderPages({
    ...look,
    copy: async (text, label) => { try { await navigator.clipboard.writeText(text); shell.note(`Copied ${label}`); } catch { shell.note('This browser wouldn\'t copy it', true); } },
    ledger, bgLedger, mode: () => shell.mode(), mine, actor: () => ctx.me() || null, keys: false,
    sites: async () => {
      const r = await ctx.fetch('/v1/info/sites');
      if (!r.ok) return [];
      return ((await r.json()) as ReadableSite[]).map((s) => {
        const linked = s.linkedUploaderIds ?? [];
        return { id: s.id, name: s.name, linkedUploaderIds: linked, uploaderIds: [...new Set([...linked, ...s.configs.flatMap((c) => c.uploaderIds)])] };
      });
    },
    useAt: (site, id, used) => ledger.setUploaderSite(site, id, used),
    siteHref: (id) => `#/sites/${id}`,
    readOnly: () => notice(lookOnly, 'uploaders'),
    redraw: () => shell.route(),
  });

  const sitesApi = new ConsoleClient({ baseUrl: '', fetch: through(ctx.fetch) });
  const sitePages = initSitePages({
    ...look, api: sitesApi, ledger, mine, raceSheet: false,
    startEvent: (d, c) => shell.dialog(`New race at ${d.site.name}`, `<p class="q">It starts with its own copy of <b>${esc(c.name)}</b>.</p>
      <label class="f">Name<input name="name" required maxlength="120" value="${esc(d.site.name)} club race" autocomplete="off"></label>
      <label class="f">Date<input name="date" type="date" value="${todayIn(d.site.timeZone)}"></label>`, 'Create', async (f) => {
      const v = (n: string) => (f.elements.namedItem(n) as HTMLInputElement).value.trim();
      try {
        const r = await shell.api().createEvent({ name: v('name'), date: v('date') || undefined, fromConfig: { siteId: d.site.id, configId: c.id } });
        location.hash = `#/events/${r.event.id}/setup/points`;
        return true;
      } catch (e) { if (!shell.signedOut(e)) shell.note(shell.errText(e), true); return false; }
    }),
    events: {
      list: async () => (await shell.api().events()).map((e) => ({ id: e.id, name: e.name, date: e.date })),
      setup: async (id, name) => {
        const points = (await shell.api().event(id)).points;
        if (!points.length) throw new Error('That race has no timing points yet');
        return setupFromPoints(name, points);
      },
    },
    readOnly: () => notice(sitesLookOnly, 'sites'),
  });

  /** Save a race's timing points as a setup at a site, for the next race there (from its Setup). */
  async function saveSetup(d: EventDetail) {
    let sites: SiteSummary[];
    try { sites = await sitesApi.sites(); } catch (e) { shell.note(errText(e), true); return; }
    const why = notice(sitesLookOnly, 'sites');
    if (why) { shell.dialog('Save as a site\'s setup', `<div class="uppages"><div class="banner">${why}</div></div>`, '', async () => {}); return; }
    const first = d.event.siteId;
    sites.sort((a, b) => Number(b.id === first) - Number(a.id === first) || Number(b.youRaced) - Number(a.youRaced) || a.name.localeCompare(b.name));
    const opts = sites.map((s) => `<optgroup label="${esc(s.name)}"><option value="${esc(s.id)}|">${esc(s.name)}: a new setup</option>${s.configs.map((c) => `<option value="${esc(s.id)}|${esc(c.id)}">${esc(s.name)}: replace “${esc(c.name)}”</option>`).join('')}</optgroup>`).join('');
    shell.dialog('Save as a site\'s setup', `<p class="q">Keeps this race's timing points, with their uploaders and channels, for the next race there. Anyone can start a race from it. Races already made don't change.</p>
      <label class="f">Where<select name="where">${opts}<option value="|">A new site…</option></select></label>
      <label class="f" data-newsite>New site's name<input name="site" maxlength="80" autocomplete="off" placeholder="e.g. Mangahao"></label>
      <label class="f">Setup's name<input name="name" maxlength="80" autocomplete="off" placeholder="e.g. Wired shed"></label>
      <p class="q" data-replace hidden>The setup as it is now stays in its history, under Sites, and can be restored.</p>
      <div data-err class="q" role="alert" hidden></div>`, 'Save', async (f) => {
      const v = (n: string) => (f.elements.namedItem(n) as HTMLInputElement).value.trim();
      const say = (html: string) => { const el = f.querySelector<HTMLElement>('[data-err]')!; el.innerHTML = html; el.hidden = false; return false; };
      let [siteId, configId] = v('where').split('|') as [string, string];
      if (!v('name')) return say('<b class="text-danger">Give the setup a name.</b>');
      try {
        if (!siteId) {
          if (!v('site')) return say('<b class="text-danger">Give the site a name.</b>');
          const s = await sitesApi.createSite({ name: v('site'), timeZone: d.event.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone });
          siteId = s.id;
          // If saving the setup fails, trying again uses the site just made.
          const where = f.elements.namedItem('where') as HTMLSelectElement;
          where.add(new Option(`${s.name}: a new setup`, `${s.id}|`), 0);
          where.selectedIndex = 0;
          f.querySelector<HTMLElement>('[data-newsite]')!.hidden = true;
        }
        const setup = setupFromPoints(v('name'), d.points);
        if (configId) await sitesApi.saveConfig(siteId, configId, setup);
        else await sitesApi.createConfig(siteId, setup);
        shell.note(`${setup.name} saved. New races can start from it.`);
        return true;
      } catch (e) {
        const again = e instanceof LedgerError && !!(e.body as { signInAgain?: boolean } | null)?.signInAgain;
        return say(`<b class="text-danger">${esc(errText(e))}</b>${again ? ' <button type="button" data-up-signin>Sign in again</button>' : ''}`);
      }
    });
    const where = document.querySelector<HTMLSelectElement>('dialog[open] select[name=where]');
    const f = where?.form;
    if (!where || !f) return;
    const name = f.elements.namedItem('name') as HTMLInputElement;
    let filled = '';
    const show = () => {
      const [siteId, configId] = where.value.split('|');
      f.querySelector<HTMLElement>('[data-newsite]')!.hidden = !!siteId;
      f.querySelector<HTMLElement>('[data-replace]')!.hidden = !configId;
      // Replacing one keeps its name, unless something else was typed.
      const now = sites.find((s) => s.id === siteId)?.configs.find((c) => c.id === configId)?.name ?? '';
      if (name.value === filled) { name.value = now; filled = now; }
    };
    where.onchange = show;
    show();
  }

  let countedAt = 0;
  /** The nav's red count: yours that need looking at. At most every 30 s, in the background. */
  async function count(now = false) {
    if (!now && Date.now() - countedAt < 30_000) return;
    countedAt = Date.now();
    try { ctx.onCount((await bgLedger.listUploaders()).filter((u) => mine(u) && needsLooking(u, null)).length); } catch { /* asleep or offline: keep the last count */ }
  }

  /** Add an uploader by its pairing code, in a dialog (from a race's Setup). `done` gets the new one. */
  function add(done: (u: UploaderWithKeys) => Promise<void> | void) {
    shell.dialog('Add an uploader', `<p class="q">Start the uploader beside its device and type in the code it shows. You look after it from then on, and can use it in any race.</p>
      <label class="f">Pairing code<input name="code" required maxlength="20" autocomplete="off" placeholder="K7P-4QX" style="text-transform:uppercase"></label>
      <label class="f">Name (optional)<input name="name" maxlength="100" autocomplete="off" placeholder="e.g. Finish line"></label>
      <div id="upAddErr" class="q" role="alert" hidden></div>`, 'Add', async (f) => {
      const v = (n: string) => (f.elements.namedItem(n) as HTMLInputElement).value.trim();
      const err = f.querySelector<HTMLElement>('#upAddErr')!;
      if (!v('code')) return false;
      try {
        const u = await ledger.claimPairing({ code: v('code'), ...(v('name') ? { name: v('name') } : {}) });
        await done(u);
        return true;
      } catch (e) {
        const again = e instanceof LedgerError && !!(e.body as { signInAgain?: boolean } | null)?.signInAgain;
        err.innerHTML = `<b class="text-danger">${esc(errText(e))}</b>${again ? ' <button type="button" data-up-signin>Sign in again</button>' : ''}`;
        err.hidden = false;
        return false;
      }
    });
  }

  return { route: (hash: string) => pages.route(hash) || sitePages.route(hash), count, add, saveSetup };
}
