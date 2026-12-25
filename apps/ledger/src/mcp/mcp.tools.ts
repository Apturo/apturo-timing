import { randomUUID } from 'node:crypto';
import { HttpException, Logger } from '@nestjs/common';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { User } from '@apturo-timing/auth';
import { formatSeconds, tryParseTimeOfDay } from '@apturo-timing/exact-time';
import { ESTIMATED_FLAG, isTestImpulse } from '@apturo-timing/ledger-client';
import {
  Action, AddPersonRequest, type ArchivedSet, CreateEventRequest, elapsed, foldLog, fromLedger, newRowsOnly, orderWarnings, replay, type Row,
  runLabels, type RunSet, type SheetImpulse, type SheetState, Timeline,
} from '@apturo-timing/race-sheet';
import { z, ZodError } from 'zod';
import type { Actor } from '../console/console.service.js';
import { ConsoleService } from '../console/console.service.js';
import { EventPeopleService, type Who } from '../console/event-people.service.js';
import { SitesService } from '../console/sites.service.js';
import { Limits } from '../common/limits.js';
import { UploadersService } from '../uploaders/uploaders.service.js';

/** Who is calling, worked out by the controller from the key (network mode) or the URL (local mode). */
export interface McpCaller {
  who: Who;
  user: User | null;
  actor: Actor;
  /** Read-only keys get only the reading tools. */
  readOnly: boolean;
  /** The console's address, for links to events. */
  origin: string;
  local: boolean;
}

export interface McpServices {
  console: ConsoleService;
  people: EventPeopleService;
  sites: SitesService;
  uploaders: UploadersService;
  limits: Limits;
}

const log = new Logger('MCP');

const RESULTS_NOTE = 'Elapsed times are raw, without penalties. Times are exactly as the timing device recorded them; nothing is rounded.';

/** get_results for an archived event: the same shape, with Start and Finish only. */
function archivedResults(set: ArchivedSet) {
  const kindNote = { backup: 'backup channel', button: 'manual (button or tap)', hand: 'keyed in by hand' } as const;
  return {
    set: { id: set.id, name: set.name },
    columns: ['Start', 'Finish'],
    note: `${RESULTS_NOTE} This event is archived, so splits are no longer kept.`,
    runs: set.rows.map((r) => {
      const notes: string[] = [];
      for (const [c, t] of [['Start', r.start], ['Finish', r.finish]] as const) if (t && t.kind !== 'primary') notes.push(`${c}: ${kindNote[t.kind]}`);
      if (r.note === 'CHECK') notes.push('CHECK: finish before start');
      if (r.note === 'no start') notes.push('Start: probably missed');
      return {
        bib: r.bib, name: r.name, run: r.run || null, status: r.status || null,
        times: { Start: r.start?.time ?? null, Finish: r.finish?.time ?? null }, elapsedSeconds: r.elapsed,
        ...(notes.length ? { notes } : {}),
      };
    }),
  };
}

const INSTRUCTIONS = `Apturo timing: start lists and results for timed races (canoe slalom and other sports).

An event is one race day. It has sets of runs (Heats, Semi-finals, Finals...), each with its own start list: one row per run, with a bib, the competitor's name, a scheduled start time (time of day) and an optional run label such as Rerun. A bib can appear more than once in a set (two runs each).

Typical work: the user gives a list of competitors (often from a spreadsheet) and asks for a set; use create_set. After a round, get_results gives each run's times and elapsed time in seconds. These are raw times WITHOUT penalties: ranking, penalties and who goes through are worked out from the user's own spreadsheet or by you with the user, then the next round's start list goes in with create_set.

Running the race (placing, voiding or moving times, making a set live) is done by people in the Apturo console, not here. Changes made here appear live in the console, recorded under the user's name, and can be undone there. Rows that already have times are never removed or changed here, except for correcting a competitor's name.`;

// ---------- small helpers ----------

const json = (v: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(v, null, 1) }] });

