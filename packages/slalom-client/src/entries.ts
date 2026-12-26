import { z } from 'zod';

// Events and entries, the public side (docs/slalom-plan.md, phase 2): the event page, the public
// events list, paddlers and their entries. Kept apart from schemas.ts, which imports from here.

const Text = (max: number) => z.string().trim().max(max);
/** What kind of race it is (its runs and how they count): the ids of RACE_TYPES in slalom-rules. */
export const RaceTypeId = z.enum(['best', 'combined', 'single', 'heats-final', 'heats-semi-final', 'two-heats-final', 'two-heats-semi-final']);
export type RaceTypeId = z.infer<typeof RaceTypeId>;

/** A short address for an event page: lower case letters, digits and hyphens. */
export const Slug = z.string().trim().toLowerCase().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'A short address is lower case letters, digits and hyphens, like mangahao-club-race').min(3).max(60);
const WebAddress = z.union([z.literal(''), z.url({ protocol: /^https?$/, message: 'A map link starts with https://' }).max(500)]);

/**
 * An event's page: what the lead writes and how entries work. All of it is saved together, with
 * the event's name, date and time zone, under the event's `version`.
 */
export const EventPage = z.object({
  name: z.string(),
  date: z.string().nullable(),
  endDate: z.string().nullable(),
  timeZone: z.string().nullable(),
  venue: z.string(),
  mapUrl: z.string(),
  description: z.string(),
  programme: z.string(),
  fees: z.string(),
  contact: z.string(),
  slug: z.string().nullable(),
  /** When it went on the public list (null: a draft). */
  publishedAt: z.string().nullable(),
  /** When entries close (null: no entries online). */
  entriesCloseAt: z.string().nullable(),
  /** The closing date suggested for this event: two weeks before it starts, at the end of the day where it's held. */
  suggestedClose: z.string().nullable(),
  hideNames: z.boolean(),
  raceType: RaceTypeId.nullable().default(null),
  version: z.int(),
});
export type EventPage = z.infer<typeof EventPage>;

export const EventPageRequest = z.object({
  name: z.string().trim().min(1).max(80),
  date: z.iso.date().nullable(),
  endDate: z.iso.date().nullable().default(null),
  timeZone: z.string().max(64).nullable(),
  venue: Text(120).default(''),
  mapUrl: WebAddress.default(''),
  description: Text(4000).default(''),
  programme: Text(4000).default(''),
  fees: Text(2000).default(''),
  contact: Text(500).default(''),
  /** Null keeps the one it has (or makes one when it's published). */
  slug: Slug.nullable().default(null),
  entriesCloseAt: z.iso.datetime({ offset: true }).nullable().default(null),
  hideNames: z.boolean().default(false),
  /** Left out: as it was. It says how the runs count; the runs themselves stay. */
  raceType: RaceTypeId.nullable().optional(),
  version: z.int().min(1),
}).refine((r) => !r.endDate || !r.date || r.endDate >= r.date, { message: 'The last day is before the first', path: ['endDate'] });
export type EventPageRequest = z.input<typeof EventPageRequest>;

/** Put the event on the public events list, or take it off (back to a draft). */
export const PublishRequest = z.object({ published: z.boolean(), version: z.int().min(1) });

/** Whether people can enter online now: the event takes no entries, entries are open, or they've closed. */
export const EntriesState = z.enum(['none', 'open', 'closed']);
export type EntriesState = z.infer<typeof EntriesState>;
export const Entries = z.object({ state: EntriesState, closesAt: z.string().nullable() });

/** A class as the public sees it. */
export const PublicClass = z.object({
  id: z.string(),
  name: z.string(),
  /** In words: "K1 women, under 16". */
  title: z.string(),
  /** Who can enter, in words: "Women, born 2011 or later". */
  who: z.string(),
  boat: z.string().nullable(),
  limit: z.int().nullable(),
  /** How many have entered it (not withdrawn). */
  entered: z.int().default(0),
  /** Who has entered, in the order they entered; null when the event hides names. */
  list: z.array(z.lazy(() => PublicEntry)).nullable().default(null),
});
export type PublicClass = z.infer<typeof PublicClass>;

