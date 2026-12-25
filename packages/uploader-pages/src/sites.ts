/**
 * The Sites pages: the list, a site's page (its details, its saved setups and the uploaders used
 * there) and the editor for a setup. The ledger console and the slalom app both draw them, each
 * giving what differs in the context. The ledger calls a saved setup a configuration and its time
 * columns columns; the slalom app says setup and timing point, as everywhere else in it.
 */
import type { LedgerClient, UploaderWithKeys } from '@apturo-timing/ledger-client';
import type { Column, ConfigContent, ConsoleClient, CreateConfigRequest, Role, SiteConfig, SiteDetail, SiteSummary } from '@apturo-timing/race-sheet';
import { ago, likelyFirst, type LiveOn, plural, statusHtml } from './status.js';

/** The part of the ledger's console API these pages use. */
export type SitesApi = Pick<ConsoleClient, 'sites' | 'createSite' | 'site' | 'updateSite' | 'createConfig' | 'saveConfig' | 'configVersions' | 'restoreConfig' | 'deleteConfig'>;

export interface SitePagesContext {
  /** Show a page. */
  draw(html: string): void;
  /** A page's heading, from its breadcrumb and title. */
  header(html: string): string;
  /** The link breadcrumbs start from, if any. */
  home: string;
  toast(msg: string): void;
  errText(e: unknown): string;
  /** A dialog. With okLabel '' it only shows something. */
  ask(title: string, html: string, okLabel: string, ok: () => void): void;
  api: SitesApi;
  ledger: LedgerClient;
  /** Whether an uploader is one of this person's. */
  mine(u: UploaderWithKeys): boolean;
  /** The ledger's race sheet has more to a column (hidden or ignored ones), and its own words for things. */
  raceSheet: boolean;
  live?(): Promise<LiveOn[]>;
  /** The person's organisations, whose uploaders come up sooner. */
  myOrganisations?(): Promise<string[]>;
  /** Make a new event (or race) from a setup. */
  startEvent(site: SiteDetail, setup: SiteConfig): void;
  /** Making a setup from one of the person's events (or races). */
  events: {
    list(): Promise<{ id: string; name: string; date: string | null }[]>;
    setup(eventId: string, name: string): Promise<CreateConfigRequest>;
  };
  /** Sites can only be looked at just now: why, and what to do about it (HTML). Null when they can be changed. */
  readOnly?(): string | null;
}

const ROLES: Role[] = ['start', 'split', 'finish', 'ignored'];
const ROLE_TEXT: Record<Role, string> = { start: 'Start', split: 'Split', finish: 'Finish', ignored: 'Ignored' };
const KIND_TEXT = ['main', 'backup', 'manual'];

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);

export interface TimingPoint { name: string; role: 'start' | 'split' | 'finish'; channels: { uploaderId: string; channel: string }[] }

/** A race's timing points as a setup to save at a site. */
export function setupFromPoints(name: string, points: TimingPoint[]): ConfigContent {
  return {
    name, uploaderIds: [...new Set(points.flatMap((p) => p.channels.map((c) => c.uploaderId)))],
    columns: points.map((p) => ({ id: crypto.randomUUID(), name: p.name.slice(0, 40), role: p.role, channels: p.channels.map((c) => ({ uploaderId: c.uploaderId, channel: c.channel })), hidden: false })),
  };
}

