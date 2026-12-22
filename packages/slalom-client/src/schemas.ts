import { z } from 'zod';

// The slalom app's API. Every value people can change is a cell with a version: a change names
// the cell, the new value and the version the person saw (docs/slalom-plan.md).

export const Id = z.uuid();
export const Version = z.int().min(1);
/** A position in cell_history, as a decimal string: "everything I've seen". */
export const HistorySeq = z.string().regex(/^\d{1,19}$/);

export const Role = z.enum(['start', 'split', 'finish']);
export type Role = z.infer<typeof Role>;
export const ChannelRef = z.object({ uploaderId: z.uuid(), channel: z.string().trim().min(1).max(16) });
export type ChannelRef = z.infer<typeof ChannelRef>;
export const RunStatus = z.enum(['', 'DNS', 'DNF', 'DSQ']);
export type RunStatus = z.infer<typeof RunStatus>;
export const GateKind = z.enum(['down', 'up']);

const Name = z.string().trim().min(1).max(80);
/** A time of day for a scheduled start: 10:00, 10:00:00 or 10:00:00.5. '' for none. */
export const Sched = z.string().trim().regex(/^(\d{1,2}:\d{2}(:\d{2}(\.\d+)?)?)?$/, 'A start time looks like 10:00 or 10:00:30');
export const Bib = z.string().trim().regex(/^[A-Za-z0-9-]{1,12}$/, 'A bib is 1 to 12 letters, digits or -');

export const EventSummary = z.object({
  id: z.string(),
  name: z.string(),
  date: z.string().nullable(),
  timeZone: z.string().nullable(),
  liveSetId: z.string().nullable(),
  createdBy: z.string(),
  createdAt: z.string(),
  version: z.int(),
  liveVersion: z.int(),
});
export type EventSummary = z.infer<typeof EventSummary>;

export const TimingPoint = z.object({
  id: z.string(), name: z.string(), role: Role, channels: z.array(ChannelRef), position: z.number(), version: z.int(),
});
export type TimingPoint = z.infer<typeof TimingPoint>;

export const SlalomClass = z.object({ id: z.string(), name: z.string(), position: z.number(), version: z.int() });
export type SlalomClass = z.infer<typeof SlalomClass>;

export const Gate = z.object({ number: z.int().min(1).max(40), kind: GateKind });
export type Gate = z.infer<typeof Gate>;
export const Section = z.object({ number: z.int().min(1).max(40), first: z.int().min(1).max(40), last: z.int().min(1).max(40) });
export type Section = z.infer<typeof Section>;

export const RunSet = z.object({
  id: z.string(), name: z.string(), position: z.number(), version: z.int(), courseVersion: z.int(),
  gates: z.array(Gate), sections: z.array(Section),
});
export type RunSet = z.infer<typeof RunSet>;

export const RunVersions = z.object({
  order: z.int(), bib: z.int(), name: z.int(), club: z.int(), class: z.int(), sched: z.int(), label: z.int(), status: z.int(), note: z.int(),
});
export const Run = z.object({
  id: z.string(),
  setId: z.string(),
  bib: z.string(),
  paddlerId: z.string(),
  name: z.string(),
  club: z.string(),
  classId: z.string().nullable(),
  sched: z.string(),
  label: z.string(),
  status: RunStatus,
  note: z.string(),
  /** Each field's version (name and club are the paddler's, shared by all their runs). */
  versions: RunVersions,
});
export type Run = z.infer<typeof Run>;

/** Everything about an event the run sheet needs. `historySeq`: the newest change included. */
export const EventDetail = z.object({
  event: EventSummary,
  points: z.array(TimingPoint),
  classes: z.array(SlalomClass),
  sets: z.array(RunSet),
  /** Every set's runs, each set in start order. */
  runs: z.array(Run),
  historySeq: HistorySeq,
});
export type EventDetail = z.infer<typeof EventDetail>;

// ---------- requests ----------

export const CreateEventRequest = z.object({
  name: Name,
  date: z.iso.date().optional(),
  timeZone: z.string().max(64).optional(),
  /** Copy another event's timing points, classes and sets (with their courses), never its runs. */
  copyFrom: z.uuid().optional(),
});
export type CreateEventRequest = z.input<typeof CreateEventRequest>;

/** Change one cell: which field, the new value, and the version you saw. */
export const CellChange = z.object({ field: z.string().min(1).max(20), value: z.unknown(), version: Version });
export type CellChange = z.infer<typeof CellChange>;

export const SetLiveRequest = z.object({ setId: z.uuid().nullable(), version: Version });