function errorText(e: unknown): string {
  if (e instanceof HttpException) {
    const r = e.getResponse();
    const m = typeof r === 'object' && r && 'message' in r ? (r as { message: unknown }).message : e.message;
    return Array.isArray(m) ? m.join('; ') : String(m);
  }
  if (e instanceof ZodError) return e.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ');
  if (e instanceof ToolError) return e.message;
  log.error(e);
  return 'Something went wrong on the ledger. Try again, or use the console.';
}

class ToolError extends Error {}

/** Run a tool, turning refusals into a message the assistant can pass on. */
async function run(fn: () => Promise<unknown>) {
  try {
    return json(await fn());
  } catch (e) {
    return { isError: true, content: [{ type: 'text' as const, text: errorText(e) }] };
  }
}

/** "10:02" -> "10:02:00"; '' stays ''. Throws on anything that isn't a time of day. */
function startTime(s: string | undefined, bib: string): string {
  const t = (s ?? '').trim();
  if (!t) return '';
  const full = /^\d{1,2}:\d{2}$/.test(t) ? t + ':00' : t;
  if (!/^\d{1,2}:\d{2}:\d{2}(\.\d+)?$/.test(full) || !tryParseTimeOfDay(full)) throw new ToolError(`Bib ${bib}: start times are times of day such as 10:02:00, not "${t}"`);
  return full;
}

const Competitor = z.object({
  bib: z.string().trim().min(1).max(12).describe('Bib number (or code), e.g. "14"'),
  name: z.string().trim().max(60).optional().describe("Competitor's name, e.g. \"Jane Smith\""),
  start: z.string().trim().max(16).optional().describe('Scheduled start, a time of day such as "10:02:00"'),
  run: z.string().trim().max(24).optional().describe('Run label such as "Rerun". Leave out normally: repeated bibs are numbered run 1, run 2 automatically'),
});
type Competitor = z.infer<typeof Competitor>;

const toRow = (c: Competitor) => ({ id: randomUUID(), bib: c.bib, name: c.name ?? '', sched: startTime(c.start, c.bib), label: c.run ?? '' });

const EventId = z.string().uuid().describe('The event id, from list_events');
const SetRef = z.string().trim().min(1).max(60).describe('The set, by name (e.g. "Heats") or id');

function findSet(state: SheetState, ref: string): RunSet {
  const byId = state.sets.find((s) => s.id === ref);
  if (byId) return byId;
  const named = state.sets.filter((s) => s.name.toLowerCase() === ref.trim().toLowerCase());
  if (named.length === 1) return named[0]!;
  const names = state.sets.map((s) => `"${s.name}"`).join(', ') || 'none yet';
  throw new ToolError(named.length > 1 ? `More than one set is called "${ref}": use its id (from get_event)` : `No set "${ref}" in this event. Its sets: ${names}.`);
}

// ---------- the server ----------

