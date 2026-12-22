import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Impulse } from '@apturo-timing/ledger-client';
import {
  type Action, type ActionEntry, archiveSheets, type EventArchive, canMoveTimes, type EventDetail, type EventSummary, foldLog, fromLedger, isTimeZone, isUndoable, keepTimes, type LiveConflict, type LogEntry,
  type LiveUploader, movedMessage, type OtherLiveEvent, replay, type SheetImpulse, type SheetState, type StaleCell, type StaleConflict, staleChange,
  staleMessage, Timeline, type UpdateEventRequest,
} from '@apturo-timing/race-sheet';
import type { z } from 'zod';
import { and, asc, desc, eq, gt, isNotNull, max, ne, or, sql, type SQL } from 'drizzle-orm';
import { DB, type Db } from '../db/db.module.js';
import { LEDGER_CONFIG, type LedgerConfig } from '../config.js';
import { archivedRows, type ArchivedRowRow, eventActions, type EventActionRow, eventMembers, type EventRow, events, impulses, sites, uploaders, users } from '../db/schema.js';
import { ImpulsesService, toImpulse } from '../impulses/impulses.service.js';
import { EventPeopleService, type Who } from './event-people.service.js';
import { archiveDueAt } from './retention.js';
import { SitesService } from './sites.service.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** The ledger uploader that keyed-in times are recorded under. */
export const MANUAL_UPLOADER = { name: 'Keyed in on the race sheet', kind: 'manual' };

const toEntry = (r: EventActionRow): ActionEntry => ({
  seq: r.seq.toString(), actor: r.actor, actorId: r.actorId ?? null, at: r.at.toISOString(), action: r.action,
});

/** Who made a change: the name recorded with it, and the signed-in person's id (network mode). */
export interface Actor {
  name: string;
  id: string | null;
}

function summary(e: EventRow, keepDays: number, everLive: boolean, myRole: EventSummary['myRole'] = null, siteName: string | null = null, lastActivityAt: Date | null = null): EventSummary {
  return {
    timeZone: e.timeZone, lastActivityAt: lastActivityAt?.toISOString() ?? null,
    id: e.id, name: e.name, date: e.date,
    state: e.finishedAt || e.archivedAt ? 'finished' : e.liveSetId || everLive ? 'in progress' : 'upcoming',
    liveSetId: e.liveSetId, uploaderIds: e.uploaderIds, siteId: e.siteId, siteName, configId: e.configId,
    createdAt: e.createdAt.toISOString(), finishedAt: e.finishedAt?.toISOString() ?? null, myRole,
    archivedAt: e.archivedAt?.toISOString() ?? null,
    archivesAt: e.archivedAt ? null : archiveDueAt(e, lastActivityAt, keepDays).toISOString(),
  };
}

/** Archived rows back into sets, in sheet order. */
function toArchive(archivedAt: Date, rows: ArchivedRowRow[]): EventArchive {
  const sets: EventArchive['sets'] = [];
  for (const r of rows) {
    let set = sets.at(-1);
    if (set?.id !== r.setId) sets.push(set = { id: r.setId, name: r.setName, rows: [] });
    const end = (time: string | null, day: number | null, kind: string | null) =>
      time === null ? null : { time, day: day ?? 0, kind: kind as 'primary' | 'backup' | 'button' | 'hand' };
    set.rows.push({
      rowId: r.rowId, bib: r.bib, name: r.name, run: r.run, sched: r.sched, status: r.status as '' | 'DNS' | 'DNF',
      start: end(r.startTime, r.startDay, r.startKind), finish: end(r.finishTime, r.finishDay, r.finishKind),
      elapsed: r.elapsed, elapsedMicros: r.elapsedMicros?.toString() ?? null, note: r.note,
    });
  }
  return { archivedAt: archivedAt.toISOString(), sets };
}

const ARCHIVED_MSG = "This event is archived: only its start, finish and elapsed times are kept, and it can't be changed.";


