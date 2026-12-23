import { z } from 'zod';

// Events and entries, the public side (docs/slalom-plan.md, phase 2): the event page, the public
// events list, paddlers and their entries. Kept apart from schemas.ts, which imports from here.

const Text = (max: number) => z.string().trim().max(max);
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
  bring: z.string(),
  contact: z.string(),
  slug: z.string().nullable(),
  /** When it went on the public list (null: a draft). */
  publishedAt: z.string().nullable(),
  /** When entries close (null: no entries online). */
  entriesCloseAt: z.string().nullable(),
  /** The closing date suggested for this event: two weeks before it starts, at the end of the day where it's held. */
  suggestedClose: z.string().nullable(),
  hideNames: z.boolean(),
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
  bring: Text(2000).default(''),
  contact: Text(500).default(''),
  /** Null keeps the one it has (or makes one when it's published). */
  slug: Slug.nullable().default(null),
  entriesCloseAt: z.iso.datetime({ offset: true }).nullable().default(null),
  hideNames: z.boolean().default(false),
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
  bring: z.string(),
  contact: z.string(),
  /** False: a draft, shown only to the event's own people as a preview. */
  published: z.boolean(),
  entries: Entries,
  hideNames: z.boolean(),
  classes: z.array(PublicClass),
  /** The person looking, if they're on the event: the run sheet's link is for them. */
  you: z.object({ role: z.enum(['lead', 'official']).nullable() }).nullable(),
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
  sex: Sex.nullable(),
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
  sex: Sex,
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
});
export type OrganiserEntry = z.infer<typeof OrganiserEntry>;
export const OrganiserEntries = z.object({ entries: Entries, list: z.array(OrganiserEntry) });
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
