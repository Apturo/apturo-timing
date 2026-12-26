import {
  AssistantKey, NewAssistantKey, JoinedJudging, JudgeMarksResponse, type JudgeMarksRequest, type JudgeRace, JudgeRaceResponse, Judging, JudgingLink,
  type AddRunsRequest, AddRunsResponse, type CellChange, ChangesResponse, type ConfigRef, type Course, type CreateClassRequest, type CreateEventRequest,
  type CreatePointRequest, type CopyCompetitors, type CreateSetRequest, type PromoteRequest, EventDetail, EventPeople, type EventRole, EventSummary, JoinResponse, LockResponse, Me, NewOfficialsLink, type Gate, type KeyInRequest, Marker, type MarkRequest, type RulingRequest, PenaltyMark, type MarkerRequest, RaceDraft, type RaceDraftRequest, RaceListItem, RecoverList,
  Run, RunSet, SlalomClass, type TimeCell, TimesResponse, TimingPoint, UndoResponse,
} from './schemas.js';
import type { z } from 'zod';
import { DownloadLink, DownloadResult, LatePlace, MadeStartList, StartListPreview, type StartListRequest, type AddEntryRequest, type ChangeEntryRequest, type EnterRequest, EventPage, type EventPageRequest, MyPaddler, OrganiserEntries, OrganiserEntry, YourEntries, type PaddlerRequest, PublicEvent, PublicEvents, PublicResults, TransferCode, type UpdatePaddlerRequest } from './entries.js';

export class SlalomError extends Error {
  constructor(readonly status: number, readonly body: unknown) {
    super(typeof body === 'object' && body && 'message' in body ? String((body as { message: unknown }).message) : `Slalom app request failed with HTTP ${status}`);
    this.name = 'SlalomError';
  }
}

export interface SlalomClientOptions {
  /** The slalom app's address; '' for the same origin in a browser. */
  baseUrl: string;
  /** Your name, recorded against every change (local mode). */
  actor?: string;
  /** A judge's phone's pass (from joinJudging). */
  judgePass?: string;
  fetch?: typeof fetch;
}

/** Typed client for the slalom app's API. */
export class SlalomClient {
  private readonly base: string;
  private readonly f: typeof fetch;

  constructor(private readonly opts: SlalomClientOptions) {
    this.base = opts.baseUrl.replace(/\/+$/, '');
    this.f = opts.fetch ?? ((...a) => fetch(...a));
  }

