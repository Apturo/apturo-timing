import {
  CheckInRequest, CheckInResponse, type ClaimPairingRequest, CreateUploaderRequest, CreateUploaderResponse, FiredResponse, Impulse,
  DeletedAccounts, LedgerInfo, ListImpulsesQuery, ListImpulsesResponse, NewUploaderKey, PairingStatus, PostImpulsesRequest, PostImpulsesResponse, ReadableSite, ReadableUploader, UploaderChannels,
  type StartPairingRequest, StartPairingResponse, type UpdateUploaderRequest, UploaderWithKeys, STREAM_EVENTS,
} from './schemas.js';

export class LedgerError extends Error {
  constructor(readonly status: number, readonly body: unknown) {
    super(`Ledger request failed with HTTP ${status}`);
    this.name = 'LedgerError';
  }
}

export interface LedgerClientOptions {
  /** e.g. http://localhost:3100 */
  baseUrl: string;
  /** A uploader key (for posting impulses) or an admin token (for reading and managing uploaders). */
  token?: string;
  fetch?: typeof fetch;
}

/** Small typed client for the ledger HTTP API. */
export class LedgerClient {
  private readonly base: string;
  private readonly f: typeof fetch;

  constructor(private readonly opts: LedgerClientOptions) {
    this.base = opts.baseUrl.replace(/\/+$/, '');
    // Not plain `fetch`: browsers refuse it called as this.f() ("Illegal invocation").
    this.f = opts.fetch ?? ((...a) => fetch(...a));
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return { ...(this.opts.token ? { authorization: `Bearer ${this.opts.token}` } : {}), ...extra };
  }

  private async request(method: string, path: string, body?: unknown): Promise<unknown> {
    const res = await this.f(this.base + path, {
      method,
      headers: this.headers(body === undefined ? {} : { 'content-type': 'application/json' }),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      // Not the ledger answering: e.g. a proxy's error page while the ledger is starting or asleep.
      if (res.ok) throw new LedgerError(res.status, text);
      json = text;
    }
    if (!res.ok) throw new LedgerError(res.status, json);
    return json;
  }

  /** What anyone may know about the ledger, including how busy it is. */
  async info(): Promise<LedgerInfo> {
    return LedgerInfo.parse(await this.request('GET', '/v1/info'));
  }

  /**
   * Ask a sleeping ledger to start (hosted ledgers stop when idle). Harmless on a
   * ledger that's already running. Returns as soon as it's been asked; the ledger
   * then takes a minute or so to answer.
   */
  async wake(): Promise<void> {
    await this.request('POST', '/v1/wake');
  }

  /** Post a batch of impulses. Safe to retry: ids already stored come back as duplicate. */
  async postImpulses(req: PostImpulsesRequest): Promise<PostImpulsesResponse> {
    return PostImpulsesResponse.parse(await this.request('POST', '/v1/impulses', req));
  }

  /**
   * The uploaders a read-only key (or the read token) may read. With `person` (a ledger account's
   * id, the `sub` of Sign in with Apturo), each says whether that person keeps it.
   */
  async readableUploaders(opts: { person?: string } = {}): Promise<ReadableUploader[]> {
    const q = opts.person ? `?person=${encodeURIComponent(opts.person)}` : '';
    return ReadableUploader.array().parse(await this.request('GET', `/v1/read/uploaders${q}`));
  }

  /** Sites and their saved setups, as a read-only key (or the read token) may read them. */
  /** The channels an uploader has sent on lately (read key). */
  async uploaderChannels(uploaderId: string): Promise<UploaderChannels> {
    return UploaderChannels.parse(await this.request('GET', `/v1/read/uploaders/${encodeURIComponent(uploaderId)}/channels`));
  }

  /** Accounts deleted after `since` (an ISO time), oldest first: an app deletes what it keeps about them. */
  async deletedAccounts(since: string): Promise<DeletedAccounts> {
    return DeletedAccounts.parse(await this.request('GET', `/v1/read/deleted-accounts?since=${encodeURIComponent(since)}`));
  }

  async readableSites(): Promise<ReadableSite[]> {
    return ReadableSite.array().parse(await this.request('GET', '/v1/read/sites'));
  }

  async listImpulses(q: ListImpulsesQuery = {}): Promise<ListImpulsesResponse> {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== undefined) p.set(k, String(v));
    const qs = p.toString();
    return ListImpulsesResponse.parse(await this.request('GET', '/v1/impulses' + (qs ? `?${qs}` : '')));
  }

  async createUploader(req: CreateUploaderRequest): Promise<CreateUploaderResponse> {
    return CreateUploaderResponse.parse(await this.request('POST', '/v1/uploaders', req));
  }

  async listUploaders(): Promise<UploaderWithKeys[]> {
    return UploaderWithKeys.array().parse(await this.request('GET', '/v1/uploaders'));
  }

  /** An uploader's impulses (its admins only): the latest 50, those after afterSeq, or the 50 before beforeSeq. */
  async uploaderImpulses(id: string, afterSeq?: string | null, beforeSeq?: string | null): Promise<ListImpulsesResponse> {
    const q = afterSeq ? `?afterSeq=${encodeURIComponent(afterSeq)}` : beforeSeq ? `?beforeSeq=${encodeURIComponent(beforeSeq)}` : '';
    return ListImpulsesResponse.parse(await this.request('GET', `/v1/uploaders/${id}/impulses${q}`));
  }