/** Someone on the public entered list: the name as they chose it to be shown, club, and their C2 partner. */
export const PublicEntry = z.object({ name: z.string(), club: z.string(), partner: z.string().nullable() });
export type PublicEntry = z.infer<typeof PublicEntry>;

export const PublicEventSummary = z.object({
  slug: z.string(),
  name: z.string(),
  date: z.string().nullable(),
  endDate: z.string().nullable(),
  venue: z.string(),
  entries: Entries,
});
export type PublicEventSummary = z.infer<typeof PublicEventSummary>;

/** The public events list: upcoming events soonest first, then past ones newest first. */
export const PublicEvents = z.object({ upcoming: z.array(PublicEventSummary), past: z.array(PublicEventSummary) });
export type PublicEvents = z.infer<typeof PublicEvents>;

/** An event page, as anyone sees it. */
export const PublicEvent = z.object({
  id: z.string(),
  slug: z.string().nullable(),
  name: z.string(),
  date: z.string().nullable(),
  endDate: z.string().nullable(),
  timeZone: z.string().nullable(),
  venue: z.string(),
  mapUrl: z.string(),
  description: z.string(),
  programme: z.string(),
  fees: z.string(),
  contact: z.string(),
  /** False: a draft, shown only to the event's own people as a preview. */
  published: z.boolean(),
  entries: Entries,
  hideNames: z.boolean(),
  raceType: RaceTypeId.nullable().default(null),
  classes: z.array(PublicClass),
  /** The person looking, if they're on the event: the run sheet's link is for them. */
  you: z.object({ role: z.enum(['lead', 'official']).nullable() }).nullable(),
  /** A laptop downloaded the event to time it at the course (its results come back later). */
  timedOnLaptop: z.boolean().default(false),
  /** The published start list, in start order; names are null when the event hides them. */
  startList: z.object({
    setName: z.string(),
    rows: z.array(z.object({ bib: z.string(), name: z.string().nullable(), club: z.string(), className: z.string(), sched: z.string() })),
  }).nullable().default(null),
});
export type PublicEvent = z.infer<typeof PublicEvent>;

// ---------- paddlers registered with an account ----------

export const Sex = z.enum(['women', 'men']);
export type Sex = z.infer<typeof Sex>;
/** How a paddler's name is shown in public: in full, or first name and initial ("Aroha N."). */
export const ShowAs = z.enum(['full', 'initial']);
export type ShowAs = z.infer<typeof ShowAs>;

/** A name as the public sees it. */
export function shownName(name: string, showAs: ShowAs): string {
  if (showAs === 'full') return name;
  const parts = name.trim().split(/\s+/);
  return parts.length < 2 ? parts[0] ?? '' : `${parts[0]} ${parts.at(-1)![0]!.toUpperCase()}.`;
}

/** One of your paddlers: you, or a child you enter. */
export const MyPaddler = z.object({
  id: z.string(),
  name: z.string(),
  club: z.string(),
  birthDate: z.string().nullable(),
  /** Women's or men's classes, from what they race (null: only mixed). */
  sex: Sex.nullable(),
  /** What they usually race (K1W, K1M, C1W, C1M, C2X); empty for paddlers added before it was asked. */
  races: z.array(z.string()),
  showAs: ShowAs,
  /** You yourself, rather than your child. */
  self: z.boolean(),
  version: z.int(),
});
export type MyPaddler = z.infer<typeof MyPaddler>;

const BirthDate = z.iso.date().refine((d) => d >= '1900-01-01' && d <= new Date().toISOString().slice(0, 10), { message: 'That date of birth can\'t be right' });

export const PaddlerRequest = z.object({
  name: z.string().trim().min(1).max(60),
  club: Text(60).default(''),
  birthDate: BirthDate,
  /** What they usually race: K1W, K1M, C1W, C1M or C2X, one or more, not both women's and men's. */
  races: z.array(z.enum(['K1W', 'K1M', 'C1W', 'C1M', 'C2X'])).min(1, 'Tick what they usually race').max(5)
    .refine((r) => !(r.some((c) => c.endsWith('W')) && r.some((c) => c.endsWith('M'))), { message: 'Tick women\'s or men\'s classes, not both.' })
    .transform((r) => [...new Set(r)]),
  showAs: ShowAs.default('full'),
  self: z.boolean().default(false),
});
export type PaddlerRequest = z.input<typeof PaddlerRequest>;
export const UpdatePaddlerRequest = PaddlerRequest.extend({ version: z.int().min(1) });
export type UpdatePaddlerRequest = z.input<typeof UpdatePaddlerRequest>;