  private async request(method: string, path: string, body?: unknown): Promise<unknown> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.opts.actor) headers['x-actor'] = encodeURIComponent(this.opts.actor);
    if (this.opts.judgePass) headers['x-judge-pass'] = this.opts.judgePass;
    const res = await this.f(this.base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = text; }
    if (!res.ok) throw new SlalomError(res.status, json);
    return json;
  }

  async events(): Promise<RaceListItem[]> { return RaceListItem.array().parse(await this.request('GET', '/v1/events')); }
  async createEvent(req: CreateEventRequest): Promise<EventDetail> { return EventDetail.parse(await this.request('POST', '/v1/events', req)); }
  /** Your unfinished New races (nobody else sees them), newest first. */
  async raceDrafts(): Promise<RaceDraft[]> { return RaceDraft.array().parse(await this.request('GET', '/v1/race-drafts')); }
  async addRaceDraft(req: RaceDraftRequest): Promise<RaceDraft> { return RaceDraft.parse(await this.request('POST', '/v1/race-drafts', req)); }
  async saveRaceDraft(id: string, req: RaceDraftRequest): Promise<RaceDraft> { return RaceDraft.parse(await this.request('PUT', `/v1/race-drafts/${id}`, req)); }
  async removeRaceDraft(id: string): Promise<void> { await this.request('DELETE', `/v1/race-drafts/${id}`); }
  /** Your keys for AI assistants (network mode). */
  async assistantKeys(): Promise<AssistantKey[]> { return AssistantKey.array().parse(await this.request('GET', '/v1/me/assistant-keys')); }
  async addAssistantKey(name: string, readOnly: boolean): Promise<NewAssistantKey> { return NewAssistantKey.parse(await this.request('POST', '/v1/me/assistant-keys', { name, readOnly })); }
  async removeAssistantKey(id: string): Promise<void> { await this.request('DELETE', `/v1/me/assistant-keys/${id}`); }
  async event(id: string): Promise<EventDetail> { return EventDetail.parse(await this.request('GET', `/v1/events/${id}`)); }
  /** Delete a race and everything in it, for good (leads; not while a run is live). */
  async removeEvent(id: string): Promise<void> { await this.request('DELETE', `/v1/events/${id}`); }
  async changeEvent(id: string, c: CellChange): Promise<EventSummary> { return EventSummary.parse(await this.request('PATCH', `/v1/events/${id}`, c)); }
  async setLive(id: string, setId: string | null, version: number): Promise<EventSummary> {
    return EventSummary.parse(await this.request('POST', `/v1/events/${id}/live`, { setId, version }));
  }

  /** Timing points from a site's setup in the ledger, for a race with none yet. */
  async useConfig(eventId: string, req: ConfigRef): Promise<EventDetail> { return EventDetail.parse(await this.request('POST', `/v1/events/${eventId}/points/from-config`, req)); }
  async addPoint(eventId: string, req: CreatePointRequest): Promise<TimingPoint> { return TimingPoint.parse(await this.request('POST', `/v1/events/${eventId}/points`, req)); }
  async changePoint(id: string, c: CellChange): Promise<TimingPoint> { return TimingPoint.parse(await this.request('PATCH', `/v1/points/${id}`, c)); }
  async removePoint(id: string, version: number): Promise<void> { await this.request('DELETE', `/v1/points/${id}?version=${version}`); }

  async addClass(eventId: string, req: z.input<typeof CreateClassRequest>): Promise<SlalomClass> { return SlalomClass.parse(await this.request('POST', `/v1/events/${eventId}/classes`, req)); }
  async changeClass(id: string, c: CellChange): Promise<SlalomClass> { return SlalomClass.parse(await this.request('PATCH', `/v1/classes/${id}`, c)); }
  async removeClass(id: string, version: number): Promise<void> { await this.request('DELETE', `/v1/classes/${id}?version=${version}`); }

  async addSet(eventId: string, req: CreateSetRequest): Promise<{ set: RunSet; runs: Run[] }> {
    const r = await this.request('POST', `/v1/events/${eventId}/sets`, req) as { set: unknown; runs: unknown };
    return { set: RunSet.parse(r.set), runs: Run.array().parse(r.runs) };
  }
  async changeSet(id: string, c: CellChange): Promise<RunSet> { return RunSet.parse(await this.request('PATCH', `/v1/sets/${id}`, c)); }
  async setCourse(id: string, course: Course & { gates: number | Gate[] }, version: number): Promise<RunSet> {
    return RunSet.parse(await this.request('PUT', `/v1/sets/${id}/course`, { ...course, version }));
  }
  /** Lock a run: nothing in it can change until a lead unlocks it. Not while it's live. */
  async lockSet(id: string, req: { markMissing: boolean }): Promise<LockResponse> { return LockResponse.parse(await this.request('POST', `/v1/sets/${id}/lock`, req)); }
  async unlockSet(id: string): Promise<void> { await this.request('POST', `/v1/sets/${id}/unlock`, {}); }
  /** Lock the race, and every run in it. Unlocking it leaves its runs locked, to unlock one at a time. */
  async lockEvent(id: string, req: { markMissing: boolean }): Promise<LockResponse> { return LockResponse.parse(await this.request('POST', `/v1/events/${id}/lock`, req)); }
  async unlockEvent(id: string): Promise<void> { await this.request('POST', `/v1/events/${id}/unlock`, {}); }
  async removeSet(id: string, version: number): Promise<void> { await this.request('DELETE', `/v1/sets/${id}?version=${version}`); }

  /** Fill an empty set with another's competitors. */
  async copyRuns(setId: string, req: CopyCompetitors): Promise<Run[]> { return Run.array().parse(await this.request('POST', `/v1/sets/${setId}/copy`, req)); }
  /** Fill an empty semi-final or final with who goes through. */
  async promote(setId: string, req: PromoteRequest): Promise<Run[]> { return Run.array().parse(await this.request('POST', `/v1/sets/${setId}/promote`, req)); }
  /** Take them out again, while none of them has a time, penalty or status there. */
  async undoPromotion(setId: string, runIds: string[]): Promise<void> { await this.request('POST', `/v1/sets/${setId}/promote/undo`, { runIds }); }
  async addRuns(setId: string, req: AddRunsRequest): Promise<AddRunsResponse> { return AddRunsResponse.parse(await this.request('POST', `/v1/sets/${setId}/runs`, req)); }
  async changeRun(id: string, c: CellChange): Promise<Run> { return Run.parse(await this.request('PATCH', `/v1/runs/${id}`, c)); }
  async moveRun(id: string, to: number, version: number): Promise<Run> { return Run.parse(await this.request('POST', `/v1/runs/${id}/move`, { to, version })); }
  /** Remove a run; refused if someone else changed it after `seen` (your screen's historySeq). */
  async removeRun(id: string, seen: string): Promise<void> { await this.request('DELETE', `/v1/runs/${id}?seen=${seen}`); }
  async renumber(setId: string, req: { fromRunId: string; first: number; missing?: string; seen: string }): Promise<ChangesResponse> {
    return ChangesResponse.parse(await this.request('POST', `/v1/sets/${setId}/bibs`, req));
  }
  async startTimes(setId: string, req: { fromRunId: string; first: string; interval: string; seen: string }): Promise<ChangesResponse> {
    return ChangesResponse.parse(await this.request('POST', `/v1/sets/${setId}/start-times`, req));
  }
  async delay(setId: string, req: { fromRunId: string; by: string; seen: string }): Promise<ChangesResponse> {
    return ChangesResponse.parse(await this.request('POST', `/v1/sets/${setId}/delay`, req));
  }

  // ---------- times ----------

  /** Move a set's marker for a point to a run (the next time there lands on it), or pause/resume the point. */
  async marker(setId: string, pointId: string, req: MarkerRequest): Promise<Marker> {
    return Marker.parse(await this.request('POST', `/v1/sets/${setId}/markers/${pointId}`, req));
  }
  /** False time: void the time in this cell; the cell stays open for the real one. */
  async falseTime(cell: TimeCell): Promise<TimesResponse> { return TimesResponse.parse(await this.request('POST', '/v1/times/void', cell)); }
  /** ×: empty the cell and keep automatic times out of it. Nothing else moves. */
  async clearTime(cell: TimeCell): Promise<TimesResponse> { return TimesResponse.parse(await this.request('POST', '/v1/times/clear', cell)); }
  /** Drag a time to another run's cell; swaps if that cell has a time. */
  async moveTime(from: TimeCell, to: TimeCell): Promise<TimesResponse> { return TimesResponse.parse(await this.request('POST', '/v1/times/move', { from, to })); }
  /** Every crossing at the cell's point, for Recover time. */
  async crossings(runId: string, pointId: string): Promise<RecoverList> { return RecoverList.parse(await this.request('GET', `/v1/runs/${runId}/times/${pointId}/crossings`)); }
  async recover(cell: TimeCell & { crossingId: string; seq?: string }): Promise<TimesResponse> { return TimesResponse.parse(await this.request('POST', '/v1/times/recover', cell)); }
  async keyIn(req: KeyInRequest): Promise<TimesResponse> { return TimesResponse.parse(await this.request('POST', '/v1/times/key-in', req)); }
  /** Take back your own last change in the event. */
  async undo(eventId: string): Promise<UndoResponse> { return UndoResponse.parse(await this.request('POST', `/v1/events/${eventId}/undo`, {})); }

  /** Mark a gate for a run as yourself. */
  async mark(req: MarkRequest): Promise<PenaltyMark> { return PenaltyMark.parse(await this.request('POST', '/v1/marks', req)); }
  /** The rest of a run was clear: 0 on every gate with nothing entered. Which gates that was. */
  async restClear(runId: string): Promise<number[]> { return (await this.request('POST', `/v1/runs/${runId}/rest-clear`) as { gates: number[] }).gates; }
  /** Rule on a gate judges disagree about, or hand it back to the vote (null). */
  async rule(req: RulingRequest): Promise<PenaltyMark> { return PenaltyMark.parse(await this.request('POST', '/v1/rulings', req)); }

  // ---------- the event page and the public events list ----------

  /** Save the event page's details (and name, date and time zone) together, if nobody changed them since `version`. Leads only. */
  async setEventPage(eventId: string, req: EventPageRequest): Promise<EventPage> { return EventPage.parse(await this.request('PUT', `/v1/events/${eventId}/page`, req)); }
  /** Put the event on the public list, or take it off. Leads only. */
  async publish(eventId: string, published: boolean, version: number): Promise<EventPage> {
    return EventPage.parse(await this.request('POST', `/v1/events/${eventId}/publish`, { published, version }));
  }
  /** The event page as the public will see it (also for a draft): for the event's own people. */
  async preview(eventId: string): Promise<PublicEvent> { return PublicEvent.parse(await this.request('GET', `/v1/events/${eventId}/preview`)); }
  /** Published events: upcoming soonest first, then past ones. Anyone. */
  async publicEvents(): Promise<PublicEvents> { return PublicEvents.parse(await this.request('GET', '/v1/public/events')); }
  async publicEvent(slug: string): Promise<PublicEvent> { return PublicEvent.parse(await this.request('GET', `/v1/public/events/${encodeURIComponent(slug)}`)); }

  async publicResults(slug: string): Promise<PublicResults> { return PublicResults.parse(await this.request('GET', `/v1/public/events/${encodeURIComponent(slug)}/results`)); }

  // ---------- entering ----------

  /** Your paddlers at a published event: what each can enter, what's suggested, and their entries. */
  async yourEntries(slug: string): Promise<YourEntries> { return YourEntries.parse(await this.request('GET', `/v1/public/events/${encodeURIComponent(slug)}/yours`)); }
  async enter(slug: string, req: EnterRequest): Promise<YourEntries> { return YourEntries.parse(await this.request('POST', `/v1/public/events/${encodeURIComponent(slug)}/entries`, req)); }
  /** Withdraw one of your entries (until entries close). */
  async withdraw(slug: string, entryId: string): Promise<YourEntries> { return YourEntries.parse(await this.request('DELETE', `/v1/public/events/${encodeURIComponent(slug)}/entries/${entryId}`)); }

  /** Every entry of an event, withdrawn ones too (the event's people). */
  async entries(eventId: string): Promise<OrganiserEntries> { return OrganiserEntries.parse(await this.request('GET', `/v1/events/${eventId}/entries`)); }
  async addEntry(eventId: string, req: AddEntryRequest): Promise<OrganiserEntry> { return OrganiserEntry.parse(await this.request('POST', `/v1/events/${eventId}/entries`, req)); }
  async changeEntry(eventId: string, entryId: string, req: ChangeEntryRequest): Promise<OrganiserEntry> {
    return OrganiserEntry.parse(await this.request('PATCH', `/v1/events/${eventId}/entries/${entryId}`, req));
  }

  // ---------- the start list from the entries ----------

  async previewStartList(eventId: string, req: StartListRequest): Promise<StartListPreview> {
    return StartListPreview.parse(await this.request('POST', `/v1/events/${eventId}/start-list/preview`, req));
  }
  /** Make a new set whose start list is the entries (once per event). */
  async makeStartList(eventId: string, req: StartListRequest): Promise<MadeStartList> {
    return MadeStartList.parse(await this.request('POST', `/v1/events/${eventId}/start-list`, req));
  }
  /** Put a late entry on the start list: after its class's last start, with the next bib. */
  async placeLate(eventId: string, entryId: string): Promise<LatePlace> {
    return LatePlace.parse(await this.request('POST', `/v1/events/${eventId}/entries/${entryId}/place`, {}));
  }
  /** Put the start list on the event page (and email everyone entered, the first time), or take it off. */
  async publishStartList(eventId: string, published: boolean): Promise<void> {
    await this.request('POST', `/v1/events/${eventId}/start-list/publish`, { published });
  }

  // ---------- downloading an event to a laptop ----------

  /** Hosted: a new download link for the event (replacing the last one). Shown once. */
  async downloadLink(eventId: string): Promise<DownloadLink> { return DownloadLink.parse(await this.request('POST', `/v1/events/${eventId}/download-link`, {})); }
  /** On a laptop: make a race from a download link. */
  async downloadEvent(link: string): Promise<DownloadResult> { return DownloadResult.parse(await this.request('POST', '/v1/downloads', { link })); }
  /** On a laptop: download the event's entries again (and its start list, if it's been made since). */
  async latestEntries(eventId: string): Promise<DownloadResult> { return DownloadResult.parse(await this.request('POST', `/v1/events/${eventId}/download-again`, {})); }

  // ---------- your paddlers (network mode) ----------

  async myPaddlers(): Promise<MyPaddler[]> { return MyPaddler.array().parse(await this.request('GET', '/v1/me/paddlers')); }
  async addPaddler(req: PaddlerRequest): Promise<MyPaddler> { return MyPaddler.parse(await this.request('POST', '/v1/me/paddlers', req)); }
  async updatePaddler(id: string, req: UpdatePaddlerRequest): Promise<MyPaddler> { return MyPaddler.parse(await this.request('PUT', `/v1/me/paddlers/${id}`, req)); }
  /** Delete a paddler: their date of birth goes; their name stays on start lists and results already made. */
  async removePaddler(id: string): Promise<void> { await this.request('DELETE', `/v1/me/paddlers/${id}`); }
  /** A one-time code to move a paddler to another account (a child's own, say). */
  async transferCode(id: string): Promise<TransferCode> { return TransferCode.parse(await this.request('POST', `/v1/me/paddlers/${id}/transfer`, {})); }
  async claimPaddler(code: string): Promise<MyPaddler> { return MyPaddler.parse(await this.request('POST', '/v1/me/paddlers/claim', { code })); }

  // ---------- signing in and people (network mode) ----------

  async me(): Promise<Me> { return Me.parse(await this.request('GET', '/v1/me')); }
  async signOut(): Promise<void> { await this.request('POST', '/auth/sign-out'); }
  async people(eventId: string): Promise<EventPeople> { return EventPeople.parse(await this.request('GET', `/v1/events/${eventId}/people`)); }
  /** A new officials' link (the old one stops working). Leads only. */
  async newLink(eventId: string): Promise<NewOfficialsLink> { return NewOfficialsLink.parse(await this.request('POST', `/v1/events/${eventId}/link`, {})); }
  async removeLink(eventId: string): Promise<void> { await this.request('DELETE', `/v1/events/${eventId}/link`); }
  async setRole(eventId: string, personId: string, role: EventRole): Promise<void> { await this.request('PATCH', `/v1/events/${eventId}/people/${personId}`, { role }); }
  async removePerson(eventId: string, personId: string): Promise<void> { await this.request('DELETE', `/v1/events/${eventId}/people/${personId}`); }
  /** A race's judging link and who has joined with it. */
  async judging(eventId: string): Promise<Judging> { return Judging.parse(await this.request('GET', `/v1/events/${eventId}/judging`)); }
  /** A new judging link; any earlier one, and the phones that joined with it, stop working. Leads only. */
  async newJudgingLink(eventId: string): Promise<Judging> { return Judging.parse(await this.request('POST', `/v1/events/${eventId}/judging/link`)); }
  async stopJudging(eventId: string): Promise<void> { await this.request('DELETE', `/v1/events/${eventId}/judging/link`); }
  async judgingLink(token: string): Promise<JudgingLink> { return JudgingLink.parse(await this.request('GET', `/v1/judging/links/${encodeURIComponent(token)}`)); }
  async joinJudging(token: string, name?: string): Promise<JoinedJudging> { return JoinedJudging.parse(await this.request('POST', '/v1/judging/join', { token, ...(name ? { name } : {}) })); }
  /** What a judge sees (needs judgePass), or null if nothing changed since `rev`. `gates`: the ones they're judging, for the officials to see. */
  async judgeRace(rev?: string, gates: readonly number[] = []): Promise<JudgeRace | null> {
    const q = new URLSearchParams({ ...(rev ? { rev } : {}), gates: gates.join(',') });
    return JudgeRaceResponse.parse(await this.request('GET', `/v1/judging/race?${q}`)).race;
  }
  async judgeMarks(req: JudgeMarksRequest): Promise<{ refused: { runId: string; gate: number; message: string; locked: boolean }[] }> { return JudgeMarksResponse.parse(await this.request('POST', '/v1/judging/marks', req)); }

  /** Open an officials' link: join its event as an official. */
  async join(token: string): Promise<JoinResponse> { return JoinResponse.parse(await this.request('POST', '/v1/join', { token })); }
}