  async getUploader(id: string): Promise<UploaderWithKeys> {
    return UploaderWithKeys.parse(await this.request('GET', `/v1/uploaders/${id}`));
  }

  async updateUploader(id: string, patch: UpdateUploaderRequest): Promise<UploaderWithKeys> {
    return UploaderWithKeys.parse(await this.request('PATCH', `/v1/uploaders/${id}`, patch));
  }

  /** Clear an uploader's missed-impulse warnings: gaps noticed before now stop showing. Its admins only. */
  async clearMissed(id: string, actor?: string): Promise<UploaderWithKeys> {
    return UploaderWithKeys.parse(await this.request('POST', `/v1/uploaders/${id}/missed/clear`, actor ? { actor } : {}));
  }

  /** Your own copy of an uploader: new key, you as its admin. */
  async cloneUploader(id: string): Promise<CreateUploaderResponse> {
    return CreateUploaderResponse.parse(await this.request('POST', `/v1/uploaders/${id}/clone`));
  }

  async addUploaderAdmin(id: string, email: string): Promise<UploaderWithKeys> {
    return UploaderWithKeys.parse(await this.request('POST', `/v1/uploaders/${id}/admins`, { email }));
  }

  async removeUploaderAdmin(id: string, userId: string): Promise<UploaderWithKeys> {
    return UploaderWithKeys.parse(await this.request('DELETE', `/v1/uploaders/${id}/admins/${userId}`));
  }

  /** An uploader with no key: get one, and (network mode) a code for a person to type into the console. */
  async startPairing(req: StartPairingRequest = {}): Promise<StartPairingResponse> {
    return StartPairingResponse.parse(await this.request('POST', '/v1/pairing', req));
  }

  /** With the key from startPairing as the token: has someone typed the code in yet? */
  async pairingStatus(): Promise<PairingStatus> {
    return PairingStatus.parse(await this.request('GET', '/v1/pairing'));
  }

  /** In the console: type in a code an uploader is showing. */
  async claimPairing(req: ClaimPairingRequest): Promise<UploaderWithKeys> {
    return UploaderWithKeys.parse(await this.request('POST', '/v1/uploaders/pair', req));
  }

  /** With an uploader key: say it's alive, and how its device and clock are. */
  async checkIn(req: CheckInRequest): Promise<CheckInResponse> {
    return CheckInResponse.parse(await this.request('POST', '/v1/checkin', CheckInRequest.parse(req)));
  }

  /**
   * Which uploaders fired after `afterSeq` (channel and when, no times), for
   * "fire to identify". Without afterSeq, just where to start from.
   */
  async fired(afterSeq?: string): Promise<FiredResponse> {
    return FiredResponse.parse(await this.request('GET', '/v1/uploaders/fired' + (afterSeq ? `?afterSeq=${afterSeq}` : '')));
  }

  async createKey(uploaderId: string): Promise<NewUploaderKey> {
    return NewUploaderKey.parse(await this.request('POST', `/v1/uploaders/${uploaderId}/keys`));
  }

  async revokeKey(uploaderId: string, keyId: string): Promise<void> {
    await this.request('DELETE', `/v1/uploaders/${uploaderId}/keys/${keyId}`);
  }

  /** Say an uploader is used at a site, or no longer is. Its admins only. */
  async setUploaderSite(siteId: string, uploaderId: string, used: boolean): Promise<void> {
    await this.request(used ? 'PUT' : 'DELETE', `/v1/console/sites/${siteId}/uploaders/${uploaderId}`);
  }

  /**
   * Follow new impulses live. Delivers everything after `afterSeq` first, then
   * new impulses as they arrive. Resolves when `signal` aborts or the server
   * closes the stream; callers reconnect with the last seq they saw.
   */
  async stream(
    onImpulse: (imp: Impulse) => void,
    opts: { afterSeq?: string; uploaderId?: string; signal?: AbortSignal } = {},
  ): Promise<void> {
    const p = new URLSearchParams();
    if (opts.afterSeq) p.set('afterSeq', opts.afterSeq);
    if (opts.uploaderId) p.set('uploaderId', opts.uploaderId);
    const res = await this.f(`${this.base}/v1/impulses/stream?${p}`, {
      headers: this.headers({ accept: 'text/event-stream' }),
      signal: opts.signal,
    });
    if (!res.ok || !res.body) throw new LedgerError(res.status, await res.text());
    await readEventStream(res.body, (event, data) => {
      if (event === STREAM_EVENTS.impulse) onImpulse(Impulse.parse(JSON.parse(data)));
    }, opts.signal);
  }
}

/**
 * Read a server-sent event stream from a fetch body, calling onEvent for each
 * event with its name and data. Resolves when the stream ends or `signal`
 * aborts.
 */
export async function readEventStream(
  body: ReadableStream<Uint8Array<ArrayBuffer>>,
  onEvent: (event: string, data: string) => void,
  signal?: AbortSignal,
): Promise<void> {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buf += value.replace(/\r\n?/g, '\n');
      let end: number;
      while ((end = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, end);
        buf = buf.slice(end + 2);
        let event = 'message';
        const data: string[] = [];
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
        }
        if (data.length) onEvent(event, data.join('\n'));
      }
    }
  } catch (e) {
    if (signal?.aborted) return;
    throw e;
  }
}