export function initSitePages(ctx: SitePagesContext) {
  const { toast, errText, ask, api } = ctx;
  const W = ctx.raceSheet
    ? { setup: 'configuration', point: 'column', event: 'event', maxChannels: 8 }
    : { setup: 'setup', point: 'timing point', event: 'race', maxChannels: 3 };
  let siteFilter = '';
  let site: SiteDetail | null = null;
  let allUploaders: UploaderWithKeys[] = [];
  let live: LiveOn[] = [];
  let myOrgs: string[] = [];
  let draft: { siteId: string; configId: string | null; name: string; uploaderIds: string[]; columns: Column[]; filter: string } | null = null;
  let siteEditing = false;

  const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector(s) as T;
  const crumbs = (...links: string[]) => { const c = [ctx.home, ...links].filter(Boolean).join(' › '); return c ? `<p class="crumbs">${c}</p>` : ''; };
  const readOnly = () => ctx.readOnly?.() ?? null;
  const notice = () => { const r = readOnly(); return r ? `<div class="banner">${r}</div>` : ''; };
  const upName = (id: string) => allUploaders.find((u) => u.id === id)?.name ?? id.slice(0, 8);
  const status = (u: UploaderWithKeys, clear = true) => statusHtml(u, esc, live.find((x) => x.uploaderId === u.id), clear);
  const at = (id: string) => location.hash === `#/sites/${id}`;

  async function load() {
    [allUploaders, live, myOrgs] = await Promise.all([
      ctx.ledger.listUploaders(), ctx.live?.().catch(() => [] as LiveOn[]) ?? [], ctx.myOrganisations?.().catch(() => [] as string[]) ?? [],
    ]);
  }

  // ---------- the list ----------
  let sites: SiteSummary[] = [];
  async function showSites() {
    document.title = 'Sites';
    const head = ctx.header(crumbs() + '<h1>Sites</h1>');
    try { sites = await api.sites(); } catch (e) { ctx.draw(head + `<p class="err">${esc(errText(e))}</p>`); return; }
    if (location.hash !== '#/sites') return;
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    ctx.draw(head + `
    <p class="lead">A site is a place where ${W.event}s are held. Its ${W.setup}s hold the uploaders and ${ctx.raceSheet ? 'race-sheet columns' : 'timing points'}, so a new ${W.event} there is ready to go.</p>
    ${notice()}
    ${readOnly() ? '' : `<div class="panel"><form class="form" id="plSiteNew">
      <span class="lab">Add a site</span>
      <input name="name" placeholder="Name, e.g. Mangahao" required maxlength="80" aria-label="Site name">
      <input name="location" placeholder="Where (optional)" maxlength="200" aria-label="Location">
      <input name="timeZone" value="${esc(tz)}" maxlength="60" aria-label="Time zone" title="Time zone">
      <button class="on">Add</button>
    </form></div>`}
    <div class="panel"><input id="plSiteSearch" class="search" type="search" placeholder="Search sites" value="${esc(siteFilter)}" aria-label="Search sites"></div>
    <div id="plSiteList">${listHtml()}</div>`);
  }

  function listHtml(): string {
    const f = siteFilter.toLowerCase();
    const list = [...sites].sort((a, b) => Number(b.youRaced) - Number(a.youRaced) || a.name.localeCompare(b.name))
      .filter((s) => !f || `${s.name} ${s.location ?? ''}`.toLowerCase().includes(f));
    return list.length ? `<table class="evlist"><thead><tr><th>Site</th><th>Where</th><th>${cap(W.setup)}s</th><th>Uploaders</th></tr></thead><tbody>
    ${list.map((s) => `<tr><td><a href="#/sites/${esc(s.id)}">${esc(s.name)}</a>${s.youRaced ? ' <span class="pill">you raced here</span>' : ''}</td><td>${esc(s.location ?? '')}</td><td>${esc(s.configs.map((c) => c.name).join(', ') || '–')}</td><td>${plural(s.uploaderCount, 'uploader')}</td></tr>`).join('')}
    </tbody></table>` : `<div class="evlist empty">${sites.length ? 'No sites match.' : `No sites yet.${readOnly() ? '' : ' Add one above.'}`}</div>`;
  }

  // ---------- a site ----------
  async function showSite(id: string) {
    const head = (t: string) => ctx.header(crumbs('<a href="#/sites">Sites</a>') + `<h1>${esc(t)}</h1>`);
    let d: SiteDetail;
    try { [d] = await Promise.all([api.site(id), load()]); } catch (e) { if (at(id)) ctx.draw(head('Site') + `<p class="err">${esc(errText(e))}</p>`); return; }
    if (!at(id)) return;
    site = d;
    const s = d.site;
    document.title = s.name;
    const look = !!readOnly();
    const dis = d.canEditConfigs ? '' : ' disabled title="The site has a race on"';
    ctx.draw(head(s.name) + `${notice()}
    ${d.busy ? `<div class="banner"><b>${esc(s.name)} has a race on</b>&nbsp;(${esc(d.busy.name)}${d.busy.lead ? `, run by ${esc(d.busy.lead)}` : ''}).&nbsp;${d.canEditConfigs ? `You're on it, so you can still change the ${W.setup}s.` : `Its ${W.setup}s can be changed again when it finishes.`}</div>` : ''}
    ${siteEditing && !look ? `<div class="panel"><form class="form" id="plSiteEdit" data-id="${esc(id)}">
      <input name="name" value="${esc(s.name)}" required maxlength="80" aria-label="Name">
      <input name="location" value="${esc(s.location ?? '')}" placeholder="Where" maxlength="200" aria-label="Location">
      <input name="timeZone" value="${esc(s.timeZone ?? '')}" placeholder="Time zone" maxlength="60" aria-label="Time zone">
      <input name="notes" value="${esc(s.notes ?? '')}" placeholder="Notes" maxlength="2000" aria-label="Notes" style="min-width:18em">
      <button class="on">Save</button><button type="button" data-pl="siteEditCancel">Cancel</button></form></div>`
    : `<div class="panel"><div class="grp" style="flex-direction:column;align-items:flex-start;gap:4px">
      ${s.location ? `<div>${esc(s.location)}</div>` : ''}${s.timeZone ? `<div class="q">${esc(s.timeZone)}</div>` : ''}${s.notes ? `<div class="q">${esc(s.notes)}</div>` : ''}
      </div><span class="gap" style="flex:1"></span>${look ? '' : '<button data-pl="siteEdit">Edit details</button>'}</div>`}
    <h2 class="h2">${cap(W.setup)}s</h2>
    ${d.configs.length ? d.configs.map((c) => configCard(c, dis, look)).join('') : `<p class="q">No ${W.setup}s yet.${look ? '' : ` Make one below; then a new ${W.event} here can start from it.`}</p>`}
    ${look ? '' : `<div class="panel"><span class="lab">New ${W.setup}</span>
      <button data-pl="cfgBlank"${dis}>Start from scratch</button><button data-pl="cfgFromEvent"${dis}>From one of your ${W.event}s</button><button data-pl="cfgCopyIn"${dis}>Copy from another site</button></div>`}
    <h2 class="h2">Uploaders used here</h2>
    ${d.uploaderIds.length ? `<table class="evlist"><tbody>${d.uploaderIds.map((uid) => { const u = allUploaders.find((x) => x.id === uid); return u ? `<tr><td><a href="#/uploaders/${esc(u.id)}">${esc(u.name)}</a></td><td>${esc(u.device ?? '')}</td><td>${status(u)}</td></tr>` : ''; }).join('')}</tbody></table>`
      : `<p class="q">None yet. An uploader's admins can add this site on the uploader's page, and uploaders in a ${W.setup} count too.</p>`}`);
  }

  function configCard(c: SiteConfig, dis: string, look: boolean): string {
    const id = `data-cfg="${esc(c.id)}"`;
    return `<div class="cfg"><div class="cfghead"><div><b class="cfgname">${esc(c.name)}</b> <span class="q">version ${c.version}${c.updatedAt ? ` · changed by ${esc(c.updatedBy)}, ${esc(ago(c.updatedAt))}` : ''}</span></div>
      <div class="grp"><button class="on" data-pl="newEvent" ${id}>New ${W.event} with this</button>${look ? '' : `<button data-pl="cfgEdit" ${id}${dis}>Edit</button><button data-pl="cfgHistory" ${id}>History</button><button data-pl="cfgCopyOut" ${id}>Copy to another site</button><button data-pl="cfgDelete" ${id}${dis}>Delete</button>`}</div></div>
      <p class="q" style="margin:4px 0">Uploaders: ${c.uploaderIds.map((u) => esc(upName(u))).join(', ') || 'none'}</p>
      ${columnsTable(c.columns)}</div>`;
  }

  function columnsTable(cols: Column[]): string {
    if (!cols.length) return `<p class="q">No ${W.point}s.</p>`;
    return `<table class="evlist cols"><thead><tr><th>${cap(W.point)}</th><th>Role</th><th>Channels, in priority order</th></tr></thead><tbody>
      ${cols.map((c) => `<tr${c.hidden && ctx.raceSheet ? ' class="q"' : ''}><td>${esc(c.name)}${c.hidden && ctx.raceSheet ? ' (hidden)' : ''}</td><td>${ROLE_TEXT[c.role]}</td><td>${c.channels.map((h, i) => `<span class="chip k${Math.min(i, 2)}" title="${KIND_TEXT[Math.min(i, 2)]}">${esc(upName(h.uploaderId))} ${esc(h.channel)}</span>`).join(' › ') || '–'}</td></tr>`).join('')}
    </tbody></table>`;
  }

  // ---------- the editor ----------
  function startDraft(siteId: string, c: SiteConfig | null) {
    draft = c
      ? { siteId, configId: c.id, name: c.name, uploaderIds: [...c.uploaderIds], columns: structuredClone(c.columns), filter: '' }
      : { siteId, configId: null, name: '', uploaderIds: [], columns: [], filter: '' };
    renderEditor();
  }

  function renderEditor() {
    const d = draft!;
    document.title = cap(W.setup);
    // No Clear beside an uploader here: it redraws the page, and what's been changed would go.
    const ups = likelyFirst(allUploaders, null, { chosen: d.uploaderIds, site: site?.uploaderIds ?? [], orgs: myOrgs, mine: ctx.mine });
    const f = d.filter.toLowerCase();
    const shown = ups.filter((u) => d.uploaderIds.includes(u.id) || !f || `${u.name} ${u.device ?? ''} ${u.organisations.map((o) => o.name).join(' ')}`.toLowerCase().includes(f)).slice(0, f ? 50 : 12);
    const chosen = d.uploaderIds.map((id) => allUploaders.find((u) => u.id === id)).filter((u) => !!u);
    // An ignored column stays as it is when a race sheet made it; the slalom app doesn't offer it for new ones.
    const roles = (c: Column) => ROLES.filter((r) => ctx.raceSheet || r !== 'ignored' || c.role === r);
    ctx.draw(ctx.header(crumbs('<a href="#/sites">Sites</a>', `<a href="#/sites/${esc(d.siteId)}" data-pl="edCancel">${esc(site?.site.name ?? 'Site')}</a>`) + `<h1>${d.configId ? 'Edit' : 'New'} ${W.setup}</h1>`) + `
    <div class="panel"><span class="lab">Name</span><input data-ed="name" value="${esc(d.name)}" placeholder="e.g. Wired shed" maxlength="80" aria-label="${cap(W.setup)} name" style="min-width:16em"></div>
    <h2 class="h2">Uploaders</h2>
    <div class="panel" style="flex-direction:column;align-items:stretch">
      <input data-ed="filter" class="search" type="search" placeholder="Find another uploader" value="${esc(d.filter)}" aria-label="Find an uploader">
      <div class="srcs">${shown.map((u) => `<label><input type="checkbox" data-ed="up" value="${esc(u.id)}"${d.uploaderIds.includes(u.id) ? ' checked' : ''}> <b>${esc(u.name)}</b> <span class="q">${esc(u.device ?? '')}</span> ${status(u, false)}</label>`).join('') || '<span class="q">No uploaders match.</span>'}</div>
    </div>
    <h2 class="h2">${cap(W.point)}s</h2>
    <p class="q">Each ${W.point} takes its time from its channels in priority order: main, then backup, then manual. Impulses within a second count as one crossing.</p>
    <table class="evlist edcols"><thead><tr><th>${cap(W.point)}</th><th>Role</th><th>Channels</th>${ctx.raceSheet ? '<th>Hidden</th>' : ''}<th></th></tr></thead><tbody>
    ${d.columns.map((c, i) => `<tr>
      <td><input data-ed="cname" data-i="${i}" value="${esc(c.name)}" maxlength="40" aria-label="${cap(W.point)} name"></td>
      <td><select data-ed="role" data-i="${i}" aria-label="Role">${roles(c).map((r) => `<option value="${r}"${c.role === r ? ' selected' : ''}>${ROLE_TEXT[r]}</option>`).join('')}</select></td>
      <td>${c.channels.map((h, j) => `<span class="chip k${Math.min(j, 2)}" title="${KIND_TEXT[Math.min(j, 2)]}">${esc(upName(h.uploaderId))} ${esc(h.channel)} <button class="x" data-pl="chRm" data-i="${i}" data-j="${j}" aria-label="Remove channel">×</button></span>`).join(' › ')}
        ${c.channels.length >= W.maxChannels ? '' : chosen.length ? `<span class="chadd"><select data-ch-up="${i}" aria-label="Uploader">${chosen.map((u) => `<option value="${esc(u.id)}">${esc(u.name)}</option>`).join('')}</select><input data-ch-name="${i}" placeholder="C0" size="4" aria-label="Channel" autocomplete="off" title="A channel, e.g. C0 or just 0; Enter adds it"><button data-pl="chAdd" data-i="${i}">Add</button></span>` : '<span class="q">Choose an uploader first</span>'}</td>
      ${ctx.raceSheet ? `<td><input type="checkbox" data-ed="hidden" data-i="${i}"${c.hidden ? ' checked' : ''} aria-label="Hidden"></td>` : ''}
      <td class="acts"><button data-pl="colUp" data-i="${i}"${i ? '' : ' disabled'} aria-label="Move up">↑</button><button data-pl="colDown" data-i="${i}"${i < d.columns.length - 1 ? '' : ' disabled'} aria-label="Move down">↓</button><button data-pl="colRm" data-i="${i}">Remove</button></td>
    </tr>`).join('')}
    </tbody></table>
    <div class="grp" style="margin-top:8px"><button data-pl="colAdd">Add ${W.point}</button><button data-pl="colShed" title="Start C0 › C1 › C2, Split 1 C3, Split 2 C4, Finish C5 › C6 › C7 on the first uploader">Shed preset</button></div>
    <div class="grp" style="margin-top:18px"><button class="on" data-pl="edSave">Save</button><button data-pl="edCancel">Cancel</button></div>`);
  }

  let saving = false;
  async function saveDraft() {
    const d = draft!;
    if (saving) return;
    if (!d.name.trim()) { toast(`Give the ${W.setup} a name`); return; }
    const content = { name: d.name.trim(), uploaderIds: d.uploaderIds, columns: d.columns };
    saving = true;
    try {
      if (d.configId) await api.saveConfig(d.siteId, d.configId, content);
      else await api.createConfig(d.siteId, content);
      toast(`Saved. New ${W.event}s here start from it; ${W.event}s already made keep their own copy.`);
      draft = null;
      // The editor shares the site's address, so show the site page directly.
      if (at(d.siteId)) void showSite(d.siteId);
      else location.hash = `#/sites/${d.siteId}`;
    } catch (e) { toast(errText(e)); } finally { saving = false; }
  }

  // ---------- dialogs ----------
  const field = (label: string, html: string) => `<label class="lab" style="display:block;margin:10px 0 4px">${label}</label>${html}`;
  const again = () => { if (site) void showSite(site.site.id); };
  const run = (p: Promise<unknown>, done: string, then = again) => void p.then(() => { toast(done); then(); }, (x) => toast(errText(x)));

  async function fromEventDlg() {
    let list;
    try { list = await ctx.events.list(); } catch (e) { toast(errText(e)); return; }
    if (!list.length) { toast(`You aren't on any ${W.event}s yet`); return; }
    const here = site!.site.id;
    ask(`${cap(W.setup)} from ${W.event === 'event' ? 'an event' : 'a race'}`, `<p class="q">Takes the ${W.event}'s current uploaders and ${W.point}s.</p>
      ${field(cap(W.event), `<select id="plFromEv" style="width:100%">${list.map((e) => `<option value="${esc(e.id)}">${esc(e.name)}${e.date ? ` (${esc(e.date)})` : ''}</option>`).join('')}</select>`)}
      ${field('Name', '<input id="plCfgName" placeholder="e.g. Wired shed" maxlength="80" style="width:100%">')}`, 'Make it', () => {
      const name = $<HTMLInputElement>('#plCfgName').value.trim() || `From ${W.event === 'event' ? 'an event' : 'a race'}`;
      run(ctx.events.setup($<HTMLSelectElement>('#plFromEv').value, name).then((c) => api.createConfig(here, c)), `${cap(W.setup)} made`);
    });
  }

  async function otherSites(): Promise<SiteSummary[] | null> {
    try { return (await api.sites()).filter((s) => s.id !== site!.site.id); } catch (e) { toast(errText(e)); return null; }
  }

  async function copyInDlg() {
    const opts = (await otherSites())?.flatMap((s) => s.configs.map((c) => `<option value="${esc(c.id)}">${esc(s.name)} › ${esc(c.name)}</option>`));
    if (!opts) return;
    if (!opts.length) { toast(`No other site has a ${W.setup} yet`); return; }
    const here = site!.site.id;
    ask(`Copy a ${W.setup} from another site`, `<p class="q">Then swap in your own uploaders if you need to.</p>${field('Copy', `<select id="plCopyFrom" style="width:100%">${opts.join('')}</select>`)}`, 'Copy', () => {
      run(api.createConfig(here, { copyFrom: $<HTMLSelectElement>('#plCopyFrom').value }), 'Copied');
    });
  }

  async function copyOutDlg(c: SiteConfig) {
    const others = await otherSites();
    if (!others) return;
    if (!others.length) { toast('Add the other site first'); return; }
    ask(`Copy ${c.name} to another site`, `${field('Site', `<select id="plCopyTo" style="width:100%">${others.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}</select>`)}
      ${field('Name there', `<input id="plCopyName" value="${esc(c.name)}" maxlength="80" style="width:100%">`)}`, 'Copy', () => {
      const to = $<HTMLSelectElement>('#plCopyTo').value;
      run(api.createConfig(to, { copyFrom: c.id, name: $<HTMLInputElement>('#plCopyName').value.trim() || c.name }), 'Copied', () => { location.hash = `#/sites/${to}`; });
    });
  }

  async function historyDlg(c: SiteConfig) {
    const d = site!;
    try {
      const vs = await api.configVersions(d.site.id, c.id);
      ask('History', `<p class="q">Every change is kept. Restoring makes a new version; ${W.event}s already made keep their own copy.</p>
        <table class="evlist"><tbody>${vs.map((v, i) => `<tr><td>Version ${v.version}</td><td>${esc(v.createdBy)}</td><td>${esc(new Date(v.createdAt).toLocaleString())}</td>
        <td class="q">${esc(v.note ?? `${v.name}: ${plural(v.columns.length, W.point)}`)}</td><td>${i && d.canEditConfigs ? `<button type="button" data-pl="restore" data-cfg="${esc(c.id)}" data-v="${v.version}">Restore</button>` : i ? '' : '<span class="q">current</span>'}</td></tr>`).join('')}</tbody></table>`, '', () => {});
    } catch (e) { toast(errText(e)); }
  }

  // ---------- clicks and typing ----------
  document.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-pl]');
    if (!t) return;
    const a = t.dataset.pl!, i = Number(t.dataset.i);
    const cfg = site?.configs.find((c) => c.id === t.dataset.cfg);
    switch (a) {
      case 'siteEdit': siteEditing = true; again(); return;
      case 'siteEditCancel': siteEditing = false; again(); return;
      case 'newEvent': if (cfg) ctx.startEvent(site!, cfg); return;
      case 'cfgBlank': startDraft(site!.site.id, null); return;
      case 'cfgEdit': if (cfg) startDraft(site!.site.id, cfg); return;
      case 'cfgHistory': if (cfg) void historyDlg(cfg); return;
      case 'cfgCopyOut': if (cfg) void copyOutDlg(cfg); return;
      case 'cfgFromEvent': void fromEventDlg(); return;
      case 'cfgCopyIn': void copyInDlg(); return;
      case 'cfgDelete':
        if (cfg) ask(`Delete ${cfg.name}?`, `<p>New ${W.event}s can no longer start from it. ${cap(W.event)}s already made keep their own copy.</p>`, 'Delete', () => run(api.deleteConfig(site!.site.id, cfg.id), `${cfg.name} deleted`));
        return;
      case 'restore':
        t.closest('dialog')?.close();
        run(api.restoreConfig(site!.site.id, t.dataset.cfg!, Number(t.dataset.v)), 'Restored as a new version');
        return;
    }
    if (!draft) return;
    const d = draft;
    switch (a) {
      case 'colAdd': d.columns.push({ id: crypto.randomUUID(), name: d.columns.length ? `${cap(W.point)} ${d.columns.length + 1}` : 'Start', role: d.columns.length ? 'finish' : 'start', channels: [], hidden: false }); break;
      case 'colShed': {
        const up = d.uploaderIds[0];
        if (!up) { toast('Choose an uploader first'); return; }
        if (d.uploaderIds.length > 1) toast(`Shed preset uses ${upName(up)}. Change any channel's uploader afterwards.`);
        const ch = (...n: number[]) => n.map((x) => ({ uploaderId: up, channel: 'C' + x }));
        d.columns = [
          { id: crypto.randomUUID(), name: 'Start', role: 'start', channels: ch(0, 1, 2), hidden: false },
          { id: crypto.randomUUID(), name: 'Split 1', role: 'split', channels: ch(3), hidden: false },
          { id: crypto.randomUUID(), name: 'Split 2', role: 'split', channels: ch(4), hidden: false },
          { id: crypto.randomUUID(), name: 'Finish', role: 'finish', channels: ch(5, 6, 7), hidden: false },
        ];
        break;
      }
      case 'colRm': d.columns.splice(i, 1); break;
      case 'colUp': [d.columns[i - 1], d.columns[i]] = [d.columns[i]!, d.columns[i - 1]!]; break;
      case 'colDown': [d.columns[i + 1], d.columns[i]] = [d.columns[i]!, d.columns[i + 1]!]; break;
      case 'chRm': d.columns[i]!.channels.splice(Number(t.dataset.j), 1); break;
      case 'chAdd': {
        const up = $<HTMLSelectElement>(`[data-ch-up="${i}"]`).value;
        const raw = $<HTMLInputElement>(`[data-ch-name="${i}"]`).value.trim();
        const ch = /^\d+$/.test(raw) ? `C${raw}` : raw.toUpperCase();
        if (!/^[A-Za-z0-9_-]{1,16}$/.test(ch)) { toast('A channel is letters and digits, e.g. C0'); return; }
        if (d.columns.some((c) => c.channels.some((h) => h.uploaderId === up && h.channel === ch))) { toast(`${upName(up)} ${ch} is already in a ${W.point}`); return; }
        d.columns[i]!.channels.push({ uploaderId: up, channel: ch });
        renderEditor();
        // Ready for the next channel: type C0, Enter, C1, Enter...
        refocus(`[data-ch-name="${i}"]`);
        return;
      }
      case 'edSave': void saveDraft(); return;
      case 'edCancel': e.preventDefault(); draft = null; void showSite(d.siteId); return;
      default: return;
    }
    renderEditor();
  });

  document.addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.id === 'plSiteSearch') { siteFilter = t.value; $('#plSiteList').innerHTML = listHtml(); return; }
    if (!draft || !t.dataset.ed) return;
    const i = Number(t.dataset.i);
    if (t.dataset.ed === 'name') draft.name = t.value;
    else if (t.dataset.ed === 'cname') draft.columns[i]!.name = t.value.slice(0, 40);
    else if (t.dataset.ed === 'filter') { draft.filter = t.value; renderEditor(); refocus('[data-ed="filter"]'); }
  });

  document.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement;
    if (!draft || !t.dataset.ed) return;
    const i = Number(t.dataset.i);
    if (t.dataset.ed === 'role') draft.columns[i]!.role = t.value as Role;
    else if (t.dataset.ed === 'hidden') draft.columns[i]!.hidden = t.checked;
    else if (t.dataset.ed === 'up') {
      if (t.checked) { if (draft.uploaderIds.length >= 16) { toast('Up to 16 uploaders'); t.checked = false; return; } draft.uploaderIds.push(t.value); }
      else {
        draft.uploaderIds = draft.uploaderIds.filter((x) => x !== t.value);
        for (const c of draft.columns) c.channels = c.channels.filter((h) => h.uploaderId !== t.value);
      }
      renderEditor();
    }
  });

  function refocus(sel: string) {
    const el = document.querySelector<HTMLInputElement>(sel);
    if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  }

  // Enter in a channel box adds it, like pressing Add.
  document.addEventListener('keydown', (e) => {
    const t = e.target as HTMLInputElement;
    if (e.key !== 'Enter' || !draft || t.dataset?.chName === undefined) return;
    e.preventDefault();
    document.querySelector<HTMLButtonElement>(`[data-pl="chAdd"][data-i="${t.dataset.chName}"]`)?.click();
  });

  document.addEventListener('submit', (e) => {
    const f = e.target as HTMLFormElement;
    if (f.id !== 'plSiteNew' && f.id !== 'plSiteEdit') return;
    e.preventDefault();
    const data = new FormData(f);
    const str = (k: string) => String(data.get(k) ?? '').trim();
    const opt = (k: string) => str(k) || null;
    const details = { name: str('name'), location: opt('location'), timeZone: opt('timeZone') };
    if (f.id === 'plSiteNew') void api.createSite(details).then((s) => { location.hash = `#/sites/${s.id}`; }, (x) => toast(errText(x)));
    else run(api.updateSite(f.dataset.id!, { ...details, notes: opt('notes') }), 'Saved', () => { siteEditing = false; again(); });
  });

  /** Show the page for this address, if it's one of these. */
  function route(hash: string): boolean {
    draft = null;
    if (hash === '#/sites') { siteEditing = false; void showSites(); return true; }
    const m = /^#\/sites\/([0-9a-f-]{36})$/.exec(hash);
    if (!m) { siteEditing = false; return false; }
    if (site?.site.id !== m[1]) siteEditing = false;
    void showSite(m[1]!);
    return true;
  }

  return { route };
}
