/**
 * The Uploaders pages: the list (search, Identify, adding one by its pairing code), an uploader's
 * page (status, impulses, details, sites, admins, devices and keys) and all of its impulses. The
 * ledger console and the slalom app both draw them, each giving what differs in the context.
 */
import { type Impulse, isTestImpulse, type LedgerClient, type NewUploaderKey, TEST_CHANNEL, type UploaderWithKeys } from '@apturo-timing/ledger-client';
import { ago, clockText, likelyFirst, type LiveOn, plural, statusHtml, watchFired } from './status.js';

/** A site, for saying where an uploader is used. */
export interface UsedAtSite {
  id: string;
  name: string;
  /** Uploaders used there: linked by their admins, or in one of its setups. */
  uploaderIds: string[];
  /** Just the ones linked by their admins. */
  linkedUploaderIds: string[];
}

export interface UploaderPagesContext {
  /** Show a page. */
  draw(html: string): void;
  /** A page's heading, from its breadcrumb and title. */
  header(html: string): string;
  /** The link breadcrumbs start from, if any. */
  home: string;
  toast(msg: string): void;
  errText(e: unknown): string;
  ask(title: string, html: string, okLabel: string, ok: () => void): void;
  copy(text: string, label: string): Promise<void>;
  ledger: LedgerClient;
  /** The same, for refreshes nobody asked for (they don't count as someone using the app). */
  bgLedger: LedgerClient;
  mode(): 'local' | 'network';
  /** Whether an uploader is one of this person's. */
  mine(u: UploaderWithKeys): boolean;
  /** Local mode: the name the person typed. */
  actor(): string | null;
  /** Whether to offer what only people writing their own uploader need: registering with a key, New key and Clone. */
  keys: boolean;
  /** Where uploaders' times are going now, if the app knows. */
  live?(background: boolean): Promise<LiveOn[]>;
  /** The person's organisations, whose uploaders come up sooner. */
  myOrganisations?(background: boolean): Promise<string[]>;
  sites(): Promise<UsedAtSite[]>;
  useAt(siteId: string, uploaderId: string, used: boolean): Promise<unknown>;
  siteHref?(id: string): string;
  organisationHref?(id: string): string;
  /** Uploaders can only be looked at just now: why, and what to do about it (HTML). Null when they can be changed. */
  readOnly?(): string | null;
  /** After clearing missed impulses: true if the app has updated its own page. */
  onChanged?(u: UploaderWithKeys): boolean;
  /** Draw the page there is now again. */
  redraw(): void;
}

