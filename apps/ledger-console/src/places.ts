/**
 * Organisations (tags for finding a club's uploaders; network mode), pairing links, and the
 * Uploaders and Sites pages, which are in packages/uploader-pages: the slalom app draws them too.
 */
import type { User } from '@apturo-timing/auth/api';
import type { LedgerClient, UploaderWithKeys } from '@apturo-timing/ledger-client';
import {
  type ConsoleClient, type LiveUploader, type Organisation, type SiteConfig, type SiteDetail, todayIn,
} from '@apturo-timing/race-sheet';
import { initSitePages, initUploaderPages, plural, statusHtml } from '@apturo-timing/uploader-pages';

export interface PlacesContext {
  $: <T extends HTMLElement = HTMLElement>(s: string) => T;
  esc: (s: unknown) => string;
  toast: (msg: string) => void;
  errText: (e: unknown) => string;
  ask: (title: string, html: string, okLabel: string, ok: () => void) => void;
  copy: (text: string, label: string) => Promise<void>;
  header: (crumbs: string) => string;
  api: ConsoleClient;
  ledger: LedgerClient;
  /** The same, for refreshes nobody asked for (they don't count as someone using the ledger). */
  bgApi: ConsoleClient;
  bgLedger: LedgerClient;
  me: () => User | null;
  mode: () => 'local' | 'network';
  /** Local mode: the name the person typed (changes are recorded against it). */
  actor: () => string | null;
  /** Connected apps people can open (the slalom app), for going back to after pairing. */
  apps: () => Promise<{ name: string; url: string }[]>;
  /** After clearing an uploader's missed impulses somewhere that keeps its own copy (the ready check). */
  onUploaderChanged?: (u: UploaderWithKeys) => boolean;
}