export const CreatePointRequest = z.object({ name: Name, role: Role, channels: z.array(ChannelRef).max(8).default([]) });
export type CreatePointRequest = z.input<typeof CreatePointRequest>;

export const CreateClassRequest = z.object({ name: z.string().trim().min(1).max(24) });

export const Course = z.object({
  /** A number of gates (all downstream), or each gate. */
  gates: z.union([z.int().min(0).max(40), z.array(Gate).max(40)]),
  /** Each section's first and last gate; none means one section for the whole course. */
  sections: z.array(z.object({ first: z.int().min(1).max(40), last: z.int().min(1).max(40) })).max(40).default([]),
});
export type Course = z.input<typeof Course>;

export const CopyCompetitors = z.object({
  setId: z.uuid(),
  /** Same start order, or reversed. (By results comes with times.) */
  order: z.enum(['start', 'reverse']).default('start'),
  /** Keep each run's bib, or number them afresh from firstBib. */
  bibs: z.enum(['keep', 'fresh']).default('keep'),
  firstBib: z.int().min(0).max(999999).default(1),
});

export const CreateSetRequest = z.object({
  name: z.string().trim().min(1).max(40),
  course: Course.optional(),
  /** The new set's competitors from another set of this event. */
  copyFrom: CopyCompetitors.optional(),
});
export type CreateSetRequest = z.input<typeof CreateSetRequest>;

export const SetCourseRequest = Course.extend({ version: Version });
export type SetCourseRequest = z.input<typeof SetCourseRequest>;

export const EntryRow = z.object({
  bib: z.string().trim().max(12).default(''),
  name: z.string().trim().min(1).max(60),
  club: z.string().trim().max(60).default(''),
  /** A class name; a new one is added to the event. */
  cls: z.string().trim().max(24).default(''),
  sched: Sched.default(''),
  label: z.string().trim().max(24).default(''),
});
export type EntryRow = z.input<typeof EntryRow>;

/** Add runs to the end of a set: pasted text (from Excel) or rows. Rows with no bib are numbered from firstBib (or after the set's highest). */
export const AddRunsRequest = z.object({
  text: z.string().max(500_000).optional(),
  rows: z.array(EntryRow).max(2000).optional(),
  firstBib: z.int().min(0).max(999999).optional(),
  /** Bibs to skip when numbering, e.g. "7, 12, 20-25". */
  missing: z.string().max(400).default(''),
}).refine((r) => !!r.text !== !!r.rows, { message: 'Send the pasted text or rows, not both' });
export type AddRunsRequest = z.input<typeof AddRunsRequest>;

export const AddRunsResponse = z.object({
  runs: z.array(Run),
  classesAdded: z.array(SlalomClass),
  /** Lines already in the set (same bib and start time) or unreadable. */
  skipped: z.int(),
});
export type AddRunsResponse = z.infer<typeof AddRunsResponse>;

export const MoveRunRequest = z.object({ to: z.int().min(0), version: Version });

/** Changes to many runs at once carry `seen`: refused if anyone else changed those cells since. */
export const RenumberRequest = z.object({
  fromRunId: z.uuid(), first: z.int().min(0).max(999999), missing: z.string().max(400).default(''), seen: HistorySeq,
});
export const StartTimesRequest = z.object({
  fromRunId: z.uuid(),
  /** The first start, e.g. 10:00 or 10:00:00. */
  first: z.string().trim().min(4).max(12),
  /** Between starts: minutes and seconds, e.g. 1:00 or 0:45. */
  interval: z.string().trim().min(1).max(8),
  seen: HistorySeq,
});
export const DelayRequest = z.object({
  fromRunId: z.uuid(),
  /** How long: minutes and seconds, e.g. 2:00; -1:00 for earlier. */
  by: z.string().trim().min(1).max(9),
  seen: HistorySeq,
});

/** What changed (bulk changes). */
export const ChangesResponse = z.object({ changed: z.int(), historySeq: HistorySeq });
export type ChangesResponse = z.infer<typeof ChangesResponse>;

// ---------- refusals ----------

/** 409 for a single cell: someone changed it since you saw it. Shows what it is now. */
export const CellConflict = z.object({
  message: z.string(),
  current: z.object({ value: z.unknown(), version: z.int(), by: z.string().nullable(), at: z.string().nullable() }),
});
export type CellConflict = z.infer<typeof CellConflict>;

/** 409 for a change to many cells: who changed which of them since `seen`. */
export const StaleConflict = z.object({ message: z.string(), by: z.array(z.string()), historySeq: HistorySeq });