export function buildMcpServer(caller: McpCaller, s: McpServices): McpServer {
  const server = new McpServer({ name: 'apturo-timing', version: '1.0.0' }, { instructions: INSTRUCTIONS });
  const viewer = caller.user ? { kind: 'user' as const, user: caller.user } : { kind: 'local' as const };
  const link = (id: string) => `${caller.origin}/#/events/${id}`;

  const load = async (eventId: string, need: 'view' | 'run' | 'lead') => {
    await s.people.require(eventId, caller.who, need);
    const d = await s.console.get(eventId);
    return { d, state: foldLog(d.actions) };
  };

  /** Every impulse the event can see, in order, on the event's running clock. */
  const impulsesOf = async (eventId: string): Promise<SheetImpulse[]> => {
    const timeline = new Timeline();
    const out: SheetImpulse[] = [];
    let after = 0n;
    for (;;) {
      const page = await s.console.impulses(eventId, after, 1000);
      // Test impulses (an uploader's Test button) never go on a sheet.
      for (const i of page) if (!isTestImpulse(i)) out.push(fromLedger(i, timeline));
      if (page.length < 1000) return out;
      after = BigInt(page.at(-1)!.seq);
    }
  };

  /** Rows with times, a status or a lock: never removed or replaced from here. */
  const withData = (state: SheetState, setId: string, imps: SheetImpulse[]) => {
    const R = replay(state, setId, imps);
    return { R, has: (r: Row) => r.locked || !!r.status || R.columns.some((c) => R.cell(r.id, c.id)) };
  };

  const act = (eventId: string, actions: z.input<typeof Action>[]) => {
    const parsed = actions.map((a) => Action.parse(a));
    return s.console.act(eventId, caller.actor, parsed.length === 1 ? parsed[0]! : Action.parse({ type: 'many', actions: parsed }), caller.who);
  };

  // ----- reading -----

  server.registerTool('list_events', {
    title: 'List events',
    description: 'Events (race days) you are on, newest first, with their state (upcoming, in progress, finished) and site. Optionally filter by text in the name or site.',
    inputSchema: { search: z.string().trim().max(60).optional().describe('Text to look for in the event or site name') },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, ({ search }) => run(async () => {
    const q = search?.toLowerCase();
    const list = (await s.console.list(caller.who, false))
      .filter((e) => !q || e.name.toLowerCase().includes(q) || (e.siteName ?? '').toLowerCase().includes(q))
      .slice(0, 50);
    return list.map((e) => ({ id: e.id, name: e.name, date: e.date, state: e.state, ...(e.archivedAt ? { archived: true } : {}), site: e.siteName, yourRole: e.myRole, setIsLive: !!e.liveSetId, url: link(e.id) }));
  }));

  server.registerTool('get_event', {
    title: 'Get an event',
    description: "One event: its sets (with how many runs each and which is live), its columns (start, splits, finish) and its timing devices' status.",
    inputSchema: { eventId: EventId },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, ({ eventId }) => run(async () => {
    const { d, state } = await load(eventId, 'view');
    const e = d.event;
    const ups = e.uploaderIds.length ? await s.uploaders.list(viewer, e.uploaderIds) : [];
    const upName = new Map(ups.map((u) => [u.id, u.name]));
    const live = state.live.at(-1)?.setId ?? null;
    return {
      id: e.id, name: e.name, date: e.date, state: e.state, site: e.siteName, timeZone: e.timeZone, url: link(e.id),
      ...(d.archive ? { archived: `${d.archive.archivedAt}: only each run's start, finish and elapsed time are kept (no splits), and it can't be changed` } : {}),
      sets: state.sets.map((x) => ({ id: x.id, name: x.name, runs: x.rows.length, live: !d.archive && x.id === live })),
      // No layout yet means one column per channel, as each first fires.
      columns: d.archive ? [{ name: 'Start', role: 'start' }, { name: 'Finish', role: 'finish' }] : (state.columns ?? []).filter((c) => !c.hidden).map((c) => ({
        name: c.name, role: c.role,
        channels: c.channels.map((k) => `${upName.get(k.uploaderId) ?? 'device'} ${k.channel}`),
      })),
      timingDevices: ups.map((u) => ({
        name: u.name, online: u.status?.online ?? false, lastCheckIn: u.status?.checkedInAt ?? null,
        missedImpulses: (u.status?.missed ?? []).map((m) => (m.from === m.to ? `#${m.from}` : `#${m.from}-#${m.to}`)),
      })),
    };
  }));

  server.registerTool('get_start_list', {
    title: 'Get a start list',
    description: "A set's start list in start order: row id, bib, name, run label, scheduled start, status (DNS/DNF) and whether the row is locked (its times were copied).",
    inputSchema: { eventId: EventId, set: SetRef },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, ({ eventId, set }) => run(async () => {
    const { state } = await load(eventId, 'view');
    const st = findSet(state, set);
    const runs = runLabels(st.rows);
    return {
      set: { id: st.id, name: st.name },
      rows: st.rows.map((r) => ({ rowId: r.id, bib: r.bib, name: r.name, run: runs.get(r.id) || null, start: r.sched || null, status: r.status || null, locked: r.locked })),
    };
  }));

  server.registerTool('get_results', {
    title: 'Get results',
    description: "A set's runs in start order with each column's time of day and the elapsed time (finish minus start) in seconds, at the device's full precision. No penalties and no ranks: rank with the user's penalties. Notes flag times keyed in by hand or from a backup beam or button, and times to check.",
    inputSchema: { eventId: EventId, set: SetRef },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, ({ eventId, set }) => run(async () => {
    const { d, state } = await load(eventId, 'view');
    const st = findSet(state, set);
    if (d.archive) return archivedResults(d.archive.sets.find((x) => x.id === st.id) ?? { id: st.id, name: st.name, rows: [] });
    const R = replay(state, st.id, await impulsesOf(eventId));
    const cols = R.columns.filter((c) => !c.hidden && c.role !== 'ignored');
    const runs = runLabels(st.rows);
    const kindNote = { backup: 'backup channel', button: 'manual (button or tap)', hand: 'keyed in by hand' } as const;
    return {
      set: { id: st.id, name: st.name },
      columns: cols.map((c) => c.name),
      note: RESULTS_NOTE,
      runs: st.rows.map((r) => {
        const notes: string[] = [];
        const times: Record<string, string | null> = {};
        for (const c of cols) {
          const g = R.cell(r.id, c.id);
          times[c.name] = g ? g.time.text : null;
          if (g && g.kind !== 'primary') notes.push(`${c.name}: ${kindNote[g.kind]}`);
          if (g && !g.hand && g.used.flags.includes(ESTIMATED_FLAG)) notes.push(`${c.name}: estimated by the camera, which lost sight of them at the line`);
        }
        for (const [colId, w] of orderWarnings(R, r, cols)) {
          const c = cols.find((x) => x.id === colId);
          notes.push(`${c?.name ?? 'time'}: ${w.kind === 'missed' ? 'probably missed' : 'out of order'}`);
        }
        const el = elapsed(R, r.id);
        if (el && el.micros < 0n) notes.push('CHECK: finish before start');
        const status = r.status || (R.dns.has(r.id) ? 'DNS' : null);
        return {
          bib: r.bib, name: r.name, run: runs.get(r.id) || null, status,
          times, elapsedSeconds: el && el.micros >= 0n ? formatSeconds(el) : null,
          ...(notes.length ? { notes: [...new Set(notes)] } : {}),
        };
      }),
    };
  }));

  server.registerTool('list_sites', {
    title: 'List sites',
    description: 'Sites (courses) with their configurations. A new event at a site starts with its own copy of a configuration: the timing devices, columns and channels.',
    inputSchema: { search: z.string().trim().max(60).optional().describe('Text to look for in the site name') },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, ({ search }) => run(async () => {
    const q = search?.toLowerCase();
    return (await s.sites.list(caller.who))
      .filter((x) => !q || x.name.toLowerCase().includes(q))
      .map((x) => ({ id: x.id, name: x.name, timeZone: x.timeZone, configurations: x.configs }));
  }));

  if (caller.readOnly) return server;

  // ----- changing -----

  server.registerTool('create_event', {
    title: 'Create an event',
    description: 'Create an event (one race day) and lead it. Give a site and one of its configurations (from list_sites) so the timing is already set up, or copy the setup of an earlier event. Start lists and times are never copied.',
    inputSchema: {
      name: z.string().trim().min(1).max(120).describe('e.g. "Club race, March"'),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('YYYY-MM-DD'),
      siteId: z.string().uuid().optional(),
      configurationId: z.string().uuid().optional().describe("One of the site's configurations"),
      copyFromEventId: z.string().uuid().optional().describe("Copy this earlier event's setup instead"),
      timeZone: z.string().max(60).optional().describe('IANA time zone, e.g. Pacific/Auckland, if there is no site'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, (a) => run(async () => {
    const body = CreateEventRequest.parse({ name: a.name, date: a.date, siteId: a.siteId, configId: a.configurationId, copyFrom: a.copyFromEventId, timeZone: a.timeZone });
    if (body.copyFrom) await s.people.require(body.copyFrom, caller.who, 'view');
    await s.limits.check('events', caller.user);
    const d = await s.console.create(body, caller.actor, caller.who);
    return { eventId: d.event.id, name: d.event.name, date: d.event.date, site: d.event.siteName, url: link(d.event.id) };
  }));

  server.registerTool('create_set', {
    title: 'Create a set with its start list',
    description: 'Add a set of runs (e.g. "Heats", "Semi-finals", "Finals") to an event, with its start list in start order. Each competitor needs a bib; name and scheduled start are optional. List a bib twice for two runs. Work out start times (e.g. a minute apart) and order yourself before calling.',
    inputSchema: {
      eventId: EventId,
      name: z.string().trim().min(1).max(60).describe('The set name, e.g. "Semi-finals"'),
      competitors: z.array(Competitor).max(2000).describe('In start order'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, ({ eventId, name, competitors }) => run(async () => {
    const { state } = await load(eventId, 'run');
    if (state.sets.some((x) => x.name.toLowerCase() === name.toLowerCase())) throw new ToolError(`This event already has a set called "${name}". Use add_to_start_list to add to it, or pick another name.`);
    const setId = randomUUID();
    await act(eventId, [{ type: 'set.add', setId, name, rows: competitors.map(toRow) }]);
    return { setId, name, runs: competitors.length, url: link(eventId), next: 'Someone presses Make live in the console when this set starts.' };
  }));

  server.registerTool('add_to_start_list', {
    title: 'Add to a start list',
    description: 'Add competitors to a set. "append" adds them after the existing rows (e.g. second-run bibs). "replace" removes the rows that have no times, status or lock yet and adds these after the rows with times. A competitor whose bib and start time are already in the list is skipped.',
    inputSchema: {
      eventId: EventId,
      set: SetRef,
      competitors: z.array(Competitor).min(1).max(2000).describe('In start order'),
      mode: z.enum(['append', 'replace']).default('append'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  }, ({ eventId, set, competitors, mode }) => run(async () => {
    const { state } = await load(eventId, 'run');
    const st = findSet(state, set);
    const { has } = withData(state, st.id, await impulsesOf(eventId));
    const rows = competitors.map(toRow);
    const keep = mode === 'replace' ? st.rows.filter(has) : st.rows;
    const add = newRowsOnly(keep, rows) as typeof rows;
    const drop = mode === 'replace' ? st.rows.filter((r) => !has(r)).map((r) => r.id) : [];
    const actions: z.input<typeof Action>[] = [];
    if (drop.length) actions.push({ type: 'rows.remove', setId: st.id, rowIds: drop });
    if (add.length) actions.push({ type: 'rows.add', setId: st.id, at: null, rows: add });
    if (actions.length) await act(eventId, actions);
    return { set: st.name, added: add.length, removed: drop.length, skippedAlreadyListed: rows.length - add.length, keptWithTimes: mode === 'replace' ? keep.length : undefined };
  }));

  server.registerTool('update_rows', {
    title: 'Change start-list rows',
    description: "Change rows in a set: a competitor's name, scheduled start or run label, move a row to a position in the start order, or remove a row. Rows are found by row id (from get_start_list) or by bib when the bib is listed once. Rows with times, a status or a lock can only have their name corrected, and are never removed.",
    inputSchema: {
      eventId: EventId,
      set: SetRef,
      changes: z.array(z.object({
        row: z.string().trim().min(1).max(64).describe('Row id, or a bib listed once in the set'),
        name: z.string().trim().max(60).optional(),
        start: z.string().trim().max(16).optional().describe('New scheduled start, e.g. "10:05:00"; "" clears it'),
        run: z.string().trim().max(24).optional().describe('Run label; "" for automatic numbering'),
        position: z.int().min(1).optional().describe('Move to this position in the start order (1 = first)'),
        remove: z.boolean().optional().describe('Remove the row (only if it has no times, status or lock)'),
      })).min(1).max(500),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  }, ({ eventId, set, changes }) => run(async () => {
    const { state } = await load(eventId, 'run');
    const st = findSet(state, set);
    const { has } = withData(state, st.id, await impulsesOf(eventId));
    const find = (ref: string): Row => {
      const r = st.rows.find((x) => x.id === ref);
      if (r) return r;
      const bibs = st.rows.filter((x) => x.bib === ref);
      if (bibs.length === 1) return bibs[0]!;
      throw new ToolError(bibs.length ? `Bib ${ref} is listed ${bibs.length} times in ${st.name}: use the row id from get_start_list` : `No row "${ref}" in ${st.name}`);
    };
    const order = st.rows.map((r) => r.id);
    const actions: z.input<typeof Action>[] = [];
    const removes: string[] = [];
    const done: string[] = [];
    for (const c of changes) {
      const r = find(c.row);
      const fixed = has(r);
      const patch: { name?: string; sched?: string; label?: string } = {};
      if (c.name !== undefined) patch.name = c.name;
      if (fixed && (c.start !== undefined || c.run !== undefined || c.position !== undefined || c.remove)) {
        throw new ToolError(`Bib ${r.bib} in ${st.name} already has times, a status or a lock: only its name can be changed here. Use the console for anything else.`);
      }
      if (c.start !== undefined) patch.sched = startTime(c.start, r.bib);
      if (c.run !== undefined) patch.label = c.run;
      if (Object.keys(patch).length) actions.push({ type: 'row.update', setId: st.id, rowId: r.id, patch });
      if (c.position !== undefined) {
        const i = order.indexOf(r.id), j = Math.min(c.position - 1, order.length - 1);
        if (i !== j) {
          order.splice(i, 1);
          order.splice(j, 0, r.id);
          actions.push({ type: 'row.move', setId: st.id, rowId: r.id, delta: j - i });
        }
      }
      if (c.remove) removes.push(r.id);
      done.push(r.bib);
    }
    if (removes.length) actions.push({ type: 'rows.remove', setId: st.id, rowIds: removes });
    if (actions.length) await act(eventId, actions);
    return { set: st.name, changed: done.length, removed: removes.length };
  }));

  server.registerTool('rename_set', {
    title: 'Rename a set',
    description: 'Rename a set of runs, e.g. "Heats" to "Heats (K1)".',
    inputSchema: { eventId: EventId, set: SetRef, name: z.string().trim().min(1).max(60) },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, ({ eventId, set, name }) => run(async () => {
    const { state } = await load(eventId, 'run');
    const st = findSet(state, set);
    await act(eventId, [{ type: 'set.rename', setId: st.id, name }]);
    return { setId: st.id, name };
  }));

  if (!caller.local) {
    server.registerTool('invite_people', {
      title: 'Invite people to an event',
      description: 'Add people to an event by email, as officials (run the race sheet) or leads (also manage people). People with an account are added at once; others get an email invitation. Only the event\'s leads can do this.',
      inputSchema: {
        eventId: EventId,
        people: z.array(z.object({ email: z.string().trim().max(200), role: z.enum(['official', 'lead']).default('official') })).min(1).max(20),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    }, ({ eventId, people }) => run(async () => {
      s.people.networkOnly();
      await s.people.require(eventId, caller.who, 'lead');
      await s.limits.check('invites', caller.user, people.length);
      const out = [];
      for (const p of people) {
        const r = await s.people.add(eventId, AddPersonRequest.parse({ email: p.email, role: p.role }), caller.who);
        out.push({
          email: p.email, role: p.role,
          result: r.added ? 'added (they already have an account)' : r.invited?.emailed ? 'invited by email' : `invitation not emailed${r.invited?.emailError ? `: ${r.invited.emailError}` : ''}`,
        });
      }
      return out;
    }));
  }

  return server;
}