export function initPlaces(ctx: PlacesContext) {
  const { $, esc, toast, errText, ask, copy, header, api, ledger } = ctx;
  let allUploaders: UploaderWithKeys[] = [];
  let live: LiveUploader[] = [];
  let orgs: Organisation[] = [];
  let orgFilter = '';

  const nav = (here: string) => `<p class="crumbs"><a href="#/">Dashboard</a>${here}</p>`;
  const status = (u: UploaderWithKeys) => statusHtml(u, esc, live.find((x) => x.uploaderId === u.id), true);
  async function load(background = false) {
    const [a, l] = background ? [ctx.bgApi, ctx.bgLedger] : [api, ledger];
    [allUploaders, live, orgs] = await Promise.all([
      l.listUploaders(), a.liveUploaders().catch(() => [] as LiveUploader[]),
      ctx.mode() === 'network' ? a.organisations().catch(() => [] as Organisation[]) : Promise.resolve([] as Organisation[]),
    ]);
  }
  // ---------- organisations (network mode) ----------
  async function showOrganisations() {
    document.title = 'Organisations';
    const head = header(nav('') + '<h1>Organisations</h1>');
    try { orgs = await api.organisations(); } catch (e) { $('#app').innerHTML = head + `<p class="err">${esc(errText(e))}</p>`; return; }
    const f = orgFilter.toLowerCase();
    const mine = orgs.filter((o) => o.mine);
    const list = orgs.filter((o) => !f || o.name.toLowerCase().includes(f));
    const joinBtn = (o: Organisation) => o.mine ? `<button data-pl="orgLeave" data-org="${esc(o.id)}">Leave</button>` : `<button data-pl="orgJoin" data-org="${esc(o.id)}">Tag me in</button>`;
    $('#app').innerHTML = head + `
    <p class="lead">Organisations are tags for finding things, such as a club's uploaders. Tag yourself into your club, and its uploaders come up first when you choose one. They give nobody access to anything.</p>
    <div class="panel"><span class="lab">You're in</span>${mine.length ? mine.map((o) => `<span class="chip"><a href="#/organisations/${esc(o.id)}">${esc(o.name)}</a> <button class="x" data-pl="orgLeave" data-org="${esc(o.id)}" aria-label="Leave ${esc(o.name)}">×</button></span>`).join('') : '<span class="q">none yet</span>'}</div>
    <div class="panel"><form class="form" id="plOrgNew">
      <span class="lab">Create an organisation</span>
      <input name="name" placeholder="e.g. Wellington Canoe Club" required minlength="2" maxlength="80" aria-label="Organisation name">
      <button class="on">Create</button><span class="q">Search first: if it's already here, tag yourself in instead.</span>
    </form></div>
    <div class="panel"><input id="plOrgSearch" class="search" type="search" placeholder="Search organisations" value="${esc(orgFilter)}" aria-label="Search organisations"></div>
    ${list.length ? `<table class="evlist"><thead><tr><th>Organisation</th><th>People</th><th>Uploaders</th><th>Created by</th><th></th></tr></thead><tbody>
    ${list.map((o) => `<tr><td><a href="#/organisations/${esc(o.id)}">${esc(o.name)}</a>${o.mine ? ' <span class="pill">you</span>' : ''}</td><td>${o.memberCount}</td><td>${o.uploaderCount}</td><td>${esc(o.createdBy ?? '')}</td><td>${joinBtn(o)}</td></tr>`).join('')}
    </tbody></table>` : `<div class="evlist empty">${orgs.length ? 'No organisations match. Create it above.' : 'No organisations yet. Create one above.'}</div>`}`;
  }

  async function showOrganisation(id: string) {
    const head = (t: string) => header(nav(' › <a href="#/organisations">Organisations</a>') + `<h1>${esc(t)}</h1>`);
    let d;
    try { [d] = await Promise.all([api.organisation(id), load()]); } catch (e) { $('#app').innerHTML = head('Organisation') + `<p class="err">${esc(errText(e))}</p>`; return; }
    const o = d.organisation;
    document.title = o.name;
    const op = ctx.me()?.role === 'admin';
    const ups = d.uploaderIds.map((uid) => allUploaders.find((u) => u.id === uid)).filter((u) => !!u);
    $('#app').innerHTML = head(o.name) + `
    <div class="panel"><div class="grp"><span class="q">Created by ${esc(o.createdBy ?? 'someone who has left')}</span></div><span class="gap" style="flex:1"></span>
      <div class="grp">${o.mine ? `<button data-pl="orgLeave" data-org="${esc(o.id)}">Leave</button>` : `<button class="on" data-pl="orgJoin" data-org="${esc(o.id)}">Tag me in</button>`}</div></div>
    ${o.canRename ? `<div class="panel"><form class="form" id="plOrgRename" data-org="${esc(o.id)}"><span class="lab">Name</span><input name="name" value="${esc(o.name)}" required minlength="2" maxlength="80" aria-label="Name"><button>Rename</button>
      <span class="q">${op ? 'As an operator you can rename any organisation.' : 'Only you, as its creator, can rename it.'}</span></form></div>` : ''}
    <h2 class="h2">People</h2>
    <div class="panel"><div class="grp">${d.members.map((m) => `<span class="chip" style="padding-right:10px">${esc(m.name)}</span>`).join('') || '<span class="q">Nobody yet.</span>'}</div></div>
    <h2 class="h2">Uploaders</h2>
    <p class="q">Uploaders looked after by people in this organisation.</p>
    ${ups.length ? `<table class="evlist"><tbody>${ups.map((u) => `<tr><td><a href="#/uploaders/${esc(u.id)}">${esc(u.name)}</a></td><td>${esc(u.device ?? '')}</td><td>${status(u)}</td></tr>`).join('')}</tbody></table>` : '<p class="q">None yet.</p>'}
    ${op ? `<h2 class="h2">Operators</h2>
    <div class="panel">${orgs.some((x) => x.id !== o.id) ? `<form class="form" id="plOrgMerge" data-org="${esc(o.id)}"><span class="lab">Merge into</span><select name="into" aria-label="Merge into">${orgs.filter((x) => x.id !== o.id).map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}</select><button>Merge</button>
      <span class="q">Everyone in ${esc(o.name)} is tagged into the other one, and ${esc(o.name)} goes.</span></form>` : ''}
      <span class="gap" style="flex:1"></span><button data-pl="orgDelete" data-org="${esc(o.id)}">Delete</button></div>` : ''}`;
  }

  // ---------- events ----------
  const run = (p: Promise<unknown>, done: string, then: () => void) => void p.then(() => { if (done) toast(done); then(); }, (x) => toast(errText(x)));

  document.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-pl]');
    if (!t) return;
    const a = t.dataset.pl!;
    const again = () => void route(location.hash);
    switch (a) {
      case 'orgJoin': run(api.joinOrganisation(t.dataset.org!), 'Tagged in', again); return;
      case 'orgLeave': run(api.leaveOrganisation(t.dataset.org!), 'Left', again); return;
      case 'orgDelete': {
        const o = orgs.find((x) => x.id === t.dataset.org);
        ask(`Delete ${o?.name ?? 'this organisation'}?`, '<p>Everyone is untagged from it. Nothing else changes: organisations give no access to anything.</p>', 'Delete',
          () => run(api.deleteOrganisation(t.dataset.org!), 'Deleted', () => { location.hash = '#/organisations'; }));
        return;
      }
    }
  });

  document.addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.id === 'plOrgSearch') { orgFilter = t.value; void showOrganisations().then(() => refocus('#plOrgSearch')); return; }
  });

  function refocus(sel: string) {
    const el = document.querySelector<HTMLInputElement>(sel);
    if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  }

  document.addEventListener('submit', (e) => {
    const f = e.target as HTMLFormElement;
    const data = new FormData(f);
    const str = (k: string) => String(data.get(k) ?? '').trim();
    switch (f.id) {
      case 'plPairLink':
        e.preventDefault();
        void ledger.claimPairing({ code: str('code'), ...(str('name') ? { name: str('name') } : {}) }).then(showPaired, (x) => toast(errText(x)));
        return;
      case 'plOrgNew':
        e.preventDefault();
        void api.createOrganisation(str('name')).then((o) => { location.hash = `#/organisations/${o.id}`; }, (x) => toast(errText(x)));
        return;
      case 'plOrgRename':
        e.preventDefault();
        run(api.renameOrganisation(f.dataset.org!, str('name')), 'Renamed', () => void showOrganisation(f.dataset.org!));
        return;
      case 'plOrgMerge': {
        e.preventDefault();
        const into = str('into');
        if (!into) return;
        const from = orgs.find((x) => x.id === f.dataset.org)?.name, to = orgs.find((x) => x.id === into)?.name;
        ask(`Merge ${from} into ${to}?`, `<p>Everyone in ${esc(from)} is tagged into ${esc(to)}, and ${esc(from)} is deleted. This can't be undone.</p>`, 'Merge',
          () => run(api.mergeOrganisation(f.dataset.org!, into), 'Merged', () => { location.hash = `#/organisations/${into}`; }));
        return;
      }
    }
  });

  /**
   * A pairing link from an uploader (network mode): only the code and a name, with no menu, since
   * whoever follows it may be setting up a race in another app. Then where to go next.
   */
  function showPair(code: string) {
    document.title = 'Add an uploader';
    $('#app').innerHTML = `<div class="gate"><h1>Add an uploader</h1><form id="plPairLink" class="panel gatef">
      <p>Add the uploader showing this code to your account. You look after it from then on.</p>
      <label class="lab" for="plPairCode">Pairing code</label><input id="plPairCode" name="code" class="code" value="${esc(code.toUpperCase())}" required maxlength="20" autocomplete="off">
      <label class="lab" for="plPairName">Name (optional)</label><input id="plPairName" name="name" maxlength="100" placeholder="e.g. Mangahao finish">
      <p class="q">Leave the name empty to keep the one the uploader has.</p>
      <div class="grp"><button class="on">Add</button></div></form></div>`;
  }

  async function showPaired(u: UploaderWithKeys) {
    const apps = await ctx.apps();
    const here = `#/uploaders/${esc(u.id)}`;
    $('#app').innerHTML = `<div class="gate"><h1>${esc(u.name)} added</h1><div class="panel gatef">
      <p>It starts sending times in a few seconds.</p>
      ${apps.length ? '<p class="q">Running a canoe slalom race? Set it up in the slalom app: this uploader is there too.</p>' : ''}
      <div class="grp">${apps.map((a) => `<a class="btn btn-primary" href="${esc(a.url)}">Open ${esc(a.name)}</a>`).join('')}<a class="btn btn-secondary" href="${here}">${apps.length ? 'Carry on in the ledger' : 'See the uploader'}</a></div></div></div>`;
  }

  /** The Uploaders pages, shared with the slalom app. */
  const uploaderPages = initUploaderPages({
    draw: (html) => { $('#app').innerHTML = html; }, header, home: '<a href="#/">Dashboard</a>', toast, errText, ask, copy, ledger, bgLedger: ctx.bgLedger,
    mode: ctx.mode, mine: (u) => ctx.mode() === 'local' || u.admins.some((a) => a.id === ctx.me()?.id), actor: ctx.actor, keys: true,
    live: (bg) => (bg ? ctx.bgApi : api).liveUploaders(),
    myOrganisations: async (bg) => (ctx.mode() === 'network' ? (await (bg ? ctx.bgApi : api).organisations()).filter((o) => o.mine).map((o) => o.id) : []),
    sites: () => api.sites(), useAt: (siteId, id, used) => (used ? api.linkUploader(siteId, id) : api.unlinkUploader(siteId, id)),
    siteHref: (id) => `#/sites/${id}`, organisationHref: (id) => `#/organisations/${id}`,
    onChanged: ctx.onUploaderChanged, redraw: () => void route(location.hash),
  });

  const field = (label: string, html: string) => `<label class="lab" style="display:block;margin:10px 0 4px">${label}</label>${html}`;
  function newEventDlg(d: SiteDetail, c: SiteConfig) {
    ask(`New event at ${d.site.name}`, `<p class="q">It starts with its own copy of <b>${esc(c.name)}</b>: ${plural(c.columns.length, 'column')}, ${plural(c.uploaderIds.length, 'uploader')}.</p>
      ${field('Name', `<input id="plEvName" value="${esc(d.site.name)} club race" maxlength="120" style="width:100%">`)}${field('Date', `<input id="plEvDate" type="date" value="${todayIn(d.site.timeZone)}">`)}`, 'Create', () => {
      const name = $<HTMLInputElement>('#plEvName').value.trim() || `${d.site.name} race`;
      void api.create({ name, date: $<HTMLInputElement>('#plEvDate').value || undefined, siteId: d.site.id, configId: c.id })
        .then((r) => { location.hash = `#/events/${r.event.id}`; }, (x) => toast(errText(x)));
    });
  }

  /** The Sites pages, shared with the slalom app. */
  const sitePages = initSitePages({
    draw: (html) => { $('#app').innerHTML = html; }, header, home: '<a href="#/">Dashboard</a>', toast, errText, ask: (title, html, ok, go) => ask(title, html, ok || 'Close', go), api, ledger,
    mine: (u) => u.admins.some((a) => a.id === ctx.me()?.id), raceSheet: true,
    live: () => api.liveUploaders(),
    myOrganisations: async () => (ctx.mode() === 'network' ? (await api.organisations()).filter((o) => o.mine).map((o) => o.id) : []),
    startEvent: newEventDlg,
    events: { list: () => api.list(), setup: async (id, name) => ({ fromEvent: id, name }) },
  });

  /** Show the page for this address, if it's one of ours. */
  function route(hash: string): boolean {
    let m: RegExpExecArray | null;
    if (uploaderPages.route(hash) || sitePages.route(hash)) return true;
    if (ctx.mode() === 'network' && hash === '#/organisations') { void showOrganisations(); return true; }
    if (ctx.mode() === 'network' && (m = /^#\/organisations\/([0-9a-f-]{36})$/.exec(hash))) { void showOrganisation(m[1]!); return true; }
    return false;
  }

  return { route, showPair };
}
