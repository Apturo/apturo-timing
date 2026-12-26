import { sql } from 'drizzle-orm';
import { bigint, bigserial, boolean, date, doublePrecision, index, integer, jsonb, pgSchema, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

/** Everything the slalom app stores lives in its own schema, in its own database. */
export const slalom = pgSchema('slalom');

export interface ClassRuleJson { boat: string | null; category: 'women' | 'men' | 'mixed' | 'open' | null; minAge: number | null; maxAge: number | null; ageBy: 'year' | 'day' }

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
/** A cell's version: the optimistic lock. Every change to the cell adds one. */
const v = (name: string) => integer(name).notNull().default(1);

/**
 * How far the app has read each ledger's impulses: the last seq it handled. On restart it asks
 * the ledger for everything after it, so nothing is missed or handled twice.
 */
export const ledgerCursors = slalom.table('ledger_cursors', {
  ledgerUrl: text('ledger_url').primaryKey(),
  lastSeq: bigint('last_seq', { mode: 'bigint' }).notNull().default(sql`0`),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** One race. `version` covers its details (name, date, time zone); `live_version` which set is live. */
export const events = slalom.table('events', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  date: date('date', { mode: 'string' }),
  timeZone: text('time_zone'),
  liveSetId: uuid('live_set_id'),
  createdBy: text('created_by').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  version: v('version'),
  liveVersion: v('live_version'),
  /** The whole race is locked: its results are final. Kept by triggers (0021_locks.sql), as for a run. */
  lockedAt: ts('locked_at'),
  lockedBy: text('locked_by'),
  /**
   * How a gate's penalty is decided. Off (the usual way): the last entry counts, whoever made it.
   * On: crowd judging, the majority of everyone's marks. Everyone's entries are kept either way,
   * so changing it only changes how they're read.
   */
  crowdJudging: boolean('crowd_judging').notNull().default(false),
  crowdVersion: v('crowd_version'),
  /**
   * The event's running clock (times past midnight carry on): the first impulse's time of day
   * and when it was received. Every later time takes the day that keeps it closest to its receive time.
   */
  clockRefTod: bigint('clock_ref_tod', { mode: 'bigint' }),
  clockRefMs: bigint('clock_ref_ms', { mode: 'number' }),
  /** Where it's raced (a ledger site) and the site's setup its timing points came from, if any. */
  siteId: text('site_id'),
  siteName: text('site_name'),
  configId: text('config_id'),
  configName: text('config_name'),
  configVersion: integer('config_version'),
  // The event page (all under `version`, with the name, date and time zone: saved together from one form).
  /** Its short address: /#/e/<slug>. Made when it's first published; the lead can change it. */
  slug: text('slug'),
  endDate: date('end_date', { mode: 'string' }),
  venue: text('venue').notNull().default(''),
  mapUrl: text('map_url').notNull().default(''),
  description: text('description').notNull().default(''),
  programme: text('programme').notNull().default(''),
  fees: text('fees').notNull().default(''),
  contact: text('contact').notNull().default(''),
  /** When it went on the public events list; null: a draft (or a training session nobody else needs to see). */
  publishedAt: ts('published_at'),
  /** When entries close; null: the event takes no entries online. Open from publishing until then. */
  entriesCloseAt: ts('entries_close_at'),
  /** A junior race, say: the public page shows how many have entered each class, and bibs, clubs and classes only, never names. */
  hideNames: boolean('hide_names').notNull().default(false),
  /** The kind of race (RACE_TYPES in slalom-rules): how its runs count. Null: not said. */
  raceType: text('race_type', { enum: ['best', 'combined', 'single', 'heats-final', 'heats-semi-final', 'two-heats-final', 'two-heats-semi-final'] }),
  /** The set made from the entries (late entries are added to it), and when its start list went on the event page. */
  entriesSetId: uuid('entries_set_id'),
  startListPublishedAt: ts('start_list_published_at'),
  /** When paddlers were emailed that the start list is out (once). */
  startListNoticedAt: ts('start_list_noticed_at'),
  /** Hosted: the download link's token (hashed), when it was made, and when a laptop last downloaded the event. */
  downloadHash: text('download_hash'),
  downloadMadeAt: ts('download_made_at'),
  downloadedAt: ts('downloaded_at'),
  /** On a laptop: the link it was downloaded with (to get the latest entries), and when. */
  sourceLink: text('source_link'),
  sourceDownloadedAt: ts('source_downloaded_at'),
}, (t) => [uniqueIndex('events_slug_idx').on(t.slug), uniqueIndex('events_download_idx').on(t.downloadHash)]);

/**
 * A New race left half way (Save and close): the answers so far, for the person making it and
 * nobody else. The race is made from them in one go, which deletes this.
 */
export const raceDrafts = slalom.table('race_drafts', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** Whose it is: a person's id (network mode) or the name typed (local mode). */
  ownerId: text('owner_id').notNull(),
  /** The step they'd reached, from 1. */
  step: integer('step').notNull(),
  answers: jsonb('answers').$type<Record<string, unknown>>().notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [index('race_drafts_owner_idx').on(t.ownerId)]);

/**
 * A timing point (a column on the run sheet): start, a split or finish, fed by ledger channels
 * in priority order (primary, backup, button), as on the ledger console's race sheet.
 */
export const timingPoints = slalom.table('timing_points', {
  id: uuid('id').primaryKey().defaultRandom(),
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  role: text('role', { enum: ['start', 'split', 'finish'] }).notNull(),
  /** [{ uploaderId, channel }], highest priority first. */
  channels: jsonb('channels').$type<{ uploaderId: string; channel: string }[]>().notNull().default([]),
  position: doublePrecision('position').notNull(),
  version: v('version'),
}, (t) => [index('timing_points_event_idx').on(t.eventId)]);

/** A class in an event (K1 women, C1 men…). */
export const classes = slalom.table('classes', {
  id: uuid('id').primaryKey().defaultRandom(),
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  position: doublePrecision('position').notNull(),
  version: v('version'),
  /** Who can enter: { boat, category, minAge, maxAge, ageBy } (packages/slalom-rules). Null: anyone. */
  rule: jsonb('rule').$type<ClassRuleJson>(),
  /** The most entries it takes; null: no limit. */
  entryLimit: integer('entry_limit'),
}, (t) => [uniqueIndex('classes_event_name_idx').on(t.eventId, sql`lower(${t.name})`)]);

/**
 * A person who races. Two kinds:
 * - **On an event's start list**, typed in or pasted by an organiser, or made from an entry
 *   (`event_id` is the event; the same name and club in one event is the same person: Ben Carter
 *   in K1 men and C1 men). `registered_id`: the registered paddler it was made from.
 * - **Registered** with an Apturo account (`person_id`, no event): a paddler, or a parent's child,
 *   with a date of birth for suggesting classes. Kept for every later event. Deleting it, or the
 *   account, clears the date of birth (`deleted_at`); names already on start lists and results stay.
 */
export const paddlers = slalom.table('paddlers', {
  id: uuid('id').primaryKey().defaultRandom(),
  eventId: uuid('event_id').references(() => events.id, { onDelete: 'set null' }),
  name: text('name').notNull(),
  club: text('club').notNull().default(''),
  createdAt: ts('created_at').notNull().defaultNow(),
  version: v('version'),
  /** Registered: the account that manages them (theirs, or a parent's). */
  personId: uuid('person_id').references(() => people.id, { onDelete: 'set null' }),
  birthDate: date('birth_date', { mode: 'string' }),
  /** Races in women's or men's classes (from `races`; null: only mixed, or not said). */
  sex: text('sex').$type<'women' | 'men'>(),
  /** Registered: what they usually race (K1W, K1M, C1W, C1M, C2X), for suggesting classes. */
  races: text('races').array().notNull().default(sql`'{}'::text[]`),
  /** How their name is shown in public: in full, or first name and initial. */
  showAs: text('show_as').$type<'full' | 'initial'>().notNull().default('full'),
  /** The account holder themself (at most one per account), rather than their child. */
  isSelf: boolean('is_self').notNull().default(false),
  deletedAt: ts('deleted_at'),
  /** A one-time code (hashed) to move this paddler to another account, and when it expires. */
  transferHash: text('transfer_hash'),
  transferUntil: ts('transfer_until'),
  /** On a start list: the registered paddler it was made from. */
  registeredId: uuid('registered_id'),
}, (t) => [
  index('paddlers_event_idx').on(t.eventId), index('paddlers_person_idx').on(t.personId),
  uniqueIndex('paddlers_self_idx').on(t.personId).where(sql`${t.isSelf}`), uniqueIndex('paddlers_transfer_idx').on(t.transferHash),
]);

/** A set of runs: one timed and judged run per competitor (Run 1, Semi-final, Final…). */
export const sets = slalom.table('sets', {
  id: uuid('id').primaryKey().defaultRandom(),
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  position: doublePrecision('position').notNull(),
  version: v('version'),
  /** The gates and sections, changed together. */
  courseVersion: v('course_version'),
  /** Locked: nothing in this run can change, whoever or whatever asks. Kept by triggers (0021_locks.sql). */
  lockedAt: ts('locked_at'),
  lockedBy: text('locked_by'),
}, (t) => [index('sets_event_idx').on(t.eventId)]);

/** A gate on a set's course. */
export const gates = slalom.table('gates', {
  setId: uuid('set_id').notNull().references(() => sets.id, { onDelete: 'cascade' }),
  number: integer('number').notNull(),
  kind: text('kind', { enum: ['down', 'up'] }).notNull().default('down'),
}, (t) => [primaryKey({ columns: [t.setId, t.number] })]);

/** A section: the gates one judge can see from one spot. */
export const sections = slalom.table('sections', {
  setId: uuid('set_id').notNull().references(() => sets.id, { onDelete: 'cascade' }),
  number: integer('number').notNull(),
  firstGate: integer('first_gate').notNull(),
  lastGate: integer('last_gate').notNull(),
}, (t) => [primaryKey({ columns: [t.setId, t.number] })]);

/**
 * A competitor's run in a set: one row per run, each editable field with its own version, so two
 * people changing different fields of the same run never conflict.
 */
export const runs = slalom.table('runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  setId: uuid('set_id').notNull().references(() => sets.id, { onDelete: 'cascade' }),
  position: doublePrecision('position').notNull(),
  positionVersion: v('position_version'),
  bib: text('bib').notNull(),
  bibVersion: v('bib_version'),
  paddlerId: uuid('paddler_id').notNull().references(() => paddlers.id),
  classId: uuid('class_id').references(() => classes.id),
  classVersion: v('class_version'),
  sched: text('sched').notNull().default(''),
  schedVersion: v('sched_version'),
  label: text('label').notNull().default(''),
  labelVersion: v('label_version'),
  status: text('status', { enum: ['', 'DNS', 'DNF', 'DSQ'] }).notNull().default(''),
  statusVersion: v('status_version'),
  note: text('note').notNull().default(''),
  noteVersion: v('note_version'),
}, (t) => [index('runs_set_idx').on(t.setId, t.position), index('runs_event_idx').on(t.eventId), index('runs_paddler_idx').on(t.paddlerId)]);

/**
 * Every change to every cell, never changed itself: who changed what, from what to what, and
 * when. Its seq goes up, so a screen that reconnects asks for "changes after N".
 */
export const cellHistory = slalom.table('cell_history', {
  seq: bigserial('seq', { mode: 'bigint' }).primaryKey(),
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  /** Which cell, e.g. `run:<id>:bib`, `paddler:<id>:name`, `set:<id>:course`, `run:<id>` (added or removed). */
  cell: text('cell').notNull(),
  old: jsonb('old'),
  new: jsonb('new'),
  version: integer('version'),
  actor: text('actor').notNull(),
  /**
   * Who, for Undo: a signed-in person's id (network mode), or the name typed (local mode). Two
   * people with the same name are told apart by it. Null on older rows: use `actor`.
   */
  actorId: text('actor_id'),
  reason: text('reason'),
  /** One person's action, which can change several cells (a swap): what Undo takes back. Null: can't be undone. */
  action: uuid('action'),
  /** On an undo's rows: the action it took back. */
  undoes: uuid('undoes'),
  at: ts('at').notNull().defaultNow(),
}, (t) => [
  index('cell_history_event_idx').on(t.eventId, t.seq), index('cell_history_cell_idx').on(t.cell, t.seq),
  index('cell_history_actor_idx').on(t.eventId, t.actorId, t.seq), index('cell_history_undoes_idx').on(t.undoes),
  index('cell_history_action_idx').on(t.action),
]);

/**
 * The app's own copy of the ledger's impulses for the channels its events use, so times, Recover
 * time and results don't depend on the ledger keeping impulses (three months) or being reachable
 * once a race is done.
 */
export const impulses = slalom.table('impulses', {
  seq: bigint('seq', { mode: 'bigint' }).primaryKey(),
  uploaderId: uuid('uploader_id').notNull(),
  channel: text('channel').notNull(),
  deviceTime: text('device_time').notNull(),
  flags: text('flags').array().notNull().default(sql`'{}'::text[]`),
  /** When the uploader received it (or the ledger stored it): gives the time of day its day. */
  receivedAt: ts('received_at').notNull(),
}, (t) => [index('impulses_channel_idx').on(t.uploaderId, t.channel)]);

/**
 * A crossing: impulses on one timing point's channels within 1 s (primary, backup, button), or a
 * time keyed in by hand. The cell takes the highest-priority channel that fired (`used_seq`).
 * `set_id` is the set that was live when it arrived (null: stopped, so it goes on no boat).
 */
export const crossings = slalom.table('crossings', {
  id: uuid('id').primaryKey().defaultRandom(),
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  pointId: uuid('point_id').notNull().references(() => timingPoints.id, { onDelete: 'cascade' }),
  setId: uuid('set_id').references(() => sets.id, { onDelete: 'set null' }),
  seqs: bigint('seqs', { mode: 'bigint' }).array().notNull().default(sql`'{}'::bigint[]`),
  usedSeq: bigint('used_seq', { mode: 'bigint' }),
  time: text('time').notNull(),
  at: bigint('at', { mode: 'bigint' }).notNull(),
  /** The first impulse's place on the running clock: later ones within 1 s of it join the crossing. */
  firstAt: bigint('first_at', { mode: 'bigint' }).notNull(),
  kind: text('kind', { enum: ['primary', 'backup', 'button', 'hand'] }).notNull(),
  /** Keyed in: what was typed, and by whom. */
  typed: text('typed'),
  keyedBy: text('keyed_by'),
  voided: boolean('voided').notNull().default(false),
  /** Covers voided: Undo of a False time puts it back only if nobody changed it since. */
  version: v('version'),
  /** Why it went on no boat when it arrived: paused, stopped, no boat waiting, cell taken, cleared on the device. */
  unplaced: text('unplaced'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [index('crossings_point_idx').on(t.eventId, t.pointId, t.firstAt)]);

/**
 * A run's time at a timing point: a cell with a version. It keeps a copy of the time, so results
 * never need the impulse again. `cleared`: someone pressed × (no automatic time lands in it).
 * `placer_version`: the version the placer last wrote, so it upgrades a button time to the beam's
 * only if nobody has changed the cell since.
 */
export const runTimes = slalom.table('run_times', {
  runId: uuid('run_id').notNull().references(() => runs.id, { onDelete: 'cascade' }),
  pointId: uuid('point_id').notNull().references(() => timingPoints.id, { onDelete: 'cascade' }),
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  crossingId: uuid('crossing_id').references(() => crossings.id, { onDelete: 'set null' }),
  time: text('time'),
  at: bigint('at', { mode: 'bigint' }),
  kind: text('kind', { enum: ['primary', 'backup', 'button', 'hand'] }),
  /** How it got there: auto (the placer), moved, recovered or keyed. */
  how: text('how', { enum: ['auto', 'moved', 'recovered', 'keyed'] }),
  cleared: boolean('cleared').notNull().default(false),
  version: v('version'),
  placerVersion: integer('placer_version'),
}, (t) => [primaryKey({ columns: [t.runId, t.pointId] }), index('run_times_crossing_idx').on(t.crossingId), index('run_times_event_idx').on(t.eventId)]);

/**
 * A set's marker for one timing point: where a person moved the next time to (used once, by the
 * next time at that point), and whether the point is paused (its times go on no boat).
 */
export const markers = slalom.table('markers', {
  setId: uuid('set_id').notNull().references(() => sets.id, { onDelete: 'cascade' }),
  pointId: uuid('point_id').notNull().references(() => timingPoints.id, { onDelete: 'cascade' }),
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  nextRunId: uuid('next_run_id').references(() => runs.id, { onDelete: 'set null' }),
  paused: boolean('paused').notNull().default(false),
  version: v('version'),
}, (t) => [primaryKey({ columns: [t.setId, t.pointId] })]);

/**
 * A person's entry on a gate for a run: 0, 2 or 50 (null: they took it back or, with `cleared`,
 * emptied the gate). Each person has their own row, so nobody waits for anyone else; the gate's
 * penalty is worked out when read: the last entry (`at`), or with crowd judging the majority. `device`: where it was entered (`shed`
 * for the timing shed, `phone` for a judge's phone).
 */
export const penaltyMarks = slalom.table('penalty_marks', {
  runId: uuid('run_id').notNull().references(() => runs.id, { onDelete: 'cascade' }),
  gate: integer('gate').notNull(),
  judge: text('judge').notNull(),
  /** Their name when they entered it. */
  name: text('name').notNull().default(''),
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  value: integer('value'),
  cleared: boolean('cleared').notNull().default(false),
  device: text('device').notNull().default(''),
  version: v('version'),
  at: ts('at').notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.runId, t.gate, t.judge] }), index('penalty_marks_event_idx').on(t.eventId)]);

