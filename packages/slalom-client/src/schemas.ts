import { z } from 'zod';
import { RaceTypeId, EventPage } from './entries.js';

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
  /** Network mode, in the events list: your role on it (null for an operator who isn't on it). */
  myRole: z.enum(['lead', 'official']).nullable().optional(),
  /** Where it's raced (a site in the ledger), and the site's setup its timing points came from. */
  siteId: z.string().nullable().default(null),
  siteName: z.string().nullable().default(null),
  configId: z.string().nullable().default(null),
  configName: z.string().nullable().default(null),
  configVersion: z.int().nullable().default(null),
  /** Its event page's short address, and whether it's on the public events list. */
  slug: z.string().nullable().default(null),
  published: z.boolean().default(false),
  /** Crowd judging: a gate's penalty is the majority of everyone's marks. Off: the last entry counts. */
  crowdJudging: z.boolean().default(false),
  crowdVersion: z.int().default(1),
  /** The kind of race: how its runs count (null: not said). */
  raceType: RaceTypeId.nullable().default(null),
  /** Locked: the race's results are final, and nothing in it changes until a lead unlocks it. */
  lockedAt: z.string().nullable().default(null),
  lockedBy: z.string().nullable().default(null),
});
export type EventSummary = z.infer<typeof EventSummary>;

/** A race in the races list, with what the list says about it. */
export const RaceListItem = EventSummary.extend({
  endDate: z.string().nullable().default(null),
  venue: z.string().default(''),
  /** Online entries: when they close (null: none taken), whether they're open now, and how many are in. */
  entriesCloseAt: z.string().nullable().default(null),
  entriesState: z.enum(['none', 'open', 'closed']).default('none'),
  entered: z.int().default(0),
  /** How many runs it has, and how many boats are on its longest start list. */
  sets: z.int().default(0),
  boats: z.int().default(0),
});
export type RaceListItem = z.infer<typeof RaceListItem>;

/** A site's saved setup in the ledger (Sites › configurations): its timing points come from its columns. */
export const ConfigRef = z.object({ siteId: z.uuid(), configId: z.uuid() });
export type ConfigRef = z.infer<typeof ConfigRef>;

export const TimingPoint = z.object({
  id: z.string(), name: z.string(), role: Role, channels: z.array(ChannelRef), position: z.number(), version: z.int(),
});
export type TimingPoint = z.infer<typeof TimingPoint>;

/** Who can enter a class (docs/slalom-plan.md, packages/slalom-rules): null limits are no limit. */
export const ClassRule = z.object({
  boat: z.string().trim().min(1).max(8).nullable(),
  category: z.enum(['women', 'men', 'mixed', 'open']).nullable(),
  minAge: z.int().min(0).max(120).nullable(),
  maxAge: z.int().min(0).max(120).nullable(),
  ageBy: z.enum(['year', 'day']),
}).refine((r) => r.minAge === null || r.maxAge === null || r.minAge <= r.maxAge, { message: 'The youngest age is more than the oldest', path: ['minAge'] });
export type ClassRule = z.infer<typeof ClassRule>;

export const SlalomClass = z.object({
  id: z.string(), name: z.string(), position: z.number(), version: z.int(),
  /** Who can enter it (null: anyone), and the most entries it takes (null: no limit). */
  rule: ClassRule.nullable().default(null),
  limit: z.int().nullable().default(null),
});
export type SlalomClass = z.infer<typeof SlalomClass>;

export const Gate = z.object({ number: z.int().min(1).max(40), kind: GateKind });
export type Gate = z.infer<typeof Gate>;
export const Section = z.object({ number: z.int().min(1).max(40), first: z.int().min(1).max(40), last: z.int().min(1).max(40) });
export type Section = z.infer<typeof Section>;

