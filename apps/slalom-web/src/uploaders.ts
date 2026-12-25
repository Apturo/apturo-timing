/**
 * Uploaders without leaving the app: the same pages as the ledger's (packages/uploader-pages),
 * asked through this app as the person signed in; the red count beside them in the nav; and
 * adding one by its code from a race's Setup.
 */
import { LedgerClient, LedgerError, type ReadableSite, type UploaderWithKeys } from '@apturo-timing/ledger-client';
import { initUploaderPages, needsLooking } from '@apturo-timing/uploader-pages';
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
}

/** Why uploaders can only be looked at just now, as the app last said (its x-uploaders-look-only header). */
let lookOnly: string | null = null;

export function initUploaders(ctx: UploadersContext) {
  const through = (f: typeof fetch): typeof fetch => async (input, init) => {
    const headers = new Headers(init?.headers);
    if (shell.mode() === 'local' && ctx.me()) headers.set('x-actor', encodeURIComponent(ctx.me()));
    const r = await f(input, { ...init, headers });
    if (r.ok && (!init?.method || init.method === 'GET') && /\/v1\/uploaders(\/[0-9a-f-]{36})?$/.test(String(input))) lookOnly = r.headers.get('x-uploaders-look-only');
    return r;
  };
  const ledger = new LedgerClient({ baseUrl: '', fetch: through(ctx.fetch) });
  const bgLedger = new LedgerClient({ baseUrl: '', fetch: through(ctx.background) });

  /** What went wrong, in words. If the permission has ended, the page says so and offers to sign in. */
  function errText(e: unknown): string {
    if (!(e instanceof LedgerError)) return shell.errText(e);
    const b = e.body as { message?: string | string[]; signInAgain?: boolean } | null;
    if ((b?.signInAgain && lookOnly === null) || (e.status === 401 && shell.mode() === 'network')) setTimeout(() => { if (location.hash.startsWith('#/uploaders')) shell.route(); }, 0);
    const m = b?.message;
    return Array.isArray(m) ? m.join('. ') : m ?? 'The app isn\'t answering. Try again in a minute.';
  }

  const NOTICE: Record<string, string> = {
    'sign-in': '<span>Sign in again to add or change uploaders here. You only need to do this once.</span><button type="button" class="on" data-up-signin>Sign in again</button>',
    'not-given': '<span>The ledger doesn\'t let this app change uploaders. An operator can allow it under Connected apps in the ledger; then sign in here again.</span><button type="button" data-up-signin>Sign in again</button>',
    'online-ledger': '<span>This app follows an online ledger, so uploaders can only be looked at here. Add and change them in Apturo Slalom online.</span>',
  };
  document.addEventListener('click', (e) => { if ((e.target as HTMLElement).closest('[data-up-signin]')) signInHere(); });

  const mine = (u: UploaderWithKeys) => shell.mode() === 'local' || u.canManage || u.admins.some((a) => a.id === shell.person()?.id);
  const pages = initUploaderPages({
    draw: (html) => { app().innerHTML = shell.page(`<div class="uppages">${html}</div>`, true); },
    header: (html) => `<div class="phead">${html}</div>`, home: '',
    toast: (m) => shell.note(m), errText,
    ask: (title, html, ok, go) => shell.dialog(title, html, ok, async () => { go(); }),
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
    readOnly: () => (lookOnly ? NOTICE[lookOnly] ?? NOTICE['online-ledger']! : null),
    redraw: () => shell.route(),
  });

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

  return { route: pages.route, count, add };
}