// ---------- people (network mode: Sign in with Apturo) ----------

/** Someone who has signed in with Apturo: their ledger account (`ledger_sub`), name and email as the ledger last said. */
export const people = slalom.table('people', {
  id: uuid('id').primaryKey().defaultRandom(),
  ledgerSub: text('ledger_sub').notNull().unique(),
  name: text('name').notNull(),
  email: text('email'),
  /** An Apturo operator (the ledger's admin role): can open every event, for support. */
  operator: boolean('operator').notNull().default(false),
  createdAt: ts('created_at').notNull().defaultNow(),
  lastSignInAt: ts('last_sign_in_at').notNull().defaultNow(),
});

/** A browser's sign-in. Only a hash of the cookie's token is kept. */
export const sessions = slalom.table('sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  personId: uuid('person_id').notNull().references(() => people.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  createdAt: ts('created_at').notNull().defaultNow(),
  expiresAt: ts('expires_at').notNull(),
  endedAt: ts('ended_at'),
  /** The ledger's permission to look after this person's uploaders, locked with the cookie (see token-box.ts). */
  ledgerToken: text('ledger_token'),
}, (t) => [index('sessions_person_idx').on(t.personId)]);

/** People's keys for AI assistants (`aps_<prefix>_<secret>`), used at /mcp only. Only a hash is kept. */
export const assistantKeys = slalom.table('assistant_keys', {
  id: uuid('id').primaryKey().defaultRandom(),
  personId: uuid('person_id').notNull().references(() => people.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  prefix: text('prefix').notNull().unique(),
  hash: text('hash').notNull(),
  readOnly: boolean('read_only').notNull().default(false),
  createdAt: ts('created_at').notNull().defaultNow(),
  lastUsedAt: ts('last_used_at'),
  revokedAt: ts('revoked_at'),
}, (t) => [index('assistant_keys_person_idx').on(t.personId)]);

/** Someone on their way to the ledger to sign in: what to check when they come back (10 minutes). */
export const signInFlows = slalom.table('sign_in_flows', {
  stateHash: text('state_hash').primaryKey(),
  verifier: text('verifier').notNull(),
  nonce: text('nonce').notNull(),
  /** Where in the app to go afterwards (a path and #route on this app). */
  next: text('next').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

/** Who is on an event (network mode): its leads, who manage its people, and its officials. */
export const eventPeople = slalom.table('event_people', {
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  personId: uuid('person_id').notNull().references(() => people.id, { onDelete: 'cascade' }),
  role: text('role').$type<'lead' | 'official'>().notNull(),
  addedAt: ts('added_at').notNull().defaultNow(),
  addedBy: text('added_by'),
}, (t) => [primaryKey({ columns: [t.eventId, t.personId] }), index('event_people_person_idx').on(t.personId)]);

/**
 * An event's officials' link: anyone signed in who opens it joins as an official. One per event;
 * a new one replaces it. Only a hash of the token is kept, so the whole link is shown once.
 */
export const eventLinks = slalom.table('event_links', {
  eventId: uuid('event_id').primaryKey().references(() => events.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  madeBy: text('made_by').notNull(),
  madeAt: ts('made_at').notNull().defaultNow(),
});

/**
 * A race's judging link (shown as a QR code at the course): opening it lets a phone enter
 * penalties in this race and nothing else. The token is kept as it is, so the code can be shown
 * again all day; deleting the link ends every pass made with it.
 */
export const judgeLinks = slalom.table('judge_links', {
  id: uuid('id').primaryKey().defaultRandom(),
  eventId: uuid('event_id').notNull().unique().references(() => events.id, { onDelete: 'cascade' }),
  token: text('token').notNull().unique(),
  madeBy: text('made_by').notNull(),
  madeAt: ts('made_at').notNull().defaultNow(),
});

/** A judge's phone: its pass (only a hash is kept). `judge` is whose marks they are (penalty_marks.judge): a person's id, or this phone's own. */
export const judgePasses = slalom.table('judge_passes', {
  id: uuid('id').primaryKey().defaultRandom(),
  linkId: uuid('link_id').notNull().references(() => judgeLinks.id, { onDelete: 'cascade' }),
  personId: uuid('person_id').references(() => people.id, { onDelete: 'cascade' }),
  judge: text('judge').notNull(),
  name: text('name').notNull(),
  passHash: text('pass_hash').notNull().unique(),
  /** The gates they've chosen, and when the phone last asked for the race. */
  gates: integer('gates').array().notNull().default([]),
  seenAt: ts('seen_at').notNull().defaultNow(),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [index('judge_passes_link_idx').on(t.linkId)]);

/**
 * Someone entered in a class of an event. Each entry is a paddler: a registered one (entered by
 * them or their parent) or one made on the event (an organiser's entry with no account, or a C2
 * partner typed by name). Withdrawing keeps the row (`withdrawn_at`); entering again makes a new
 * one. Late: entered after entries closed (only organisers can).
 */
export const entries = slalom.table('entries', {
  id: uuid('id').primaryKey().defaultRandom(),
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  classId: uuid('class_id').notNull().references(() => classes.id, { onDelete: 'cascade' }),
  paddlerId: uuid('paddler_id').notNull().references(() => paddlers.id),
  /** The second paddler of a crew (C2). */
  partnerId: uuid('partner_id').references(() => paddlers.id),
  late: boolean('late').notNull().default(false),
  enteredAt: ts('entered_at').notNull().defaultNow(),
  /** Who entered them: a person's name (and id in network mode). */
  enteredBy: text('entered_by').notNull(),
  enteredById: uuid('entered_by_id'),
  /** Entered by one of the event's organisers rather than the paddler or a parent. */
  byOrganiser: boolean('by_organiser').notNull().default(false),
  withdrawnAt: ts('withdrawn_at'),
  withdrawnBy: text('withdrawn_by'),
  version: v('version'),
  /** Their run on the start list made from the entries. */
  runId: uuid('run_id').references(() => runs.id, { onDelete: 'set null' }),
  /** On a laptop: the entry's id in the hosted app it was downloaded from. */
  remoteId: text('remote_id'),
}, (t) => [
  uniqueIndex('entries_remote_idx').on(t.eventId, t.remoteId).where(sql`${t.remoteId} is not null`),
  index('entries_event_idx').on(t.eventId, t.classId), index('entries_paddler_idx').on(t.paddlerId),
  uniqueIndex('entries_once_idx').on(t.classId, t.paddlerId).where(sql`${t.withdrawnAt} is null`),
]);

/** Jobs the app does now and then, and how far each got (e.g. accounts the ledger deleted, up to when). */
export const housekeeping = slalom.table('housekeeping', {
  name: text('name').primaryKey(),
  until: ts('until').notNull(),
});

/** Counts of attempts per address or person, in fixed windows, shared by every process (common/rate-limit.ts). */
export const rateLimits = slalom.table('rate_limits', {
  key: text('key').primaryKey(),
  hits: integer('hits').notNull(),
  resetAt: ts('reset_at').notNull(),
});