/** How often the pages refresh uploader status. */
const REFRESH_MS = 5000;

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function initUploaderPages(ctx: UploaderPagesContext) {
  const { toast, errText, ask, copy, header, ledger } = ctx;
  let newKey: { name: string; key: NewUploaderKey } | null = null;
  let upFilter = '';
  let allUploaders: UploaderWithKeys[] = [];
  let live: LiveOn[] = [];
  let myOrgs: string[] = [];
  /** Fire to identify on the Uploaders page: which uploaders fired, and the channel. */
  let identifying: (() => void) | null = null;
  const identified = new Map<string, { channel: string; at: number }>();
  let pairCode = '';
  let keyForm = false;

  const crumbs = (here: string) => { const c = [ctx.home, here].filter(Boolean).join(' › '); return c ? `<p class="crumbs">${c}</p>` : ''; };
  const readOnly = () => ctx.readOnly?.() ?? null;
  const notice = () => { const r = readOnly(); return r ? `<div class="banner">${r}</div>` : ''; };
  const status = (u: UploaderWithKeys) => statusHtml(u, esc, live.find((x) => x.uploaderId === u.id), true);
  const keyPanel = () => newKey ? `<div class="banner keyban"><div><b>Key for ${esc(newKey.name)}</b> (shown only once): <code>${esc(newKey.key.key)}</code>
    <p class="q" style="margin:4px 0 0">Put it in the uploader's settings as <code>LEDGER_KEY</code>.</p></div><span class="gap"></span><button data-pl="copykey">Copy</button><button data-pl="hidekey">Done</button></div>` : '';
  const orgText = (u: UploaderWithKeys) => u.organisations.map((o) => (ctx.organisationHref ? `<a href="${esc(ctx.organisationHref(o.id))}" class="q">${esc(o.name)}</a>` : `<span class="q">${esc(o.name)}</span>`)).join(', ');

  async function load(background = false) {
    [allUploaders, live, myOrgs] = await Promise.all([
      (background ? ctx.bgLedger : ledger).listUploaders(), ctx.live?.(background).catch(() => [] as LiveOn[]) ?? [], ctx.myOrganisations?.(background).catch(() => [] as string[]) ?? [],
    ]);
  }

  // ---------- uploaders ----------
  async function showUploaders() {
    const page = location.hash;
    document.title = 'Uploaders';
    const head = header(crumbs('') + '<h1>Uploaders</h1>');
    try { await load(); } catch (e) { ctx.draw(head + `<p class="err">${esc(errText(e))}</p>`); return; }
    if (location.hash !== page) return;
    renderUploaders(head);
    keepFresh('#/uploaders', async () => {
      await load(true);
      const el = document.getElementById('plUpList');
      if (el && location.hash === '#/uploaders') el.innerHTML = upListHtml(upList());
    });
  }

  function renderUploaders(head: string) {
    const net = ctx.mode() === 'network';
    const list = upList();
    const keyRegister = `<form class="form" id="plUpNew">
      <span class="lab">Register with a key</span>
      <input name="name" placeholder="Name, e.g. Mangahao finish" required maxlength="100" aria-label="Uploader name">
      <input name="device" placeholder="Device, e.g. ALGE Timy3 or iPhone 15" maxlength="200" aria-label="Device">
      <button>Register</button>
    </form>`;
    ctx.draw(head + `
    <p class="lead">An uploader sends one device's times in: a timer through Apturo Uploader on a computer, a phone's camera, or others to come. Anyone can see ${ctx.keys ? 'and clone ' : ''}an uploader; only its admins can change it.</p>
    ${notice()}${keyPanel()}
    ${readOnly() ? '' : net ? `<div class="panel"><form class="form" id="plPair">
      <span class="lab">Add an uploader</span>
      <input name="code" class="code" placeholder="Pairing code (K7P-4QX)" value="${esc(pairCode)}" required maxlength="20" autocomplete="off" aria-label="Pairing code" style="width:14em">
      <input name="name" placeholder="Name (optional)" maxlength="100" aria-label="Name">
      <button class="on">Add</button>
    </form><span class="q">Start the uploader beside the device and type in the code it shows. You look after it from then on.</span>
    ${!ctx.keys ? '' : keyForm ? keyRegister : '<button data-pl="keyForm" class="linkish">Register with a key instead</button>'}</div>`
    : `<div class="panel"><span class="q">Uploaders on this network register themselves when they start, and appear here.</span>${ctx.keys ? `<span class="gap" style="flex:1"></span>${keyRegister}` : ''}</div>`}
    <div class="panel"><input id="plUpSearch" class="search" type="search" placeholder="Search uploaders, devices, people or organisations" value="${esc(upFilter)}" aria-label="Search uploaders">
      <span class="gap" style="flex:1"></span>${identifying ? '<span class="q"><b>Identifying:</b> make your device fire (break a beam, press a button, cross a phone\'s line…), or press <b>Send a test impulse</b> in Apturo Uploader; the uploader it belongs to comes to the top.</span> <button data-pl="identifyStop">Stop</button>' : '<button data-pl="identify" title="Break a beam or press a button, and see which uploader it is">Identify</button>'}</div>
    <div id="plUpList">${upListHtml(list)}</div>`);
  }

  /** The uploaders table, refreshed on its own every few seconds so typing elsewhere on the page isn't lost. */
  function upListHtml(list: UploaderWithKeys[]): string {
    const net = ctx.mode() === 'network';
    return `${list.length ? `<table class="evlist"><thead><tr><th>Uploader</th><th>Device</th>${net ? '<th>Admins</th>' : ''}<th>Status</th></tr></thead><tbody>
    ${list.map((u) => { const hit = identified.get(u.id); return `<tr${hit ? ' class="hitrow"' : ''}><td><a href="#/uploaders/${esc(u.id)}">${esc(u.name)}</a>${ctx.mine(u) && net ? ' <span class="pill">yours</span>' : ''}${hit ? ` <b class="fired">${hit.channel === TEST_CHANNEL ? 'sent a test' : `fired ${esc(hit.channel)}`}</b>` : ''}</td><td>${esc(u.device ?? '')}</td>
      ${net ? `<td>${esc(u.admins.map((a) => a.name).join(', '))}${u.organisations.length ? `<br>${orgText(u)}` : ''}</td>` : ''}<td>${status(u)}</td></tr>`; }).join('')}</tbody></table>`
    : `<div class="evlist empty">${allUploaders.length ? 'No uploaders match.' : net ? 'No uploaders yet. Add one with its pairing code.' : 'No uploaders yet. Start one on this network and it appears here.'}</div>`}`;
  }

  /** The uploaders in the order the page shows them. */
  function upList(): UploaderWithKeys[] {
    const f = upFilter.toLowerCase();
    // Ones that just fired come first while identifying.
    return likelyFirst(allUploaders, null, { mine: ctx.mine, orgs: myOrgs })
      .filter((u) => identified.has(u.id) || !f || `${u.name} ${u.device ?? ''} ${u.admins.map((a) => a.name).join(' ')} ${u.organisations.map((o) => o.name).join(' ')}`.toLowerCase().includes(f))
      .sort((a, b) => (identified.get(b.id)?.at ?? 0) - (identified.get(a.id)?.at ?? 0));
  }

  /**
   * Keep a page's uploader status current: new uploaders appear, and online,
   * last impulse and clock update, without a reload. Stops when the page changes.
   */
  function keepFresh(page: string, refresh: () => Promise<void>) {
    const t = window.setInterval(() => {
      if (location.hash !== page) { window.clearInterval(t); return; }
      void refresh().catch(() => { /* try again next time */ });
    }, REFRESH_MS);
  }

  function startIdentify() {
    identified.clear();
    const page = location.hash;
    identifying = watchFired(ctx.bgLedger, (f) => {
      identified.set(f.uploaderId, { channel: f.channel, at: Date.now() });
      if (!allUploaders.some((u) => u.id === f.uploaderId)) void load().then(() => renderUploaders(header(crumbs('') + '<h1>Uploaders</h1>')));
      else renderUploaders(header(crumbs('') + '<h1>Uploaders</h1>'));
    }, () => location.hash === page);
    renderUploaders(header(crumbs('') + '<h1>Uploaders</h1>'));
  }

  async function showUploader(id: string) {
    const head = (t: string) => header(crumbs('<a href="#/uploaders">Uploaders</a>') + `<h1>${esc(t)}</h1>`);
    const here = location.hash;
    let u: UploaderWithKeys, sites: UsedAtSite[];
    try {
      [u, sites] = await Promise.all([ledger.getUploader(id), ctx.sites().catch(() => [] as UsedAtSite[]), load()]).then(([a, b]) => [a, b] as const);
    } catch (e) { ctx.draw(head('Uploader') + `<p class="err">${esc(errText(e))}</p>`); return; }
    if (location.hash !== here) return;
    document.title = u.name;
    const net = ctx.mode() === 'network';
    const usedAt = sites.filter((s) => s.uploaderIds.includes(id));
    const linked = new Set(sites.filter((s) => s.linkedUploaderIds.includes(id)).map((s) => s.id));
    ctx.draw(head(u.name) + notice() + keyPanel() + `
    <div class="panel"><div class="grp" style="flex-direction:column;align-items:flex-start;gap:4px">
      ${u.device ? `<div><span class="lab">Device</span> ${esc(u.device)}</div>` : ''}
      ${u.description ? `<div class="q">${esc(u.description)}</div>` : ''}
      <div id="plUpStatus">${upStatusHtml(u)}</div>
      ${net && !(readOnly() && !u.admins.length) ? `<div><span class="lab">Admins</span> ${esc(u.admins.map((a) => a.name).join(', ') || 'none')}</div>` : ''}
      ${u.organisations.length ? `<div><span class="lab">Organisations</span> ${orgText(u)}</div>` : ''}
    </div><span class="gap" style="flex:1"></span>
    ${ctx.keys ? `<div class="grp"><button data-pl="clone" data-id="${esc(id)}" title="Your own copy: same name, device and sites, its own key, you as its admin">Clone</button></div>` : ''}</div>
    ${u.canManage ? '<section class="card mb-6 overflow-hidden" id="plImps"><p class="m-0 p-5 text-sm text-muted">Loading…</p></section>' : ''}
    ${detailsHtml(u, id, net, sites, usedAt, linked)}`);
    const page = location.hash;
    if (u.canManage) watchImpulses(id, page, false);
    keepFresh(page, async () => {
      const [fresh] = await Promise.all([ctx.bgLedger.getUploader(id), load(true)]);
      const el = document.getElementById('plUpStatus');
      if (el && location.hash === page) el.innerHTML = upStatusHtml(fresh);
    });
  }

  /**
   * An uploader's impulses as they arrive (its admins only), newest first, checked every 2 s
   * while the page is open. Background requests, so a page left open doesn't keep the ledger
   * awake. On its page, the latest 5 and a link to them all; on the impulses page, every one
   * in a box that scrolls, a channel filter, and older ones 50 at a time.
   */
  function watchImpulses(id: string, page: string, full: boolean) {
    const KEEP = full ? 2000 : 5;
    let shown: Impulse[] = [];
    let after: string | null = null;
    let first = true;
    let channel = '';
    let olderDone = false;
    const draw = (fresh: Set<string>) => {
      const el = document.getElementById('plImps');
      if (!el) return;
      // Scrolled down to look at older ones: keep them in place as new rows arrive on top.
      const box = el.querySelector<HTMLElement>('.impbox');
      const keep = box && box.scrollTop > 0 ? { top: box.scrollTop, height: box.scrollHeight } : null;
      const channels = [...new Set(shown.map((i) => i.channel))].sort();
      const rows = shown.filter((i) => !channel || i.channel === channel);
      const head = `<div class="flex flex-wrap items-center justify-between gap-3 px-5 pt-5 pb-3">
        ${full ? `<span class="text-sm text-muted">Newest first, as they arrive</span>` : '<h2 class="t-section m-0">Impulses</h2>'}
        <div class="flex items-center gap-2">
          ${full ? `<label class="sr-only" for="plImpCh">Channel</label><select id="plImpCh" class="field h-9 w-auto"><option value="">All channels</option>${channels.map((c) => `<option${c === channel ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select>` : ''}
          <span class="tag bg-success-soft text-success" title="New impulses appear as they arrive"><span class="size-1.5 rounded-full bg-current" aria-hidden="true"></span>Live</span>
          ${full ? '' : `<a href="${esc(page)}/impulses" class="text-sm font-medium no-underline hover:underline">Show all →</a>`}
        </div></div>`;
      const table = rows.length ? `<div class="impbox overflow-auto ${full ? 'max-h-[65vh]' : ''}"><table class="dt dt-sticky min-w-[560px]"><thead><tr><th scope="col">Impulse #</th><th scope="col">Channel</th><th scope="col">Device time</th><th scope="col">Arrived</th><th scope="col">Note</th></tr></thead><tbody>
        ${rows.map((i) => `<tr class="${fresh.has(i.seq) ? 'newimp' : ''}">
          <td class="font-mono text-muted">${i.deviceNumber ?? '–'}</td>
          <td>${isTestImpulse(i) ? `<span class="tag bg-coach-soft text-coach">${esc(i.channel)}</span>` : `<span class="tag bg-track text-ink">${esc(i.channel)}</span>`}</td>
          <td class="font-mono ${isTestImpulse(i) ? 'text-muted' : ''}">${esc(i.deviceTime)}</td>
          <td class="text-muted" title="${esc(new Date(i.receivedAt).toLocaleString())}">${esc(new Date(i.receivedAt).toLocaleTimeString())}</td>
          <td class="text-muted">${esc(i.flags.join(', '))}</td></tr>`).join('')}
        </tbody></table></div>`
        : `<p class="m-0 px-5 pb-5 text-sm text-muted">${shown.length ? 'None on this channel yet.' : 'No impulses yet. Make it fire, or press <b>Send a test impulse</b> in Apturo Uploader.'}</p>`;
      const foot = full && shown.length ? `<div class="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-3">
        <span class="text-sm text-muted">${plural(rows.length, 'impulse')}${channel ? ` on ${esc(channel)}` : ''}</span>
        ${olderDone ? '<span class="text-sm text-muted">That\'s all of them.</span>' : '<button type="button" id="plImpOlder" class="btn btn-secondary h-9">Load older</button>'}</div>` : '';
      el.innerHTML = head + table + foot;
      const now = el.querySelector<HTMLElement>('.impbox');
      if (now && keep) now.scrollTop = keep.top + (now.scrollHeight - keep.height);
    };
    const el = document.getElementById('plImps');
    el?.addEventListener('change', (e) => {
      if ((e.target as HTMLElement).id !== 'plImpCh') return;
      channel = (e.target as HTMLSelectElement).value;
      draw(new Set());
    });
    el?.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLButtonElement>('#plImpOlder');
      if (!b || !shown.length) return;
      b.disabled = true;
      b.textContent = 'Loading…';
      void ledger.uploaderImpulses(id, null, shown.at(-1)!.seq).then((r) => {
        if (location.hash !== page) return;
        if (r.impulses.length < 50) olderDone = true;
        shown = shown.concat([...r.impulses].reverse()).slice(0, KEEP);
        draw(new Set());
      }, (x) => { toast(errText(x)); draw(new Set()); });
    });
    const poll = async () => {
      if (location.hash !== page) return;
      try {
        const r = await ctx.bgLedger.uploaderImpulses(id, after);
        if (location.hash !== page) return;
        after = r.nextAfterSeq ?? after;
        if (r.impulses.length || first) {
          if (first && r.impulses.length < 50) olderDone = true;
          shown = [...r.impulses].reverse().concat(shown).slice(0, KEEP);
          draw(first ? new Set() : new Set(r.impulses.map((i) => i.seq)));
          first = false;
        }
      } catch { /* asleep or offline: try again */ }
      window.setTimeout(() => void poll(), 2000);
    };
    void poll();
  }

  /** All of an uploader's impulses, live, on a page of their own (its admins only). */
  async function showImpulses(id: string) {
    const page = location.hash;
    let u: UploaderWithKeys;
    try { u = await ledger.getUploader(id); } catch (e) {
      ctx.draw(header(crumbs('<a href="#/uploaders">Uploaders</a>') + '<h1>Impulses</h1>') + `<p class="err">${esc(errText(e))}</p>`);
      return;
    }
    if (location.hash !== page) return;
    document.title = `${u.name}: impulses`;
    ctx.draw(header(crumbs(`<a href="#/uploaders">Uploaders</a> › <a href="#/uploaders/${esc(id)}">${esc(u.name)}</a>`) + '<h1>Impulses</h1>')
      + (u.canManage ? '<section class="card overflow-hidden" id="plImps"><p class="m-0 p-5 text-sm text-muted">Loading…</p></section>'
        : `<p class="q">Only ${esc(u.name)}'s admins can see its times.</p>`));
    if (u.canManage) watchImpulses(id, page, true);
  }

  /** An uploader's status lines: online, last impulse, check-in, device, clock, queue, software. */
  function upStatusHtml(u: UploaderWithKeys): string {
    return `<div>${status(u)}</div>
      ${u.status ? `<div class="q">Checked in ${esc(ago(u.status.checkedInAt))}${u.status.deviceConnected === null ? '' : u.status.deviceConnected ? ' · device connected' : ' · <b class="warnt">can\'t reach its device</b>: check the cable and that it\'s on'}${clockText(u) ? ` · clock ${esc(clockText(u))}` : ''}${u.status.queued ? ` · ${plural(u.status.queued, 'impulse')} waiting to send` : ''}${u.status.software ? ` · ${esc(u.status.software)}` : ''}</div>` : ''}`;
  }

  /** The parts of an uploader's page below its status: details, sites, admins, devices and keys. */
  function detailsHtml(u: UploaderWithKeys, id: string, net: boolean, sites: UsedAtSite[], usedAt: UsedAtSite[], linked: Set<string>): string {
    return `${u.canManage ? `
    <h2 class="h2">Details</h2>
    <div class="panel"><form class="form" id="plUpEdit" data-id="${esc(id)}">
      <input name="name" value="${esc(u.name)}" required maxlength="100" aria-label="Name">
      <input name="device" value="${esc(u.device ?? '')}" placeholder="Device" maxlength="200" aria-label="Device">
      <input name="description" value="${esc(u.description ?? '')}" placeholder="Notes" maxlength="500" aria-label="Notes" style="min-width:18em">
      <button class="on">Save</button>
    </form></div>` : readOnly() ? '' : `<p class="q">Only this uploader's admins can change it.${ctx.keys ? ' Clone it to make your own.' : ''}</p>`}
    <h2 class="h2">Used at</h2>
    <div class="panel"><div class="grp">${usedAt.length ? usedAt.map((s) => `<span class="chip">${ctx.siteHref ? `<a href="${esc(ctx.siteHref(s.id))}">${esc(s.name)}</a>` : esc(s.name)}${u.canManage && linked.has(s.id) ? ` <button class="x" data-pl="unlink" data-site="${esc(s.id)}" data-id="${esc(id)}" title="Not used here any more" aria-label="Remove ${esc(s.name)}">×</button>` : ''}</span>`).join('') : '<span class="q">No sites yet.</span>'}</div>
      ${u.canManage ? `<span class="gap" style="flex:1"></span><form class="form" id="plLink" data-id="${esc(id)}"><select name="site" aria-label="Site"><option value="">Add a site…</option>${sites.filter((s) => !linked.has(s.id)).map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}</select><button>Add</button></form>` : ''}</div>
    ${u.canManage && net ? `
    <h2 class="h2">Admins</h2>
    <div class="panel"><div class="grp">${u.admins.map((a) => `<span class="chip">${esc(a.name)} <button class="x" data-pl="rmadmin" data-id="${esc(id)}" data-user="${esc(a.id)}" aria-label="Remove ${esc(a.name)}">×</button></span>`).join('')}</div>
      <span class="gap" style="flex:1"></span><form class="form" id="plAdmin" data-id="${esc(id)}"><input name="email" type="email" placeholder="Their account's email" required aria-label="Email"><button>Add admin</button></form></div>` : ''}
    ${u.canManage && net ? `
    <h2 class="h2">Connect a device</h2>
    <div class="panel"><form class="form" id="plPairTo" data-id="${esc(id)}"><input name="code" class="code" placeholder="Pairing code" required maxlength="20" autocomplete="off" aria-label="Pairing code" style="width:14em"><button>Connect</button></form>
      <span class="q">For a new or replacement computer: start its uploader and type in the code it shows. It gets its own key to this uploader.</span></div>` : ''}
    ${u.canManage ? `
    <h2 class="h2">Keys</h2>
    <table class="evlist"><thead><tr><th>Key</th><th>Made</th><th></th></tr></thead><tbody>
    ${u.keys.map((k) => `<tr><td><code>${esc(k.prefix)}…</code></td><td>${esc(new Date(k.createdAt).toLocaleString())}</td><td>${k.revokedAt ? `<span class="q">revoked ${esc(ago(k.revokedAt))}</span>` : `<button data-pl="revoke" data-id="${esc(id)}" data-key="${esc(k.id)}">Revoke</button>`}</td></tr>`).join('')}
    </tbody></table>${ctx.keys ? `<div class="grp" style="margin-top:8px"><button data-pl="newkey" data-id="${esc(id)}">New key</button></div>` : ''}` : ''}`;
  }

  // ---------- what people do ----------
  const run = (p: Promise<unknown>, done: string, then: () => void) => void p.then(() => { if (done) toast(done); then(); }, (x) => toast(errText(x)));
  const again = () => ctx.redraw();

  document.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-pl]');
    if (!t) return;
    const id = t.dataset.id ?? '';
    switch (t.dataset.pl) {
      case 'copykey': if (newKey) void copy(newKey.key.key, 'the key'); return;
      case 'identify': startIdentify(); return;
      case 'identifyStop': identifying?.(); identifying = null; identified.clear(); renderUploaders(header(crumbs('') + '<h1>Uploaders</h1>')); return;
      case 'keyForm': keyForm = true; renderUploaders(header(crumbs('') + '<h1>Uploaders</h1>')); return;
      case 'hidekey': newKey = null; again(); return;
      case 'clone':
        void ledger.cloneUploader(id).then((r) => { newKey = { name: r.uploader.name, key: r.key }; location.hash = `#/uploaders/${r.uploader.id}`; }, (x) => toast(errText(x)));
        return;
      case 'newkey':
        void ledger.createKey(id).then((k) => { newKey = { name: allUploaders.find((u) => u.id === id)?.name ?? 'this uploader', key: k }; again(); }, (x) => toast(errText(x)));
        return;
      case 'revoke':
        ask('Revoke this key?', '<p>An uploader using it can no longer send times. Make a new key first if it\'s still in use.</p>', 'Revoke', () => run(ledger.revokeKey(id, t.dataset.key!), 'Key revoked', again));
        return;
      case 'clearmissed':
        void ledger.clearMissed(id, ctx.actor() ?? undefined).then((u) => {
          toast('Missed impulses cleared. Any new gaps will still show.');
          if (!ctx.onChanged?.(u)) again();
        }, (x) => toast(errText(x)));
        return;
      case 'rmadmin': run(ledger.removeUploaderAdmin(id, t.dataset.user!), 'Admin removed', again); return;
      case 'unlink': run(ctx.useAt(t.dataset.site!, id, false), '', again); return;
    }
  });

  document.addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.id !== 'plUpSearch') return;
    upFilter = t.value;
    const el = document.getElementById('plUpList');
    if (el) el.innerHTML = upListHtml(upList());
  });

  document.addEventListener('submit', (e) => {
    const f = e.target as HTMLFormElement;
    const data = new FormData(f);
    const str = (k: string) => String(data.get(k) ?? '').trim();
    const opt = (k: string) => str(k) || null;
    switch (f.id) {
      case 'plUpNew':
        e.preventDefault();
        void ledger.createUploader({ name: str('name'), device: opt('device') })
          .then((r) => { newKey = { name: r.uploader.name, key: r.key }; location.hash = `#/uploaders/${r.uploader.id}`; }, (x) => toast(errText(x)));
        return;
      case 'plPair':
        e.preventDefault();
        void ledger.claimPairing({ code: str('code'), ...(str('name') ? { name: str('name') } : {}) })
          .then((u) => { pairCode = ''; toast(`${u.name} added. It starts sending times in a few seconds.`); location.hash = `#/uploaders/${u.id}`; }, (x) => toast(errText(x)));
        return;
      case 'plPairTo':
        e.preventDefault();
        run(ledger.claimPairing({ code: str('code'), uploaderId: f.dataset.id! }), 'Connected. It has its own key to this uploader.', () => void showUploader(f.dataset.id!));
        return;
      case 'plUpEdit':
        e.preventDefault();
        run(ledger.updateUploader(f.dataset.id!, { name: str('name'), device: opt('device'), description: opt('description') }), 'Saved', () => void showUploader(f.dataset.id!));
        return;
      case 'plAdmin':
        e.preventDefault();
        run(ledger.addUploaderAdmin(f.dataset.id!, str('email')), 'Admin added', () => void showUploader(f.dataset.id!));
        return;
      case 'plLink':
        e.preventDefault();
        if (str('site')) run(ctx.useAt(str('site'), f.dataset.id!, true), '', () => void showUploader(f.dataset.id!));
        return;
    }
  });

  /** Show the page for this address, if it's one of these. */
  function route(hash: string): boolean {
    let m: RegExpExecArray | null;
    identifying?.(); identifying = null; identified.clear();
    if (hash === '#/uploaders') { void showUploaders(); return true; }
    // The link an uploader prints with its pairing code.
    if ((m = /^#\/pair\/([A-Za-z0-9-]{4,20})$/.exec(hash))) { pairCode = m[1]!.toUpperCase(); location.replace('#/uploaders'); return true; }
    if ((m = /^#\/uploaders\/([0-9a-f-]{36})$/.exec(hash))) { void showUploader(m[1]!); return true; }
    if ((m = /^#\/uploaders\/([0-9a-f-]{36})\/impulses$/.exec(hash))) { void showImpulses(m[1]!); return true; }
    return false;
  }

  return { route };
}