/** A one-time code that moves a paddler (a child old enough to have their own account) to whoever uses it. */
export const TransferCode = z.object({ code: z.string(), expiresAt: z.string() });
export type TransferCode = z.infer<typeof TransferCode>;
export const ClaimRequest = z.object({ code: z.string().trim().min(6).max(40) });

// ---------- entering ----------

const Id = z.uuid();

/** One of your entries at an event. */
export const YourEntry = z.object({
  id: z.string(), classId: z.string(), className: z.string(), partner: z.string().nullable(), late: z.boolean(), enteredAt: z.string(), version: z.int(),
  /** Their bib and start time, once the start list is on the event page. */
  run: z.object({ bib: z.string(), sched: z.string() }).nullable().default(null),
});
export type YourEntry = z.infer<typeof YourEntry>;

/** One of your paddlers at an event: the classes they can enter (narrowest first), the ones suggested, and their entries. */
export const YourPaddlerAtEvent = z.object({
  id: z.string(), name: z.string(), self: z.boolean(),
  /** Their name as the public entered list shows it. */
  shown: z.string(),
  eligible: z.array(z.string()),
  suggested: z.array(z.string()),
  entries: z.array(YourEntry),
});
export type YourPaddlerAtEvent = z.infer<typeof YourPaddlerAtEvent>;
export const YourEntries = z.object({ paddlers: z.array(YourPaddlerAtEvent) });
export type YourEntries = z.infer<typeof YourEntries>;

/** Enter one of your paddlers in classes. A crew boat (C2) needs a partner: another of your paddlers, or a name. */
export const EnterRequest = z.object({
  paddlerId: Id,
  classIds: z.array(Id).min(1).max(10),
  partnerId: Id.optional(),
  partnerName: Text(60).optional(),
});
export type EnterRequest = z.input<typeof EnterRequest>;

/** An entry as the event's organisers see it (never a date of birth). */
export const OrganiserEntry = z.object({
  id: z.string(),
  classId: z.string(),
  paddlerId: z.string(),
  name: z.string(),
  club: z.string(),
  partner: z.string().nullable(),
  /** Entered with an Apturo account (by the paddler or a parent), not typed in by an organiser. */
  account: z.boolean(),
  byOrganiser: z.boolean(),
  late: z.boolean(),
  enteredAt: z.string(),
  enteredBy: z.string(),
  withdrawnAt: z.string().nullable(),
  withdrawnBy: z.string().nullable(),
  version: z.int(),
  /** Their place on the start list made from the entries. */
  run: z.object({ id: z.string(), bib: z.string(), sched: z.string() }).nullable().default(null),
});
export type OrganiserEntry = z.infer<typeof OrganiserEntry>;

/** The start list made from the entries: its set, and when it went on the event page. */
export const EntriesStartList = z.object({ setId: z.string(), setName: z.string(), publishedAt: z.string().nullable() });
export type EntriesStartList = z.infer<typeof EntriesStartList>;
/** Hosted: the download link's state. On a laptop: where the event was downloaded from. */
export const DownloadState = z.object({
  /** Hosted: when the current link was made (null: none yet), and when a laptop last downloaded the event. */
  linkMadeAt: z.string().nullable(),
  downloadedAt: z.string().nullable(),
  /** On a laptop: the hosted app's address it came from, and when it was last downloaded. */
  from: z.string().nullable(),
  fromAt: z.string().nullable(),
});
export type DownloadState = z.infer<typeof DownloadState>;
export const OrganiserEntries = z.object({
  entries: Entries, list: z.array(OrganiserEntry), startList: EntriesStartList.nullable().default(null),
  download: DownloadState.nullable().default(null),
});
export type OrganiserEntries = z.infer<typeof OrganiserEntries>;

/** An organiser enters someone: a name and class are enough (no account needed). */
export const AddEntryRequest = z.object({
  name: z.string().trim().min(1).max(60),
  club: Text(60).default(''),
  classId: Id,
  partnerName: Text(60).optional(),
});
export type AddEntryRequest = z.input<typeof AddEntryRequest>;