export const RunSet = z.object({
  id: z.string(), name: z.string(), position: z.number(), version: z.int(), courseVersion: z.int(),
  gates: z.array(Gate), sections: z.array(Section),
  /** Locked: no penalty, time, status or start list change until a lead unlocks it. */
  lockedAt: z.string().nullable().default(null), lockedBy: z.string().nullable().default(null),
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

export const TimeKind = z.enum(['primary', 'backup', 'button', 'hand']);
export type TimeKind = z.infer<typeof TimeKind>;
/** How a time got into its cell: the placer (auto), moved or swapped, picked in Recover time, or keyed in. */
export const TimeHow = z.enum(['auto', 'moved', 'recovered', 'keyed']);

/**
 * A run's time at a timing point: a cell with a version (0: it has never had one). `time` is the
 * time of day as the device showed it; `at` its place on the event's running clock (microseconds,
 * carrying on past midnight). `kind` gives the cell's colour; `cleared`: × was pressed, so no
 * automatic time lands in it.
 */
export const RunTime = z.object({
  runId: z.string(),
  pointId: z.string(),
  crossingId: z.string().nullable(),
  time: z.string().nullable(),
  at: z.string().nullable(),
  kind: TimeKind.nullable(),
  how: TimeHow.nullable(),
  cleared: z.boolean(),
  /** The device lost sight of the boat at the line and worked the time out from how it was moving. */
  estimated: z.boolean().optional(),
  version: z.int(),
});
export type RunTime = z.infer<typeof RunTime>;

/**
 * A set's marker at a timing point: the run the next time will land on (null: none waiting; while
 * paused, where it would land: clicking that cell resumes),
 * whether a person moved it there, and whether the point is paused.
 */
export const Marker = z.object({
  setId: z.string(),
  pointId: z.string(),
  runId: z.string().nullable(),
  moved: z.boolean(),
  paused: z.boolean(),
  version: z.int(),
});
export type Marker = z.infer<typeof Marker>;

/** A run's elapsed time (start to finish) in seconds, exact, e.g. 95.432; `hand` if a keyed-in time is in it. */
export const Elapsed = z.object({ runId: z.string(), seconds: z.string(), hand: z.boolean() });

export const PenaltyValue = z.union([z.literal(0), z.literal(2), z.literal(50)]);
export type PenaltyValue = z.infer<typeof PenaltyValue>;

/** One person's entry on a gate for a run (null: they took it back, or emptied the gate). */
export const PenaltyMark = z.object({
  runId: z.string(),
  gate: z.int(),
  /** Whose it is: a person's id, a phone's, a name typed on a laptop, or RULING (slalom-rules) for an official's ruling. */
  judge: z.string(),
  name: z.string(),
  value: PenaltyValue.nullable(),
  /** Where it was entered: `shed` (the timing shed) or `phone`. */
  device: z.string(),
  version: z.int(),
  at: z.string(),
});
export type PenaltyMark = z.infer<typeof PenaltyMark>;

/**
 * A gate's penalty for a run: the last entry (`votes` then holds just that one), or with crowd
 * judging the majority of everyone's marks, the lower value on a tie.
 */
export const GateResult = z.object({
  runId: z.string(),
  gate: z.int(),
  value: PenaltyValue.nullable(),
  votes: z.object({ 0: z.int(), 2: z.int(), 50: z.int() }),
  split: z.boolean(),
  tie: z.boolean(),
  /** An official has ruled on it (crowd judging), whatever the marks say. */
  ruled: z.boolean(),
});
export type GateResult = z.infer<typeof GateResult>;

/**
 * A run's result, worked out when read: Pen, Total (elapsed + Pen, exact), rank in its class within
 * the set, and the gates still to be judged once the boat has gone past them (`waitingOn`: their
 * sections). `provisional`: some gate isn't marked yet.
 */
export const RunResult = z.object({
  runId: z.string(),
  pen: z.int(),
  total: z.string().nullable(),
  rank: z.int().nullable(),
  provisional: z.boolean(),
  outstanding: z.array(z.int()),
  waitingOn: z.array(z.int()),
});
export type RunResult = z.infer<typeof RunResult>;

/** Everything about an event the run sheet needs. `historySeq`: the newest change included. */
export const EventDetail = z.object({
  event: EventSummary,
  points: z.array(TimingPoint),
  classes: z.array(SlalomClass),
  sets: z.array(RunSet),
  /** Every set's runs, each set in start order. */
  runs: z.array(Run),
  /** Cells with a time, or cleared, or changed at some point. */
  times: z.array(RunTime),
  markers: z.array(Marker),
  elapsed: z.array(Elapsed),
  /** Every mark (the timing shed sees them all; judges' phones don't). */
  marks: z.array(PenaltyMark),
  /** Gates with a penalty (0 included). */
  gates: z.array(GateResult),
  results: z.array(RunResult),
  /** The event page's details (null from an older app). */
  page: EventPage.nullable().default(null),
  historySeq: HistorySeq,
});
export type EventDetail = z.infer<typeof EventDetail>;

/** Keys for AI assistants: yours, to use at /mcp. The whole key is shown once, when it's made. */
export const MAX_ASSISTANT_KEYS = 10;
export const AssistantKey = z.object({ id: z.string(), name: z.string(), prefix: z.string(), readOnly: z.boolean(), createdAt: z.string(), lastUsedAt: z.string().nullable() });
export type AssistantKey = z.infer<typeof AssistantKey>;
export const NewAssistantKey = z.object({ key: AssistantKey, secret: z.string() });
export type NewAssistantKey = z.infer<typeof NewAssistantKey>;
export const AssistantKeyRequest = z.object({ name: z.string().trim().min(1).max(40), readOnly: z.boolean().default(false) });

// ---------- requests ----------

export const CreateEventRequest = z.object({
  name: Name,
  date: z.iso.date().optional(),
  timeZone: z.string().max(64).optional(),
  /** Copy another event's timing points, classes and sets (with their courses), never its runs. */
  copyFrom: z.uuid().optional(),
  /** Or take the timing points from a site's setup in the ledger (and the site's time zone). */
  fromConfig: ConfigRef.optional(),
  venue: z.string().trim().max(120).optional(),
  /**
   * Its classes, by name: ready-made ones get their rules, and with copyFrom only the copied
   * race's classes named here come across. Left out: the copied race's, or none.
   */
  classes: z.array(z.string().trim().min(1).max(24)).max(60).optional(),
  /** The kind of race: makes its runs (Heats, Final…), instead of any copied. */
  raceType: RaceTypeId.optional(),
  /** Or how many runs to make (Run 1, Run 2…); with copyFrom, its first ones and then more like its last. */
  runs: z.int().min(0).max(10).optional(),
  /** Gates on each run's course; with copyFrom, left out keeps each run's own course. */
  gates: z.int().min(0).max(40).optional(),
  /** Paddlers enter online until the end of this day where it's held (from when the event page is published). */
  entriesCloseDay: z.iso.date().optional(),
  hideNames: z.boolean().optional(),
  /** The unfinished New race this came from: deleted with it, and refused if it's gone (already made). */
  draftId: z.uuid().optional(),
}).refine((r) => !(r.copyFrom && r.fromConfig), { message: 'Copy another race or use a site\'s setup, not both', path: ['fromConfig'] })
  .refine((r) => r.raceType === undefined || r.runs === undefined, { message: 'Give the race type or a number of runs, not both', path: ['runs'] });
export type CreateEventRequest = z.input<typeof CreateEventRequest>;

/** The New race wizard's answers so far. Nothing is checked until the race is made. */
export const RaceAnswers = z.object({
  name: z.string().max(80).default(''),
  date: z.union([z.literal(''), z.iso.date()]).default(''),
  venue: z.string().max(120).default(''),
  /** A site's setup, an earlier race to copy, or later; null: not chosen yet. */
  timing: z.union([
    z.object({ kind: z.literal('site'), siteId: z.uuid(), configId: z.uuid() }),
    z.object({ kind: z.literal('copy'), eventId: z.uuid().nullable() }),
    z.object({ kind: z.literal('later') }),
  ]).nullable().default(null),
  /** `copied`: the same runs as the copied race. Null: as suggested. */
  raceType: z.union([RaceTypeId, z.literal('copied')]).nullable().default(null),
  /** Null: as suggested (the usual classes, or the copied race's). */
  classes: z.array(z.string().max(24)).max(60).nullable().default(null),
  entries: z.enum(['online', 'lead']).default('online'),
  /** Null: the suggested day. */
  closeDay: z.union([z.literal(''), z.iso.date()]).nullable().default(null),
  hideNames: z.boolean().default(false),
});
export type RaceAnswers = z.infer<typeof RaceAnswers>;
export const RaceDraftRequest = z.object({ step: z.int().min(1).max(6), answers: RaceAnswers });
export type RaceDraftRequest = z.input<typeof RaceDraftRequest>;
export const RaceDraft = z.object({ id: z.string(), step: z.int(), answers: RaceAnswers, updatedAt: z.string() });
export type RaceDraft = z.infer<typeof RaceDraft>;

/** Change one cell: which field, the new value, and the version you saw. */
export const CellChange = z.object({ field: z.string().min(1).max(20), value: z.unknown(), version: Version });
export type CellChange = z.infer<typeof CellChange>;

export const SetLiveRequest = z.object({ setId: z.uuid().nullable(), version: Version });

export const CreatePointRequest = z.object({ name: Name, role: Role, channels: z.array(ChannelRef).max(8).default([]) });
export type CreatePointRequest = z.input<typeof CreatePointRequest>;

export const CreateClassRequest = z.object({
  name: z.string().trim().min(1).max(24),
  /** Who can enter; left out, a ready-made class's rule (K1W U16…) when the name is one. */
  rule: ClassRule.nullable().optional(),
  limit: z.int().min(1).max(10000).nullable().optional(),
});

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
export type CopyCompetitors = z.input<typeof CopyCompetitors>;

/** Fill an empty semi-final or final with who goes through (`promotionList` in slalom-rules works it out). */
export const PromoteRequest = z.object({
  classes: z.array(z.object({ classId: z.uuid().nullable(), count: z.int().min(0).max(1000), /** Runs (from the round before) of those not racing on. */ out: z.array(z.uuid()).max(1000).default([]) })).min(1).max(100),
  first: z.string().regex(/^(([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?)?$/, 'A start time looks like 14:00').default(''),
  /** Minutes between boats, and between classes. */
  every: z.number().min(0.1).max(60).default(1), gap: z.number().min(0).max(600).default(0),
  order: z.enum(['slowest', 'fastest']).default('slowest'),
  /** The runs you saw going through, in start order: refused if the results have changed since. */
  expect: z.array(z.uuid()).max(1000).optional(),
  /** The rule followed, in words, for the race's history. */
  rule: z.string().trim().max(500).optional(),
});
export type PromoteRequest = z.input<typeof PromoteRequest>;
export const UndoPromotion = z.object({ runIds: z.array(z.uuid()).min(1).max(1000) });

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

// ---------- times ----------

const Seq = z.string().regex(/^\d{1,19}$/);

/** Where the next time at a point goes in a set (`runId`), or pause/resume the point. */
export const MarkerRequest = z.object({
  runId: z.uuid().nullable().optional(),
  paused: z.boolean().optional(),
  /** The marker's version you saw (0: never moved). */
  version: z.int().min(0),
}).refine((m) => m.runId !== undefined || m.paused !== undefined, 'Send runId or paused');
export type MarkerRequest = z.input<typeof MarkerRequest>;

/** A time cell and the version you saw (0 if it never had a time). */
export const TimeCell = z.object({ runId: z.uuid(), pointId: z.uuid(), version: z.int().min(0) });
export type TimeCell = z.infer<typeof TimeCell>;

/** Drag a time to another run's cell at the same point; if that cell has a time, the two swap. */
export const MoveTimeRequest = z.object({ from: TimeCell, to: TimeCell });
/** Put a crossing in this cell (optionally using one of its channels, by seq). */
export const RecoverRequest = TimeCell.extend({ crossingId: z.uuid(), seq: Seq.optional() });
/** Key in a backup time: a time of day (10:14:05.31) or a run time (95.31 or 1:35.31). */
export const KeyInRequest = TimeCell.extend({
  time: z.string().trim().min(1).max(20).optional(),
  runTime: z.string().trim().min(1).max(20).optional(),
}).refine((k) => (k.time === undefined) !== (k.runTime === undefined), 'Send a time of day or a run time');
export type KeyInRequest = z.input<typeof KeyInRequest>;

/**
 * Enter a gate's penalty for a run: 0, 2 or 50. The last entry counts, and null empties the gate.
 * With crowd judging it's your own mark: null takes it back, and `version` is your mark's (0 if
 * none), so another device of yours is told.
 */
export const MarkRequest = z.object({
  runId: z.uuid(),
  gate: z.int().min(1).max(40),
  value: PenaltyValue.nullable(),
  version: z.int().min(0),
  device: z.enum(['shed', 'phone']).default('shed'),
});
export type MarkRequest = z.input<typeof MarkRequest>;

/** An official's ruling on a gate, with crowd judging: it counts whatever the marks say. null hands the gate back to the vote. */
export const RulingRequest = MarkRequest.omit({ device: true });
export type RulingRequest = z.input<typeof RulingRequest>;

/** The cells a time change touched, and the newest change after it. */
export const TimesResponse = z.object({ times: z.array(RunTime), historySeq: HistorySeq });
export type TimesResponse = z.infer<typeof TimesResponse>;

/** One channel's impulse in a crossing, for Recover time. */
export const CrossingChannel = z.object({ seq: z.string(), uploaderId: z.string(), channel: z.string(), time: z.string(), kind: TimeKind, used: z.boolean() });
/** A crossing at a point, for Recover time: where it is now (a run, or why on none). */
export const RecoverCrossing = z.object({
  id: z.string(),
  time: z.string(),
  at: z.string(),
  kind: TimeKind,
  voided: z.boolean(),
  runId: z.string().nullable(),
  bib: z.string().nullable(),
  /** Why it's on no run: voided, stopped, paused, no boat waiting, cleared, replaced, cleared on device. */
  unplaced: z.string().nullable(),
  /** Falls between the neighbouring boats' times at this point. */
  between: z.boolean(),
  channels: z.array(CrossingChannel),
  /** Keyed in: what was typed, and by whom. */
  typed: z.string().nullable(),
  keyedBy: z.string().nullable(),
});
export const RecoverList = z.object({ cell: RunTime.nullable(), crossings: z.array(RecoverCrossing) });
export type RecoverList = z.infer<typeof RecoverList>;

export const UndoResponse = z.object({ undone: z.int(), historySeq: HistorySeq });
export type UndoResponse = z.infer<typeof UndoResponse>;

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

// ---------- people (network mode) ----------

export const Me = z.object({
  mode: z.enum(['local', 'network']),
  /** Signed in with Apturo (network mode), or null. `organiser`: on some race as a lead or official (or an operator). */
  person: z.object({ id: z.string(), name: z.string(), email: z.string().nullable(), operator: z.boolean(), organiser: z.boolean().default(false) }).nullable(),
});
export type Me = z.infer<typeof Me>;

export const EventRole = z.enum(['lead', 'official']);
export type EventRole = z.infer<typeof EventRole>;

export const EventPeople = z.object({
  people: z.array(z.object({ personId: z.string(), name: z.string(), role: EventRole, addedAt: z.string(), addedBy: z.string().nullable() })),
  /** The officials' link, if there is one (the whole link is only shown when it's made). */
  link: z.object({ madeBy: z.string(), madeAt: z.string() }).nullable(),
  myRole: EventRole.nullable(),
  operator: z.boolean(),
});
export type EventPeople = z.infer<typeof EventPeople>;

export const NewOfficialsLink = z.object({ url: z.string() });
export type NewOfficialsLink = z.infer<typeof NewOfficialsLink>;

export const JoinRequest = z.object({ token: z.string().min(1).max(100) });
export const JoinResponse = z.object({ eventId: z.string(), eventName: z.string() });
export type JoinResponse = z.infer<typeof JoinResponse>;

export const EventRoleRequest = z.object({ role: EventRole });

// ---------- judges' phones ----------

/** A race's judging link, for its officials: whoever opens it can enter penalties in this race, and nothing else. */
export const Judging = z.object({
  link: z.object({ token: z.string(), madeBy: z.string(), madeAt: z.string() }).nullable(),
  /** Who has joined with it: the gates each has chosen (none yet: empty), and whether their phone is there now. */
  judges: z.array(z.object({ name: z.string(), gates: z.array(z.int()), here: z.boolean() })),
});
export type Judging = z.infer<typeof Judging>;

/** What a judging link is for, before joining. `signIn`: this race asks its judges to sign in with Apturo first. */
export const JudgingLink = z.object({ eventId: z.string(), eventName: z.string(), signIn: z.boolean(), you: z.string().nullable() });
export type JudgingLink = z.infer<typeof JudgingLink>;

/** `name` when not signed in. */
export const JoinJudgingRequest = z.object({ token: z.string().max(80), name: z.string().trim().min(1).max(60).optional() });
/** `pass` is this phone's key to the race's penalties (sent as x-judge-pass). */
export const JoinedJudging = z.object({ eventId: z.string(), eventName: z.string(), name: z.string(), pass: z.string() });
export type JoinedJudging = z.infer<typeof JoinedJudging>;

export const JudgeBoat = z.object({
  runId: z.string(), bib: z.string(), name: z.string().nullable(), cls: z.string().nullable(), sched: z.string().nullable(),
  /** wait: hasn't started. out: not starting. */
  state: z.enum(['wait', 'course', 'done', 'out']),
});
export type JudgeBoat = z.infer<typeof JudgeBoat>;

/** What a judge sees: the run being raced, its boats, and penalties. No times. */
export const JudgeRace = z.object({
  rev: z.string(),
  eventName: z.string(),
  crowd: z.boolean(),
  run: z.object({ id: z.string(), name: z.string(), live: z.boolean(), locked: z.boolean().default(false) }).nullable(),
  gates: z.int(),
  sections: z.array(z.object({ number: z.int(), first: z.int(), last: z.int() })),
  boats: z.array(JudgeBoat),
  /** With crowd judging only your own marks, so everyone judges for themselves; otherwise what each gate says now. */
  marks: z.array(z.object({ runId: z.string(), gate: z.int(), value: PenaltyValue, mine: z.boolean() })),
});
export type JudgeRace = z.infer<typeof JudgeRace>;
/** null: nothing has changed since `rev`. */
export const JudgeRaceResponse = z.object({ race: JudgeRace.nullable() });

/** A phone's marks, oldest first. `agoMs`: how long ago it was tapped (a phone may have had no signal), so a late one doesn't undo a newer entry. */
export const JudgeMarksRequest = z.object({
  marks: z.array(z.object({ runId: z.uuid(), gate: z.int().min(1).max(99), value: PenaltyValue.nullable(), agoMs: z.int().min(0).max(7 * 86_400_000) })).min(1).max(100),
});
export type JudgeMarksRequest = z.infer<typeof JudgeMarksRequest>;
/** Marks that can't be kept (the boat or gate is gone, or the run is locked), with why. The rest are saved. */
export const JudgeMarksResponse = z.object({ refused: z.array(z.object({ runId: z.string(), gate: z.int(), message: z.string(), locked: z.boolean().default(false) })) });

/** Lock a run, or the whole race. `markMissing`: boats with no finish become DNF, and boats with no times DNS, in runs that were raced. */
export const LockRequest = z.object({ markMissing: z.boolean().default(false) });
export type LockRequest = z.infer<typeof LockRequest>;
export const LockResponse = z.object({ dnf: z.int(), dns: z.int() });
export type LockResponse = z.infer<typeof LockResponse>;
