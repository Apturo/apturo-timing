import {
  type AddRunsRequest, AddRunsResponse, type CellChange, ChangesResponse, type Course, type CreateClassRequest, type CreateEventRequest,
  type CreatePointRequest, type CreateSetRequest, EventDetail, EventSummary, type Gate, Run, RunSet, SlalomClass, TimingPoint,
} from './schemas.js';
import type { z } from 'zod';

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
    const res = await this.f(this.base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = text; }
    if (!res.ok) throw new SlalomError(res.status, json);
    return json;
  }

  async events(): Promise<EventSummary[]> { return EventSummary.array().parse(await this.request('GET', '/v1/events')); }
  async createEvent(req: CreateEventRequest): Promise<EventDetail> { return EventDetail.parse(await this.request('POST', '/v1/events', req)); }
  async event(id: string): Promise<EventDetail> { return EventDetail.parse(await this.request('GET', `/v1/events/${id}`)); }
  async changeEvent(id: string, c: CellChange): Promise<EventSummary> { return EventSummary.parse(await this.request('PATCH', `/v1/events/${id}`, c)); }
  async setLive(id: string, setId: string | null, version: number): Promise<EventSummary> {
    return EventSummary.parse(await this.request('POST', `/v1/events/${id}/live`, { setId, version }));
  }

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
  async removeSet(id: string, version: number): Promise<void> { await this.request('DELETE', `/v1/sets/${id}?version=${version}`); }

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
}