/** An organiser moves an entry to another class, or withdraws it (or brings it back). */
export const ChangeEntryRequest = z.object({
  classId: Id.optional(),
  withdrawn: z.boolean().optional(),
  version: z.int().min(1),
});
export type ChangeEntryRequest = z.input<typeof ChangeEntryRequest>;

// ---------- the start list from the entries ----------

const Clock = z.string().trim().regex(/^(\d{1,2}:\d{2}(:\d{2})?)?$/, 'A start time looks like 10:00 or 10:00:30');

/** How to make a set's start list from the entries. */
export const StartListRequest = z.object({
  /** The new set's name. */
  setName: z.string().trim().min(1).max(40).default('Run 1'),
  /** Classes in start order; entries in classes left out aren't on it. */
  classOrder: z.array(Id).min(1).max(100),
  /** Within each class: a draw, or the order people entered. */
  order: z.enum(['draw', 'entered']).default('draw'),
  /** The draw's seed: the same seed gives the same draw, so the preview is what's made. */
  seed: z.int().min(0).max(2 ** 31),
  firstBib: z.int().min(0).max(99999).default(1),
  /** Bibs to skip, e.g. "7, 13, 20-25". */
  skipBibs: Text(400).default(''),
  /** Empty for no start times. */
  firstStart: Clock.default(''),
  /** Seconds between starts. */
  interval: z.int().min(0).max(3600).default(60),
  /** Extra seconds between classes. */
  classGap: z.int().min(0).max(7200).default(0),
  /** Warn when one paddler's starts are less than this many minutes apart. */
  warnWithinMinutes: z.int().min(0).max(600).default(10),
});
export type StartListRequest = z.input<typeof StartListRequest>;

export const StartListPreview = z.object({
  rows: z.array(z.object({ entryId: z.string(), bib: z.string(), sched: z.string(), className: z.string(), name: z.string(), club: z.string() })),
  warnings: z.array(z.object({ who: z.string(), text: z.string() })),
  /** Entries in classes not in the order, left off. */
  leftOut: z.int(),
});
export type StartListPreview = z.infer<typeof StartListPreview>;

export const MadeStartList = z.object({ setId: z.string(), runs: z.int() });
export type MadeStartList = z.infer<typeof MadeStartList>;

/** A late entry's place: after the last start of its class, with the next bib; nobody else moves. */
export const LatePlace = z.object({ runId: z.string(), bib: z.string(), sched: z.string(), clash: z.boolean() });
export type LatePlace = z.infer<typeof LatePlace>;

// ---------- downloading an event to a laptop ----------

/** A download link: shown once, made again to replace it. */
export const DownloadLink = z.object({ link: z.string(), madeAt: z.string() });
export type DownloadLink = z.infer<typeof DownloadLink>;

const Rule = z.object({
  boat: z.string().nullable(), category: z.enum(['women', 'men', 'mixed', 'open']).nullable(),
  minAge: z.int().nullable(), maxAge: z.int().nullable(), ageBy: z.enum(['year', 'day']),
});
const DownloadedName = z.object({ name: z.string().max(60), showAs: ShowAs });

/**
 * An event as a laptop downloads it: what's needed to time it at the course. Never a date of
 * birth, an email or an account.
 */
export const EventDownload = z.object({
  format: z.literal(1),
  event: z.object({
    name: z.string().max(80), date: z.string().nullable(), endDate: z.string().nullable(), timeZone: z.string().nullable(),
    venue: z.string().max(200), hideNames: z.boolean(), raceType: RaceTypeId.nullable().default(null),
    /** Its runs' names, in order. */
    runs: z.array(z.string().max(40)).max(50).default([]),
  }),
  classes: z.array(z.object({ id: z.string(), name: z.string().max(24), rule: Rule.nullable(), limit: z.int().nullable() })).max(200),
  entries: z.array(z.object({
    id: z.string(), classId: z.string(), paddler: DownloadedName, club: z.string().max(60), partner: DownloadedName.nullable(),
    late: z.boolean(), byOrganiser: z.boolean(), enteredAt: z.string(), enteredBy: z.string().max(80).default(''), withdrawn: z.boolean(), runId: z.string().nullable(),
  })).max(5000),
  startList: z.object({
    setName: z.string().max(40),
    runs: z.array(z.object({ id: z.string(), bib: z.string().max(12), sched: z.string().max(16), classId: z.string().nullable(), name: z.string().max(130), club: z.string().max(60) })).max(5000),
  }).nullable(),
});
export type EventDownload = z.infer<typeof EventDownload>;

