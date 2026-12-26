import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { formatSeconds, tryParseTimeOfDay } from '@apturo-timing/exact-time';
import type { BoardClassView, PublicBoard } from '@apturo-timing/slalom-client';
import { boardRun, liveBoard } from '@apturo-timing/slalom-rules';
import { and, eq, isNotNull } from 'drizzle-orm';
import type { Response } from 'express';
import { DB, type Db } from '../db/db.module.js';
import { crossings, events, impulses, runs, runTimes } from '../db/schema.js';
import { RaceService } from '../race/race.service.js';
import { ChangeBus } from '../times/bus.js';
import { publicNames } from './results.js';

/** Changes close together (a burst of penalties) go out as one. */
const EVERY_MS = 500;
/** How often a quiet stream says it's still there, so proxies keep it open. */
const PING_MS = 25_000;

type Whole = Omit<PublicBoard, 'now'>;
interface Watched { viewers: Set<Response>; last: Whole | null; timer: NodeJS.Timeout | null; busy: Promise<void> | null; again: boolean; off: () => void }

/**
 * The live board: a published event's live run, sent to everyone watching as it changes. It's
 * worked out once per change however many are watching, and only the classes that changed go out.
 */
@Injectable()
export class LiveBoards {
  private readonly watched = new Map<string, Watched>();
  constructor(@Inject(DB) private readonly db: Db, private readonly race: RaceService, private readonly bus: ChangeBus) {}

  async watch(slug: string, res: Response): Promise<void> {
    const [e] = await this.db.select({ id: events.id }).from(events).where(and(eq(events.slug, slug.toLowerCase()), isNotNull(events.publishedAt)));
    if (!e) throw new NotFoundException('There\'s no event at this address.');
    let w = this.watched.get(e.id);
    if (!w) {
      const made: Watched = { viewers: new Set(), last: null, timer: null, busy: null, again: false, off: this.bus.on(e.id, () => { made.timer ??= setTimeout(() => { made.timer = null; void this.refresh(e.id, made); }, EVERY_MS); }) };
      this.watched.set(e.id, w = made);
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    res.write(': open\n\n');
    const at = w;
    const ping = setInterval(() => res.write(': ping\n\n'), PING_MS);
    res.on('close', () => {
      clearInterval(ping);
      at.viewers.delete(res);
      if (at.viewers.size || this.watched.get(e.id) !== at) return;
      this.watched.delete(e.id);
      at.off();
      if (at.timer) clearTimeout(at.timer);
    });
    if (at.last) send(res, at.last);
    at.viewers.add(res);
    // The first one watching: work it out (they get it with everyone else).
    if (!at.last) await this.refresh(e.id, at);
  }

  /** One at a time; a change while it's being worked out means doing it once more. */
  private refresh(id: string, w: Watched): Promise<void> {
    if (w.busy) { w.again = true; return w.busy; }
    w.busy = (async () => {
      do {
        w.again = false;
        try {
          const b = await this.workOut(id), was = w.last;
          if (!b) { for (const v of w.viewers) { v.write('event: gone\ndata: {}\n\n'); v.end(); } return; }
          w.last = b;
          const same = new Map(was?.classes.map((c) => [c.classId, JSON.stringify(c)]));
          const changed = b.classes.filter((c) => same.get(c.classId) !== JSON.stringify(c));
          const head = (x: Whole | null) => x && JSON.stringify({ ...x, classes: [] });
          if (!changed.length && head(b) === head(was)) continue;
          for (const v of w.viewers) send(v, { ...b, classes: changed });
        } catch {
          // The database is away for a moment: try again soon, as long as anyone is watching.
          if (this.watched.get(id) === w) w.timer ??= setTimeout(() => { w.timer = null; void this.refresh(id, w); }, 3_000);
        }
      } while (w.again);
    })().finally(() => { w.busy = null; });
    return w.busy;
  }

  private async workOut(eventId: string): Promise<Whole | null> {
    const [e] = await this.db.select().from(events).where(eq(events.id, eventId));
    if (!e?.publishedAt) return null;
    const none: Whole = { laptop: !!e.downloadedAt, run: null, how: 'run', gates: 0, splits: [], order: [], classes: [] };
    if (e.downloadedAt) return none;
    const d = await this.race.detail(eventId);
    const setId = boardRun(d);
    if (!setId) return none;
    const start = d.points.find((p) => p.role === 'start'), points = d.points.filter((p) => p.role === 'split');
    const [cells, names] = await Promise.all([
      this.db.select({ runId: runTimes.runId, pointId: runTimes.pointId, at: runTimes.at, time: runTimes.time, received: impulses.receivedAt }).from(runTimes)
        .innerJoin(runs, eq(runs.id, runTimes.runId)).leftJoin(crossings, eq(crossings.id, runTimes.crossingId)).leftJoin(impulses, eq(impulses.seq, crossings.usedSeq))
        .where(and(eq(runs.setId, setId), isNotNull(runTimes.time), isNotNull(runTimes.at))),
      e.hideNames ? null : publicNames(this.db, eventId),
    ]);
    const decimals = (t: string | null) => tryParseTimeOfDay(t ?? '')?.decimals ?? 0;
    const cell = new Map(cells.map((c) => [`${c.runId}|${c.pointId}`, c]));
    const startOf = (runId: string) => (start ? cell.get(`${runId}|${start.id}`) : undefined);
    /** The instant they started: when the start's impulse arrived, or from the event's running clock (a time keyed in). */
    const startedAt = (runId: string): number | null => {
      const s = startOf(runId);
      if (!s) return null;
      if (s.received) return s.received.getTime();
      return e.clockRefTod === null || e.clockRefMs === null ? null : e.clockRefMs + Number(s.at! - e.clockRefTod) / 1000;
    };
    const splits = new Map(d.runs.filter((r) => r.setId === setId).map((r) => {
      const s = startOf(r.id);
      return [r.id, points.map((p) => { const c = cell.get(`${r.id}|${p.id}`); return s && c && c.at! > s.at! ? formatSeconds({ micros: c.at! - s.at!, decimals: Math.max(decimals(s.time), decimals(c.time)) }) : null; })] as const;
    }));
    const b = liveBoard(d, setId, points.map((p) => p.name), splits);
    const run = new Map(d.runs.map((r) => [r.id, r]));
    const who = (runId: string) => { const r = run.get(runId)!; return { bib: r.bib, name: names && (names.get(r.paddlerId) ?? ''), club: r.club }; };
    return {
      ...none, how: b.how, gates: b.gates, splits: b.splits, run: { id: setId, name: d.sets.find((s) => s.id === setId)!.name, live: d.event.liveSetId === setId }, order: b.classes.map((c) => c.classId),
      classes: b.classes.map((c): BoardClassView => ({
        classId: c.classId,
        boats: c.boats.map((x) => ({ ...x, ...who(x.runId), sched: run.get(x.runId)!.sched, startedAt: x.state === 'course' ? startedAt(x.runId) : null })),
        rows: c.rows.map((x) => ({ ...x, ...who(x.runId) })),
      })),
    };
  }
}

function send(res: Response, b: Whole): void {
  res.write(`event: board\ndata: ${JSON.stringify({ now: Date.now(), ...b } satisfies PublicBoard)}\n\n`);
}
