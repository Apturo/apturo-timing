import { Impulse, LedgerError, readEventStream } from '@apturo-timing/ledger-client';
import type { ActionInput } from './actions.js';
import {
  ActionEntry, type AddPersonRequest, AddPersonResponse, type ConfigContent, ConfigVersion, CONSOLE_EVENTS, type CreateConfigRequest,
  AppAccess, type CreatePersonalKeyRequest, type CreateReadKeyRequest, type CreateSiteRequest, EventDetail, NewPersonalKey, NewReadKey, PersonalKey, ReadKey, Invitation, EventImpulsesResponse, EventPeople, EventPerson, type EventRole, EventSummary, KeyedTimeResponse,
  LiveUploader, Organisation, OrganisationDetail, PostActionResponse, Site, SiteConfig, SiteDetail, SiteSummary, type UpdateEventRequest, type UpdateSiteRequest,
} from './api.js';

export interface ConsoleClientOptions {
  /** The ledger's address; '' for the same origin in a browser. */
  baseUrl: string;
  /** Admin token for scripts, when the ledger runs in network mode (browsers use the session cookie). */
  token?: string;
  /** Name recorded against every change. */
  actor?: string;
  fetch?: typeof fetch;
}

/** Typed client for the race sheet API, for the browser and for tests. */
export class ConsoleClient {
  private readonly base: string;
  private readonly f: typeof fetch;
  actor: string | undefined;

  constructor(private readonly opts: ConsoleClientOptions) {
    this.base = opts.baseUrl.replace(/\/+$/, '') + '/v1/console/events';
    this.f = opts.fetch ?? ((...a) => fetch(...a));
    this.actor = opts.actor;
  }