const ResultState = z.enum(['time', 'out', 'wait', 'course', 'DNF', 'DSQ', 'DNS']);
/** A published event's results as they happen: `raceResults` in slalom-rules, with who each row is. */
export const PublicResults = z.object({
  /** The run being timed now, by name. */
  live: z.string().nullable(),
  /** Empty until a boat has a result. */
  /** The race is locked: these are its final results. */
  locked: z.boolean().default(false),
  views: z.array(z.object({
    id: z.string(), name: z.string(), how: z.enum(['run', 'best', 'sum', 'staged']), runs: z.array(z.string()),
    classes: z.array(z.object({
      classId: z.string().nullable(), toCome: z.int(), unmarked: z.int(),
      groups: z.array(z.object({
        notIn: z.string().nullable(),
        rows: z.array(z.object({
          runId: z.string(), bib: z.string(), /** Null when the event hides names. */ name: z.string().nullable(), club: z.string(),
          rank: z.int().nullable(), result: z.string().nullable(), state: ResultState, behind: z.string().nullable(), tie: z.enum(['', 'split', 'shared']),
          cells: z.array(z.object({
            state: ResultState, total: z.string().nullable(), elapsed: z.string().nullable(), pen: z.int(), open: z.array(z.int()), counts: z.boolean(), missed: z.boolean(),
          })),
        })),
      })),
    })),
  })),
});
export type PublicResults = z.infer<typeof PublicResults>;

/** The link a lead copied from the hosted app's Entries page. */
export const DownloadRequest = z.object({ link: z.string().trim().min(10).max(500) });

/** What a download (or getting the latest entries) did. */
export const DownloadResult = z.object({
  eventId: z.string(),
  /** New entries, entries withdrawn since last time, and whether the start list came with it. */
  added: z.int(), withdrawn: z.int(), startList: z.boolean(),
});
export type DownloadResult = z.infer<typeof DownloadResult>;

const BoardClassView = z.object({
  classId: z.string().nullable(),
  boats: z.array(z.object({
    runId: z.string(), bib: z.string(), /** Null when the event hides names. */ name: z.string().nullable(), club: z.string(), sched: z.string(),
    state: z.enum(['wait', 'course', 'time', 'DNF', 'DSQ', 'DNS']),
    /** When they started, on the app's clock (ms), for the running time; null if it isn't known. */
    startedAt: z.number().nullable(),
    elapsed: z.string().nullable(), total: z.string().nullable(), pen: z.int(),
    marks: z.array(z.object({ gate: z.int(), value: z.int() })), open: z.array(z.int()),
    splits: z.array(z.object({ time: z.string(), gap: z.string().nullable() }).nullable()),
    toLead: z.string().nullable(), leads: z.boolean(),
  })),
  rows: z.array(z.object({
    runId: z.string(), bib: z.string(), name: z.string().nullable(), club: z.string(),
    rank: z.int().nullable(), result: z.string().nullable(), state: ResultState, behind: z.string().nullable(), pen: z.int(),
  })),
});
/** What the live board's stream sends: everything at first, then only the classes that changed. */
export const PublicBoard = z.object({
  /** The app's clock, ms. */
  now: z.number(),
  /** Timed on a laptop: there's nothing live here. */
  laptop: z.boolean(),
  run: z.object({ id: z.string(), name: z.string(), live: z.boolean() }).nullable(),
  how: z.enum(['run', 'best', 'sum', 'staged']), gates: z.int(), splits: z.array(z.string()),
  /** Every class in the run, in order; `classes` has those that changed. */
  order: z.array(z.string().nullable()),
  classes: z.array(BoardClassView),
});
export type PublicBoard = z.infer<typeof PublicBoard>;
export type BoardClassView = z.infer<typeof BoardClassView>;