@Injectable()
export class ConsoleService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly impulsesService: ImpulsesService,
    private readonly people: EventPeopleService,
    private readonly sites: SitesService,
    @Inject(LEDGER_CONFIG) private readonly config: LedgerConfig,
  ) {}

  /**
   * Whether two events' uploader lists share an uploader. An empty list means
   * every uploader in local mode (one course, one LAN), and none in network
   * mode (a shared ledger: an event only gets the uploaders it chose).
   */
  private overlaps(a: string[], b: string[]): boolean {
    if (this.config.LEDGER_MODE === 'network') return a.some((x) => b.includes(x));
    return !a.length || !b.length || a.some((x) => b.includes(x));
  }

  /**
   * Events newest first: the ones you're on, or (operators asking for all,
   * local mode and scripts) every event.
   */
  async list(who: Who, all = false): Promise<EventSummary[]> {
    let mine = new Map<string, EventSummary['myRole'] & string>();
    if (who.kind === 'user') {
      await this.people.claim(who.user);
      mine = await this.people.memberships(who.user.id);
    }
    const onlyMine = who.kind === 'user' && (who.user.role !== 'admin' || !all);
    const rows = await this.db
      .select({
        e: events, siteName: sites.name,
        everLive: sql<boolean>`exists (select 1 from ${eventActions} a where a.event_id = ${events.id} and a.action->>'type' = 'live')`,
        lastAt: sql<string | null>`(select max(a.at) from ${eventActions} a where a.event_id = ${events.id})`,
      })
      .from(events)
      .leftJoin(sites, eq(sites.id, events.siteId))
      .where(onlyMine ? sql`${events.id} in (select ${eventMembers.eventId} from ${eventMembers} where ${eventMembers.userId} = ${who.user.id})` : undefined)
      .orderBy(desc(events.date), desc(events.createdAt));
    return rows.map((r) => summary(r.e, this.config.IMPULSE_KEEP_DAYS, r.everLive, mine.get(r.e.id) ?? null, r.siteName, r.lastAt ? new Date(r.lastAt) : null));
  }

  async create(req: { name: string; date?: string; copyFrom?: string; siteId?: string; configId?: string; timeZone?: string }, actor: Actor, who: Who): Promise<EventDetail> {
    // A site configuration gives the event its own copy of the uploaders and columns.
    const config = req.configId ? await this.sites.config(req.configId) : null;
    const siteId = config?.siteId ?? req.siteId ?? null;
    if (config && req.siteId && config.siteId !== req.siteId) throw new BadRequestException("That configuration isn't at that site");
    // "Today" for the event: its site's time zone, else the one the creator's browser sent.
    const site = siteId ? await this.sites.site(siteId) : null;
    const timeZone = (site?.timeZone && isTimeZone(site.timeZone) ? site.timeZone : null) ?? req.timeZone ?? null;
    const id = await this.db.transaction(async (tx) => {
      const [m] = await tx.select({ m: max(impulses.seq) }).from(impulses);
      const [e] = await tx
        .insert(events)
        .values({
          name: req.name, date: req.date ?? null, timeZone, floorSeq: m?.m ?? 0n, copiedFrom: req.copyFrom ?? null,
          siteId, configId: config?.id ?? null, configVersion: config?.version ?? null, uploaderIds: config?.uploaderIds ?? [],
          createdBy: who.kind === 'user' ? who.user.id : null,
        })
        .returning();
      if (config) {
        const setup: Action[] = [{ type: 'columns', columns: config.columns }];
        if (config.uploaderIds.length) setup.push({ type: 'uploaders', uploaderIds: config.uploaderIds });
        for (const action of setup) await tx.insert(eventActions).values({ eventId: e!.id, actor: actor.name, actorId: actor.id, action });
      } else if (req.copyFrom) {
        const from = foldLog(await this.log(tx, req.copyFrom));
        const setup: Action[] = [];
        if (from.columns) setup.push({ type: 'columns', columns: from.columns });
        if (from.uploaders.length) setup.push({ type: 'uploaders', uploaderIds: from.uploaders });
        setup.push({ type: 'settings', autoHide: from.autoHide, keep: from.keep });
        for (const action of setup) await tx.insert(eventActions).values({ eventId: e!.id, actor: actor.name, actorId: actor.id, action });
        await tx.update(events).set({ uploaderIds: from.uploaders }).where(eq(events.id, e!.id));
      }
      await this.people.addCreator(tx, e!.id, who);
      return e!.id;
    });
    return this.get(id, who.kind === 'user' ? 'lead' : null);
  }

  async get(id: string, myRole: EventSummary['myRole'] = null): Promise<EventDetail> {
    const e = await this.event(this.db, id);
    const rows = await this.db.select().from(eventActions).where(eq(eventActions.eventId, id)).orderBy(asc(eventActions.seq));
    const [site] = e.siteId ? await this.db.select({ name: sites.name }).from(sites).where(eq(sites.id, e.siteId)) : [];
    const last = rows.at(-1)?.at ?? null;
    return {
      event: summary(e, this.config.IMPULSE_KEEP_DAYS, rows.some((r) => r.action.type === 'live'), myRole, site?.name ?? null, last),
      actions: rows.map(toEntry),
      floorSeq: e.floorSeq.toString(),
      archive: e.archivedAt ? await this.archive(e.id, e.archivedAt) : null,
    };
  }

  private async archive(id: string, archivedAt: Date): Promise<EventArchive> {
    const rows = await this.db.select().from(archivedRows).where(eq(archivedRows.eventId, id))
      .orderBy(asc(archivedRows.setPosition), asc(archivedRows.position));
    return toArchive(archivedAt, rows);
  }

  /**
   * Archive an event: save what each of its race sheets shows (start, finish
   * and elapsed time for every boat) and make it read-only for good, so its
   * impulses can later be removed from the ledger. A live set is stopped
   * (nothing more goes on its sheets). Returns how many rows were saved, or
   * null if it was already archived.
   */
  async archiveEvent(id: string, now = new Date()): Promise<number | null> {
    return this.db.transaction(async (tx) => {
      const e = await this.event(tx, id, true);
      if (e.archivedAt) return null;
      const sets = archiveSheets(foldLog(await this.log(tx, id)), await this.sheetImpulses(tx, e));
      const values = sets.flatMap((set, setPosition) => set.rows.map((r, position) => ({
        eventId: id, setId: set.id, setName: set.name, setPosition, rowId: r.rowId, position,
        bib: r.bib, name: r.name, run: r.run, sched: r.sched, status: r.status,
        startTime: r.start?.time ?? null, startDay: r.start?.day ?? null, startKind: r.start?.kind ?? null,
        finishTime: r.finish?.time ?? null, finishDay: r.finish?.day ?? null, finishKind: r.finish?.kind ?? null,
        elapsed: r.elapsed, elapsedMicros: r.elapsedMicros === null ? null : BigInt(r.elapsedMicros), note: r.note,
      })));
      for (let i = 0; i < values.length; i += 500) await tx.insert(archivedRows).values(values.slice(i, i + 500));
      await tx.update(events).set({ archivedAt: now, liveSetId: null }).where(eq(events.id, id));
      return values.length;
    });
  }

  /** Rename an event, or change its date or time zone. Returns what changed, for the audit log. */
  async update(id: string, patch: z.output<typeof UpdateEventRequest>): Promise<Record<string, unknown>> {
    const e = await this.event(this.db, id);
    if (e.archivedAt) throw new ConflictException(ARCHIVED_MSG);
    const changed = Object.fromEntries(Object.entries(patch).filter(([k, v]) => v !== undefined && e[k as keyof EventRow] !== v));
    if (Object.keys(changed).length) await this.db.update(events).set(changed).where(eq(events.id, id));
    return changed;
  }

  /** Actions on an event after `afterSeq`, for live updates. */
  async actionsAfter(id: string, afterSeq: bigint): Promise<ActionEntry[]> {
    const rows = await this.db
      .select().from(eventActions)
      .where(and(eq(eventActions.eventId, id), gt(eventActions.seq, afterSeq)))
      .orderBy(asc(eventActions.seq));
    return rows.map(toEntry);
  }

  /**
   * Add an operator action. Stamps "live" and "pointer" with the newest
   * impulse seq, so they apply to impulses from now on, and keeps the
   * event row in step with the log.
   */
  /**
   * Add an operator action (see above). Making a set live while another event
   * is live on the same uploader: if you're on that event, you're asked to stop
   * it first (409); if you aren't, it's left alone and returned in alsoFeeding.
   */
  async act(id: string, actor: Actor, action: Action, who: Who = { kind: 'everyone' }, seenSeq?: string): Promise<{ entries: ActionEntry[]; alsoFeeding: OtherLiveEvent[] }> {
    const alsoFeeding: OtherLiveEvent[] = [];
    const parts = (a: Action): Action[] => (a.type === 'many' ? a.actions : [a]);
    // Deleting a set takes its start list and times off the sheet: only the event's lead can.
    if (parts(action).some((a) => a.type === 'set.delete')) await this.people.require(id, who, 'lead');
    const entries = await this.db.transaction(async (tx) => {
      const e = await this.event(tx, id, true);
      if (e.archivedAt) throw new ConflictException(ARCHIVED_MSG);
      const log = await this.log(tx, id);
      const before = foldLog(log);
      const toAdd: Action[] = [];
      let imps: SheetImpulse[] | null = null;
      const sheetImps = async () => (imps ??= await this.sheetImpulses(tx, e));
      // The optimistic lock: refuse a change made on a screen that hadn't seen someone else's
      // change to the same times or boats (the event row is locked, so this is the latest log).
      if (seenSeq !== undefined) this.refuseStale(log, await sheetImps(), action, actor, seenSeq);

      if (before.finished && action.type !== 'status') {
        throw new ConflictException('This event is finished. Reopen it to make corrections.');
      }
      if (action.type === 'undo') {
        const want = action.target;
        const target = log.find((x) => x.seq === want);
        if (!target) throw new BadRequestException('Nothing to undo with that id in this event');
        if (!isUndoable(target.action)) throw new BadRequestException(`A "${target.action.type}" action can't be undone`);
        // Undoing the set's creation removes the set, so it's a delete too.
        if (parts(target.action).some((a) => a.type === 'set.add')) await this.people.require(id, who, 'lead');
      }
      if (action.type === 'live' || action.type === 'pointer' || action.type === 'hold' || action.type === 'swap') {
        const [m] = await tx.select({ m: max(impulses.seq) }).from(impulses);
        action = { ...action, afterSeq: (m?.m ?? 0n).toString() };
      }
      if (action.type === 'live' && action.setId) {
        const setId = action.setId;
        if (!before.sets.some((s) => s.id === setId)) throw new BadRequestException('No set with that id');
      }
      // Going live, or changing the uploaders (e.g. a swap) while live: the same two-events rule.
      const uploadersAfter = action.type === 'uploaders' ? action.uploaderIds
        : action.type === 'many' ? action.actions.filter((a) => a.type === 'uploaders').at(-1)?.uploaderIds : undefined;
      const newUploaders = action.type === 'swap' ? [action.to].filter((u) => !before.uploaders.includes(u))
        : uploadersAfter?.filter((u) => !before.uploaders.includes(u)) ?? [];
      const goingLive = action.type === 'live' && !!action.setId;
      if (goingLive || (before.live.at(-1)?.setId && newUploaders.length)) {
        const mineNow = goingLive ? before.uploaders : newUploaders;
        const others = await tx
          .select().from(events)
          .where(and(ne(events.id, id), isNotNull(events.liveSetId)));
        const sharing = others.filter((o) => this.overlaps(o.uploaderIds, mineNow));
        const mine = who.kind === 'everyone'
          ? sharing
          : (await Promise.all(sharing.map(async (o) => ((await this.people.memberships(who.user.id)).has(o.id) ? o : null)))).filter((o) => o !== null);
        for (const o of sharing.filter((x) => !mine.includes(x))) alsoFeeding.push({ eventId: o.id, name: o.name, lead: await this.leadName(tx, o.id) });
        const clash = mine[0];
        if (clash) {
          const body: LiveConflict = {
            message: `"${clash.name}" is live on the same uploader. Stop it first.`,
            conflict: { eventId: clash.id, name: clash.name },
          };
          throw new ConflictException(body);
        }
      }
      if (action.type === 'status' && action.finished && before.live.at(-1)?.setId) {
        const [m] = await tx.select({ m: max(impulses.seq) }).from(impulses);
        toAdd.push({ type: 'live', setId: null, afterSeq: (m?.m ?? 0n).toString() });
      }
      // Every time stays where it landed: hold any time this would move to another boat, and
      // refuse it if one can't be held (its boat removed, or another time put in its cell).
      if (canMoveTimes(action)) {
        const kept = keepTimes(log, await sheetImps(), action);
        if (kept.moved.length) throw new ConflictException(movedMessage(action, kept.moved));
        action = kept.action;
      }
      toAdd.push(action);

      const added: ActionEntry[] = [];
      for (const a of toAdd) {
        const [row] = await tx.insert(eventActions).values({ eventId: id, actor: actor.name, actorId: actor.id, action: a }).returning();
        added.push(toEntry(row!));
      }
      const after = foldLog([...log, ...added]);
      await tx.update(events).set(this.eventFields(after, e)).where(eq(events.id, id));
      return added;
    });
    return { entries, alsoFeeding };
  }

  private async leadName(db: Db | Tx, eventId: string): Promise<string | null> {
    const [l] = await db.select({ name: users.displayName }).from(eventMembers)
      .innerJoin(users, eq(users.id, eventMembers.userId))
      .where(and(eq(eventMembers.eventId, eventId), eq(eventMembers.role, 'lead')))
      .orderBy(asc(eventMembers.addedAt)).limit(1);
    return l?.name ?? null;
  }

  /** Record a hand-timed backup time in the ledger, optionally pinned to a row. */
  async keyIn(
    id: string,
    actor: Actor,
    req: { setId: string; pointId: string; time: string; rowId?: string; typed?: string; happenedAt?: string; seenSeq?: string },
  ): Promise<{ impulse: Impulse; entries: ActionEntry[] }> {
    if ((await this.event(this.db, id)).archivedAt) throw new ConflictException(ARCHIVED_MSG);
    const log0 = await this.log(this.db, id);
    const state = foldLog(log0);
    if (state.finished) throw new ConflictException('This event is finished. Reopen it to make corrections.');
    if (!state.sets.some((s) => s.id === req.setId)) throw new BadRequestException('No set with that id');
    // Check before the time goes into the ledger, so a refused key-in leaves nothing behind
    // (act() checks again, under the event's lock).
    if (req.rowId && req.seenSeq !== undefined) {
      this.refuseStale(log0, await this.sheetImpulses(this.db, await this.event(this.db, id)), null, actor, req.seenSeq, [{ row: req.rowId, col: req.pointId }]);
    }
    const uploaderId = await this.manualUploader();
    const res = await this.impulsesService.post(uploaderId, [{
      id: randomUUID(),
      channel: 'hand',
      deviceTime: req.time,
      ...(req.happenedAt ? { deviceReceivedAt: req.happenedAt } : {}),
      flags: ['keyed'],
      meta: {
        raceSheet: { eventId: id, setId: req.setId, pointId: req.pointId, ...(req.rowId ? { rowId: req.rowId } : {}) },
        enteredBy: actor.name,
        ...(req.typed ? { typed: req.typed } : {}),
      },
    }]);
    const seq = res.results[0]!.seq!;
    const [row] = await this.db.select().from(impulses).where(eq(impulses.seq, BigInt(seq)));
    let entries: ActionEntry[] = [];
    if (req.rowId) {
      // Keyed into a cell that has a time: it replaces that time (voided, so Recover time can
      // bring it back), in the same step, so one Undo puts it back. Nothing else moves.
      const R = replay(foldLog(await this.log(this.db, id)), req.setId, await this.sheetImpulses(this.db, await this.event(this.db, id)));
      const occ = R.cell(req.rowId, req.pointId);
      const pin: Action = { type: 'pin', seqs: [seq], row: req.rowId };
      const action: Action = occ && !occ.imps.some((m) => m.seq === seq)
        ? { type: 'many', actions: [{ type: 'void', seqs: occ.imps.map((m) => m.seq) }, pin] }
        : pin;
      entries = (await this.act(id, actor, action, undefined, req.seenSeq)).entries;
    }
    return { impulse: toImpulse(row!), entries };
  }

  /** 409 if someone else changed what this change is about since the screen's last action. */
  private refuseStale(log: readonly LogEntry[], imps: SheetImpulse[], action: Action | null, actor: Actor, seenSeq: string, cells?: StaleCell[]) {
    // Yours: by account when signed in (your AI assistant's changes too), else by name, as Undo does.
    const mine = (x: LogEntry) => (actor.id ? x.actorId === actor.id : x.actor === actor.name || x.actor.startsWith(`${actor.name} via `));
    const r = staleChange(log, imps, action, { seenSeq, mine, cells });
    if (!r.changed.length) return;
    const copying = !!action && (action.type === 'many' ? action.actions : [action]).some((a) => a.type === 'rows.lock' && a.copied);
    const body: StaleConflict = { message: staleMessage(r, copying), stale: r };
    throw new ConflictException(body);
  }

  /**
   * Impulses this event can use, after `afterSeq`: those from its uploaders
   * (all of them if none are chosen, in local mode only) since the event was created, and times keyed in
   * on this event.
   */
  async impulses(id: string, afterSeq: bigint, limit: number): Promise<Impulse[]> {
    const e = await this.event(this.db, id);
    // An archived event's sheets are saved; it uses no impulses any more.
    if (e.archivedAt) return [];
    const from = afterSeq > e.floorSeq ? afterSeq : e.floorSeq;
    const rows = await this.db
      .select().from(impulses)
      .where(and(gt(impulses.seq, from), this.belongs(e)))
      .orderBy(asc(impulses.seq))
      .limit(limit);
    return rows.map(toImpulse);
  }

  /** Impulses this event can use (the rule impulses() reads by), for the purge to keep them. */
  usableBy(e: EventRow): SQL {
    return and(gt(impulses.seq, e.floorSeq), this.belongs(e))!;
  }

  /** Every impulse the event can use, as its race sheet sees them (in arrival order, on one running clock). */
  private async sheetImpulses(db: Db | Tx, e: EventRow): Promise<SheetImpulse[]> {
    const rows = await db.select().from(impulses).where(and(gt(impulses.seq, e.floorSeq), this.belongs(e))).orderBy(asc(impulses.seq));
    const timeline = new Timeline();
    return rows.map((r) => fromLedger(toImpulse(r), timeline));
  }

  /** The same rule as impulses(), for one impulse arriving live. */
  wants(e: Pick<EventRow, 'id' | 'uploaderIds' | 'floorSeq' | 'swaps' | 'archivedAt'>, imp: Impulse, manualUploaderId: string | null): boolean {
    if (e.archivedAt || BigInt(imp.seq) <= e.floorSeq) return false;
    if (e.swaps.some((w) => w.from === imp.uploaderId && BigInt(imp.seq) <= BigInt(w.upTo)) && !imp.flags.includes('keyed')) return true;
    if (imp.flags.includes('keyed')) {
      // Only the race sheet's own uploader makes keyed-in times.
      if (!manualUploaderId || imp.uploaderId !== manualUploaderId) return false;
      const rs = (imp.meta as { raceSheet?: { eventId?: string } } | null)?.raceSheet;
      return rs?.eventId === e.id;
    }
    if (imp.uploaderId === manualUploaderId) return false;
    if (!e.uploaderIds.length) return this.config.LEDGER_MODE === 'local';
    return e.uploaderIds.includes(imp.uploaderId);
  }

  /** Uploaders live on an event right now, with the event's name and lead. */
  async liveUploaders(): Promise<LiveUploader[]> {
    const rows = await this.db.select({ id: events.id, name: events.name, uploaderIds: events.uploaderIds })
      .from(events).where(isNotNull(events.liveSetId));
    const out: LiveUploader[] = [];
    for (const e of rows) {
      const lead = await this.leadName(this.db, e.id);
      for (const u of e.uploaderIds) out.push({ uploaderId: u, eventId: e.id, eventName: e.name, lead });
    }
    return out;
  }

  async eventRow(id: string): Promise<EventRow> {
    return this.event(this.db, id);
  }

  async manualUploaderId(): Promise<string | null> {
    const [s] = await this.db.select({ id: uploaders.id }).from(uploaders)
      .where(and(eq(uploaders.kind, MANUAL_UPLOADER.kind), eq(uploaders.name, MANUAL_UPLOADER.name))).orderBy(asc(uploaders.createdAt)).limit(1);
    return s?.id ?? null;
  }

  private belongs(e: EventRow): SQL {
    const keyedHere = and(
      sql`'keyed' = any(${impulses.flags})`,
      sql`${impulses.uploaderId} in (select id from ${uploaders} where kind = ${MANUAL_UPLOADER.kind} and name = ${MANUAL_UPLOADER.name})`,
      sql`${impulses.meta}->'raceSheet'->>'eventId' = ${e.id}`,
    )!;
    const notKeyed = sql`not ('keyed' = any(${impulses.flags}))`;
    // No uploaders chosen: every uploader in local mode, none in network mode (a shared ledger).
    const fromUploaders = e.uploaderIds.length
      ? and(notKeyed, sql`${impulses.uploaderId}::text = any(${sql.param(e.uploaderIds)}::text[])`)!
      : this.config.LEDGER_MODE === 'local'
        ? and(notKeyed, sql`${impulses.uploaderId} not in (select id from ${uploaders} where kind = ${MANUAL_UPLOADER.kind})`)!
        : sql`false`;
    // A swapped-out uploader's impulses from before the swap stay the event's.
    const beforeSwaps = e.swaps.map((w) => and(notKeyed, sql`${impulses.uploaderId}::text = ${w.from}`, sql`${impulses.seq} <= ${w.upTo}::bigint`)!);
    return or(keyedHere, fromUploaders, ...beforeSwaps)!;
  }

  private async manualUploader(): Promise<string> {
    const found = await this.manualUploaderId();
    if (found) return found;
    const [s] = await this.db.insert(uploaders).values({ ...MANUAL_UPLOADER, description: 'Backup times typed in by officials' }).returning();
    return s!.id;
  }

  private eventFields(s: SheetState, e: EventRow): Partial<EventRow> {
    return {
      liveSetId: s.live.at(-1)?.setId ?? null,
      uploaderIds: s.uploaders,
      swaps: s.swaps.map((w) => ({ from: w.from, upTo: w.upTo.toString() })),
      finishedAt: s.finished ? (e.finishedAt ?? new Date()) : null,
    };
  }

  private async event(db: Db | Tx, id: string, lock = false): Promise<EventRow> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new NotFoundException('No event with that id');
    const q = db.select().from(events).where(eq(events.id, id));
    const [e] = lock ? await q.for('update') : await q;
    if (!e) throw new NotFoundException('No event with that id');
    return e;
  }

  private async log(db: Db | Tx, id: string): Promise<LogEntry[]> {
    const rows = await db.select().from(eventActions).where(eq(eventActions.eventId, id)).orderBy(asc(eventActions.seq));
    return rows.map(toEntry);
  }
}
