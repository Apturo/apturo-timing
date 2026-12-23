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
});
export type PublicClass = z.infer<typeof PublicClass>;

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