  private async request(method: string, path: string, body?: unknown): Promise<unknown> {
    // Paths starting with ~ are under /v1/console rather than /v1/console/events.
    const url = path.startsWith('~') ? this.base.replace(/\/events$/, '') + path.slice(1) : this.base + path;
    const res = await this.f(url, {
      method,
      headers: {
        ...(this.opts.token ? { authorization: `Bearer ${this.opts.token}` } : {}),
        // The name typed in local mode, for changes that carry no actor in the body (sites).
        ...(this.actor ? { 'x-actor': encodeURIComponent(this.actor) } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    const json: unknown = text ? JSON.parse(text) : null;
    if (!res.ok) throw new LedgerError(res.status, json);
    return json;
  }

  /** Events you're on. Operators can ask for every event with `all`. */
  async list(opts: { all?: boolean } = {}): Promise<EventSummary[]> {
    return EventSummary.array().parse(await this.request('GET', opts.all ? '?all=1' : ''));
  }


  /** The event's time zone comes from its site; otherwise this browser's is sent. */
  async create(req: { name: string; date?: string; copyFrom?: string; siteId?: string; configId?: string; timeZone?: string }): Promise<EventDetail> {
    const timeZone = req.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    return EventDetail.parse(await this.request('POST', '', { ...req, ...(timeZone ? { timeZone } : {}), actor: this.actor }));
  }

  /** Invitations to events waiting for you to accept (network mode). */
  async invitations(): Promise<Invitation[]> {
    return Invitation.array().parse(await this.request('GET', '~/invitations'));
  }

  async answerInvitation(id: string, accept: boolean): Promise<{ eventId: string }> {
    return (await this.request('POST', `~/invitations/${id}/${accept ? 'accept' : 'decline'}`)) as { eventId: string };
  }

  /** Rename an event, or change its date or time zone (leads). */
  async update(id: string, patch: UpdateEventRequest): Promise<EventSummary> {
    return EventSummary.parse(await this.request('PATCH', `/${id}`, patch));
  }

  /** Archive an event now (operators, network mode): keeps start, finish and elapsed times only, read-only for good. */
  async archive(id: string): Promise<EventDetail> {
    return EventDetail.parse(await this.request('POST', `/${id}/archive`));
  }

  async get(id: string): Promise<EventDetail> {
    return EventDetail.parse(await this.request('GET', `/${id}`));
  }

  async act(id: string, action: ActionInput): Promise<ActionEntry[]> {
    return (await this.actFull(id, action)).entries;
  }

  /** As act, with the other events also live on the same uploaders (after making a set live). */
  async actFull(id: string, action: ActionInput, opts: { seenSeq?: string } = {}): Promise<PostActionResponse> {
    return PostActionResponse.parse(await this.request('POST', `/${id}/actions`, { action, actor: this.actor, ...opts }));
  }

  async liveUploaders(): Promise<LiveUploader[]> {
    return LiveUploader.array().parse(await this.request('GET', '/live-uploaders'));
  }

  // Sites and their configurations
  async sites(): Promise<SiteSummary[]> {
    return SiteSummary.array().parse(await this.request('GET', '~/sites'));
  }

  async createSite(req: CreateSiteRequest): Promise<Site> {
    return Site.parse(await this.request('POST', '~/sites', req));
  }

  async site(id: string): Promise<SiteDetail> {
    return SiteDetail.parse(await this.request('GET', `~/sites/${id}`));
  }

  async updateSite(id: string, patch: UpdateSiteRequest): Promise<Site> {
    return Site.parse(await this.request('PATCH', `~/sites/${id}`, patch));
  }

  async createConfig(siteId: string, req: CreateConfigRequest): Promise<SiteConfig> {
    return SiteConfig.parse(await this.request('POST', `~/sites/${siteId}/configs`, req));
  }

  async saveConfig(siteId: string, configId: string, content: ConfigContent): Promise<SiteConfig> {
    return SiteConfig.parse(await this.request('PUT', `~/sites/${siteId}/configs/${configId}`, content));
  }

  async configVersions(siteId: string, configId: string): Promise<ConfigVersion[]> {
    return ConfigVersion.array().parse(await this.request('GET', `~/sites/${siteId}/configs/${configId}/versions`));
  }

  async restoreConfig(siteId: string, configId: string, version: number): Promise<SiteConfig> {
    return SiteConfig.parse(await this.request('POST', `~/sites/${siteId}/configs/${configId}/restore`, { version }));
  }

  async deleteConfig(siteId: string, configId: string): Promise<void> {
    await this.request('DELETE', `~/sites/${siteId}/configs/${configId}`);
  }

  // Organisations (network mode): tags, no permissions
  async organisations(): Promise<Organisation[]> {
    return Organisation.array().parse(await this.request('GET', '~/organisations'));
  }

  async organisation(id: string): Promise<OrganisationDetail> {
    return OrganisationDetail.parse(await this.request('GET', `~/organisations/${id}`));
  }

  /** Create an organisation; you're tagged in. */
  async createOrganisation(name: string): Promise<Organisation> {
    return Organisation.parse(await this.request('POST', '~/organisations', { name }));
  }

  async renameOrganisation(id: string, name: string): Promise<Organisation> {
    return Organisation.parse(await this.request('PATCH', `~/organisations/${id}`, { name }));
  }

  async joinOrganisation(id: string): Promise<void> {
    await this.request('PUT', `~/organisations/${id}/me`);
  }

  async leaveOrganisation(id: string): Promise<void> {
    await this.request('DELETE', `~/organisations/${id}/me`);
  }

  /** Operators: move everyone into another organisation and delete this one. */
  async mergeOrganisation(id: string, into: string): Promise<void> {
    await this.request('POST', `~/organisations/${id}/merge`, { into });
  }

  /** Operators only. */
  async deleteOrganisation(id: string): Promise<void> {
    await this.request('DELETE', `~/organisations/${id}`);
  }

  /** Your keys for AI assistants (network mode). */
  async personalKeys(): Promise<PersonalKey[]> {
    return PersonalKey.array().parse(await this.request('GET', '~/keys'));
  }

  /** Make a key; the whole key is in the answer only. Needs a recent passkey sign-in. */
  async createPersonalKey(req: CreatePersonalKeyRequest): Promise<NewPersonalKey> {
    return NewPersonalKey.parse(await this.request('POST', '~/keys', req));
  }

  async revokePersonalKey(id: string): Promise<void> {
    await this.request('DELETE', `~/keys/${id}`);
  }

  /** Apps you've signed in to that can look after your uploaders for you. */
  async appAccess(): Promise<AppAccess[]> {
    return AppAccess.array().parse(await this.request('GET', '~/app-access'));
  }

  async endAppAccess(clientId: string): Promise<void> {
    await this.request('DELETE', `~/app-access/${encodeURIComponent(clientId)}`);
  }

  /** Read-only keys for apps such as the slalom app (operators only). */
  async readKeys(): Promise<ReadKey[]> {
    return ReadKey.array().parse(await this.request('GET', '~/read-keys'));
  }

  /** Make a read-only key; the whole key is in the answer only. */
  async createReadKey(req: CreateReadKeyRequest): Promise<NewReadKey> {
    return NewReadKey.parse(await this.request('POST', '~/read-keys', req));
  }

  async revokeReadKey(id: string): Promise<void> {
    await this.request('DELETE', `~/read-keys/${id}`);
  }

  /** Say an uploader is used at a site (its admins only). */
  async linkUploader(siteId: string, uploaderId: string): Promise<void> {
    await this.request('PUT', `~/sites/${siteId}/uploaders/${uploaderId}`);
  }

  async unlinkUploader(siteId: string, uploaderId: string): Promise<void> {
    await this.request('DELETE', `~/sites/${siteId}/uploaders/${uploaderId}`);
  }

  async keyIn(id: string, req: { setId: string; pointId: string; time: string; rowId?: string; typed?: string; happenedAt?: string; seenSeq?: string }) {
    return KeyedTimeResponse.parse(await this.request('POST', `/${id}/keyed`, { ...req, actor: this.actor }));
  }

  // People on the event (network mode)
  async people(id: string): Promise<EventPeople> {
    return EventPeople.parse(await this.request('GET', `/${id}/people`));
  }

  async addPerson(id: string, req: AddPersonRequest): Promise<AddPersonResponse> {
    return AddPersonResponse.parse(await this.request('POST', `/${id}/people`, req));
  }

  async setRole(id: string, userId: string, role: EventRole): Promise<EventPerson> {
    return EventPerson.parse(await this.request('PATCH', `/${id}/people/${userId}`, { role }));
  }

  async removePerson(id: string, userId: string): Promise<void> {
    await this.request('DELETE', `/${id}/people/${userId}`);
  }

  async cancelInvite(id: string, inviteId: string): Promise<void> {
    await this.request('DELETE', `/${id}/invites/${inviteId}`);
  }

  async impulses(id: string, afterSeq?: string): Promise<Impulse[]> {
    const out: Impulse[] = [];
    let after = afterSeq;
    for (;;) {
      const page = EventImpulsesResponse.parse(await this.request('GET', `/${id}/impulses${after ? `?afterSeq=${after}` : ''}`));
      out.push(...page.impulses);
      if (!page.nextAfterSeq || page.impulses.length < 5000) return out;
      after = page.nextAfterSeq;
    }
  }

  /**
   * Follow an event live: its impulses and actions after the given cursors.
   * Resolves when the stream ends or `signal` aborts; reconnect with the last
   * seqs seen.
   */
  async stream(
    id: string,
    handlers: { impulse?: (i: Impulse) => void; action?: (a: ActionEntry) => void },
    opts: { impulseAfter?: string; actionAfter?: string; signal?: AbortSignal } = {},
  ): Promise<void> {
    const p = new URLSearchParams();
    if (opts.impulseAfter) p.set('impulseAfter', opts.impulseAfter);
    if (opts.actionAfter) p.set('actionAfter', opts.actionAfter);
    if (this.opts.token) p.set('access_token', this.opts.token);
    const res = await this.f(`${this.base}/${id}/stream?${p}`, { headers: { accept: 'text/event-stream' }, signal: opts.signal });
    if (!res.ok || !res.body) throw new LedgerError(res.status, await res.text());
    await readEventStream(res.body as ReadableStream<Uint8Array<ArrayBuffer>>, (event, data) => {
      if (event === CONSOLE_EVENTS.impulse) handlers.impulse?.(Impulse.parse(JSON.parse(data)));
      else if (event === CONSOLE_EVENTS.action) handlers.action?.(ActionEntry.parse(JSON.parse(data)));
    }, opts.signal);
  }
}
