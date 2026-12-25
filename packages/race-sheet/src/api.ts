/** The console's HTTP API, shared by the server and the browser. */
import { Impulse } from '@apturo-timing/ledger-client';
import { z } from 'zod';
import { Action, Column } from './actions.js';
import { EventArchive } from './archive.js';

export const EventState = z.enum(['upcoming', 'in progress', 'finished']);

/** Whether this is a time zone the browser and Node know, e.g. Pacific/Auckland. */
export function isTimeZone(tz: string): boolean {
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; }
}
/** An IANA time zone name, e.g. Pacific/Auckland. */
export const TimeZone = z.string().trim().min(1).max(60).refine(isTimeZone, 'Not a time zone this system knows, e.g. Pacific/Auckland');

/**
 * People on an event (network mode). lead: everything, including people,
 * Finish and Reopen. official: runs the race sheet. Site admins can open
 * every event and act as a lead.
 */
export const EventRole = z.enum(['lead', 'official']);
export type EventRole = z.infer<typeof EventRole>;

export const EventSummary = z.object({
  id: z.string(),
  name: z.string(),
  date: z.string().nullable(),
  state: EventState,
  liveSetId: z.string().nullable(),
  uploaderIds: z.array(z.string()),
  /** The site (and configuration) its setup came from, if any. */
  siteId: z.string().nullable().default(null),
  siteName: z.string().nullable().default(null),
  configId: z.string().nullable().default(null),
  createdAt: z.string(),
  finishedAt: z.string().nullable(),
  /**
   * Where "today" is for this event: from its site, or the browser of whoever
   * created it. Only the date and the event list's grouping use it; race-sheet
   * times are shown exactly as the device reports them.
   */
  timeZone: z.string().nullable().default(null),
  /** When anyone last changed anything on it (its newest action), for grouping events that run overnight. */
  lastActivityAt: z.string().nullable().default(null),
  /** Your part in it (network mode): null when you aren't on it (local mode, or a site admin looking in). */
  myRole: EventRole.nullable().default(null),
  /**
   * When its race sheets were archived: only each boat's start, finish and
   * elapsed time are kept, and it can't be changed or reopened. Its state is finished.
   */
  archivedAt: z.string().nullable().default(null),
  /** When it will be archived automatically if nothing more happens on it (null once archived). */
  archivesAt: z.string().nullable().default(null),
});
export type EventSummary = z.infer<typeof EventSummary>;

export const CreateEventRequest = z.object({
  name: z.string().trim().min(1).max(120),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  /** Copy columns, uploaders and settings (never start lists or times) from this event. */
  copyFrom: z.uuid().optional(),
  /** Where it's held. With configId, the event starts with a copy of that site configuration. */
  siteId: z.uuid().optional(),
  configId: z.uuid().optional(),
  /** Used when the site doesn't give one (or there's no site): normally the creator's browser's. */
  timeZone: TimeZone.optional(),
  actor: z.string().trim().max(60).optional(),
});

/** Change an event's name, date or time zone (its leads). */
export const UpdateEventRequest = z.object({
  name: z.string().trim().min(1).max(120),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  timeZone: TimeZone.nullable(),
}).partial();
export type UpdateEventRequest = z.input<typeof UpdateEventRequest>;

export const ActionEntry = z.object({
  seq: z.string(),
  actor: z.string(),
  /** The signed-in person who made it (network mode). */
  actorId: z.string().nullable().default(null),
  at: z.string(),
  action: Action,
});
export type ActionEntry = z.infer<typeof ActionEntry>;

export const EventDetail = z.object({
  event: EventSummary, actions: z.array(ActionEntry), floorSeq: z.string(),
  /** An archived event's race sheets, as they were when archived (null until then). */
  archive: EventArchive.nullable().default(null),
});
export type EventDetail = z.infer<typeof EventDetail>;

/** Does an action add a row with no bib, or clear a row's bib? Every row needs one (older logs may have blanks). */
function blankBib(a: Action): boolean {
  if (a.type === 'many') return a.actions.some(blankBib);
  if (a.type === 'set.add' || a.type === 'rows.add') return a.rows.some((r) => !r.bib.trim());
  return a.type === 'row.update' && a.patch.bib !== undefined && !a.patch.bib.trim();
}

/** New actions are checked here. Stored ones (ActionEntry) aren't, so older logs still load. */
/** The newest action a screen had when its change was made: the optimistic lock (see stale.ts). */
const SeenSeq = z.string().regex(/^\d+$/).max(20);

export const PostActionRequest = z.object({
  action: Action.refine((a) => !blankBib(a), 'every row needs a bib'),
  actor: z.string().trim().max(60).optional(),
  /** Refuse the change if someone else changed what it's about after this action. */
  seenSeq: SeenSeq.optional(),
});

/** Another event (one you aren't on) that's also live on one of your uploaders. */
export const OtherLiveEvent = z.object({ eventId: z.string(), name: z.string(), lead: z.string().nullable() });
export type OtherLiveEvent = z.infer<typeof OtherLiveEvent>;

export const PostActionResponse = z.object({
  entries: z.array(ActionEntry),
  /** After making a set live: other people's events also live on the same uploaders. Nothing happened to them. */
  alsoFeeding: z.array(OtherLiveEvent).default([]),
});
export type PostActionResponse = z.infer<typeof PostActionResponse>;

/** A backup time keyed in by hand. The browser converts a run time to a time of day first. */
export const KeyedTimeRequest = z.object({
  setId: z.string(),
  pointId: z.string(),
  /** Time of day, e.g. 10:01:35.12. */
  time: z.string(),
  /** Put it on this row (pinned). */
  rowId: z.string().optional(),
  /** What the operator typed, kept for the record. */
  typed: z.string().max(40).optional(),
  /**
   * The moment on this computer's clock that the time belongs to. Stored as the
   * impulse's receive time so the race sheet puts it on the right day, however
   * late it was typed. Defaults to now.
   */
  happenedAt: z.iso.datetime({ offset: true }).optional(),
  actor: z.string().trim().max(60).optional(),
  /** Refuse it if someone else changed that cell after this action. */
  seenSeq: SeenSeq.optional(),
});

export const KeyedTimeResponse = z.object({ impulse: Impulse, entries: z.array(ActionEntry) });

export const EventImpulsesResponse = z.object({ impulses: z.array(Impulse), nextAfterSeq: z.string().nullable() });

export const EventPerson = z.object({
  userId: z.string(),
  displayName: z.string(),
  email: z.string(),
  role: EventRole,
  addedAt: z.string(),
});
export type EventPerson = z.infer<typeof EventPerson>;

/** Someone invited by email who hasn't made an account yet. They join the event when they do. */
export const EventInvite = z.object({
  id: z.string(),
  email: z.string(),
  role: EventRole,
  invitedBy: z.string().nullable(),
  createdAt: z.string(),
});
export type EventInvite = z.infer<typeof EventInvite>;

/** An invitation to an event, waiting for you to accept or decline. */
export const Invitation = z.object({
  id: z.string(),
  eventId: z.string(),
  eventName: z.string(),
  eventDate: z.string().nullable(),
  role: EventRole,
  invitedBy: z.string().nullable(),
  createdAt: z.string(),
});
export type Invitation = z.infer<typeof Invitation>;

export const EventPeople = z.object({
  people: z.array(EventPerson),
  invites: z.array(EventInvite),
  /** Leads only: people they've worked with (operators: everyone), to pick from. Anyone else is invited by email. */
  others: z.array(z.object({ id: z.string(), displayName: z.string(), email: z.string() })),
});
export type EventPeople = z.infer<typeof EventPeople>;

/** Add someone to an event: a person on the site (userId), or anyone by email. */
export const AddPersonRequest = z.object({
  userId: z.uuid().optional(),
  email: z.email('Enter a valid email address').max(200).optional(),
  role: EventRole.default('official'),
}).refine((r) => !!r.userId !== !!r.email, 'Give either userId or email');
export type AddPersonRequest = z.input<typeof AddPersonRequest>;

export const AddPersonResponse = z.object({
  /** They had an account and are on the event now. */
  added: EventPerson.nullable(),
  /**
   * They were invited to make an account. The link is returned only to site
   * admins (to pass on another way); a lead's invite goes by email only, so
   * nobody but the owner of the address can use it.
   */
  invited: z.object({ email: z.string(), url: z.string().nullable(), emailed: z.boolean(), emailError: z.string().nullable() }).nullable(),
  /** Whether the person added was told by email (added) or the invite was emailed. */
  emailed: z.boolean(),
  emailError: z.string().nullable(),
});
export type AddPersonResponse = z.infer<typeof AddPersonResponse>;

export const UpdatePersonRequest = z.object({ role: EventRole });

/** Event stream (server-sent events) names. */
export const CONSOLE_EVENTS = { impulse: 'impulse', action: 'action', ping: 'ping' } as const;

/** The conflict body when a set can't go live because another event is live on the same Timy. */
export interface LiveConflict {
  message: string;
  conflict: { eventId: string; name: string };
}

// ---------- sites and configurations ----------

/** A place where events are held, e.g. Mangahao or a river's top course. Anyone can see and add sites. */
export const SiteFields = z.object({
  name: z.string().trim().min(1).max(80),
  location: z.string().trim().max(200).nullable().default(null),
  /** IANA time zone, e.g. Pacific/Auckland. Events here take it. */
  timeZone: TimeZone.nullable().default(null),
  notes: z.string().max(2000).nullable().default(null),
});
export const CreateSiteRequest = SiteFields;
export type CreateSiteRequest = z.input<typeof CreateSiteRequest>;
export const UpdateSiteRequest = SiteFields.partial();
export type UpdateSiteRequest = z.input<typeof UpdateSiteRequest>;

export const Site = SiteFields.extend({ id: z.string(), createdAt: z.string() });
export type Site = z.infer<typeof Site>;

export const SiteSummary = Site.extend({
  configCount: z.int(),
  configs: z.array(z.object({ id: z.string(), name: z.string() })),
  uploaderCount: z.int(),
  /** Uploaders used here: linked by their admins or in a configuration. */
  uploaderIds: z.array(z.string()),
  /** Just the ones linked by their admins. */
  linkedUploaderIds: z.array(z.string()),
  /** You've been on an event here (to list your sites first). */
  youRaced: z.boolean(),
});
export type SiteSummary = z.infer<typeof SiteSummary>;

/** A saved setup for racing at a site: which uploaders, and the race-sheet columns. */
export const ConfigContent = z.object({
  name: z.string().trim().min(1).max(80),
  uploaderIds: z.array(z.uuid()).max(16),
  columns: z.array(Column).max(64),
});
export type ConfigContent = z.input<typeof ConfigContent>;

export const SiteConfig = z.object({
  id: z.string(),
  siteId: z.string(),
  version: z.int(),
  name: z.string(),
  uploaderIds: z.array(z.string()),
  columns: z.array(Column),
  updatedAt: z.string(),
  updatedBy: z.string(),
});
export type SiteConfig = z.infer<typeof SiteConfig>;

export const ConfigVersion = z.object({
  version: z.int(),
  name: z.string(),
  uploaderIds: z.array(z.string()),
  columns: z.array(Column),
  note: z.string().nullable(),
  createdBy: z.string(),
  createdAt: z.string(),
});
export type ConfigVersion = z.infer<typeof ConfigVersion>;

/**
 * A new configuration: given in full, made from an event's current setup, or
 * copied from another configuration (at this or another site).
 */
export const CreateConfigRequest = z.union([
  ConfigContent,
  z.object({ fromEvent: z.uuid(), name: z.string().trim().min(1).max(80) }),
  z.object({ copyFrom: z.uuid(), name: z.string().trim().min(1).max(80).optional() }),
]);
export type CreateConfigRequest = z.input<typeof CreateConfigRequest>;

export const RestoreConfigRequest = z.object({ version: z.int().min(1) });

/** An event in progress at a site: while there is one, only its people can change the site's configurations. */
export const SiteBusy = z.object({ eventId: z.string(), name: z.string(), lead: z.string().nullable() });
export type SiteBusy = z.infer<typeof SiteBusy>;

/** An uploader that's live on an event right now, for the uploader picker ("live on Waikato slalom (Sam)"). */
export const LiveUploader = z.object({ uploaderId: z.string(), eventId: z.string(), eventName: z.string(), lead: z.string().nullable() });
export type LiveUploader = z.infer<typeof LiveUploader>;

export const SiteDetail = z.object({
  site: Site,
  configs: z.array(SiteConfig),
  /** Uploaders used here: linked by their admins, or in one of the configurations. */
  uploaderIds: z.array(z.string()),
  busy: SiteBusy.nullable(),
  /** Whether you can change the configurations now. */
  canEditConfigs: z.boolean(),
});
export type SiteDetail = z.infer<typeof SiteDetail>;

// ---------- organisations (network mode) ----------
// Tags for finding things, never permissions: anyone can create one or tag
// themselves in. Only its creator renames it; operators rename, merge, delete.

const OrgName = z.string().trim().min(2, 'Give the organisation a name').max(80);
export const CreateOrganisationRequest = z.object({ name: OrgName });
export const RenameOrganisationRequest = z.object({ name: OrgName });
export const MergeOrganisationRequest = z.object({ into: z.uuid() });

export const Organisation = z.object({
  id: z.string(),
  name: z.string(),
  createdBy: z.string().nullable(),
  createdAt: z.string(),
  memberCount: z.int(),
  /** Uploaders whose admins are tagged into it. */
  uploaderCount: z.int(),
  /** You've tagged yourself in. */
  mine: z.boolean(),
  /** You created it (or you're an operator). */
  canRename: z.boolean(),
});
export type Organisation = z.infer<typeof Organisation>;

export const OrganisationDetail = z.object({
  organisation: Organisation,
  members: z.array(z.object({ id: z.string(), name: z.string() })),
  uploaderIds: z.array(z.string()),
});
export type OrganisationDetail = z.infer<typeof OrganisationDetail>;

// ---------- keys for AI assistants (network mode) ----------
// A person's keys for MCP clients such as Claude. Each acts as its person,
// through the MCP tools only; a read-only key gets only the reading tools.

/** The most keys one person can have at once. */
export const MAX_PERSONAL_KEYS = 10;

export const CreatePersonalKeyRequest = z.object({
  name: z.string().trim().min(1, 'Give the key a name, e.g. Claude on my laptop').max(40),
  readOnly: z.boolean().default(false),
});
export type CreatePersonalKeyRequest = z.input<typeof CreatePersonalKeyRequest>;

export const PersonalKey = z.object({
  id: z.string(),
  name: z.string(),
  /** The start of the key (apt_<prefix>_…), to tell keys apart. */
  prefix: z.string(),
  readOnly: z.boolean(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
});
export type PersonalKey = z.infer<typeof PersonalKey>;

/** A connected app you've signed in to that can look after your uploaders for you, until you sign out of it or this time. */
export const AppAccess = z.object({ clientId: z.string(), name: z.string(), url: z.string().nullable(), until: z.string() });
export type AppAccess = z.infer<typeof AppAccess>;

// ---------- read-only keys for apps (operators) ----------
// "Connect a slalom app": a key that only reads impulses and uploaders.

/**
 * A connected app's address, for Sign in with Apturo: https, or http on this computer only
 * (localhost, for trying it out). No query or #; a trailing / is dropped.
 */
export const AppUrl = z.string().trim().max(200)
  .refine((v) => { try { const u = new URL(v); return !u.search && !u.hash && !u.username && !u.password && (u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))); } catch { return false; } },
    'The app\'s address starts with https:// (http:// only for localhost), e.g. https://slalom.example.org')
  .transform((v) => { const u = new URL(v); return `${u.origin}${u.pathname.replace(/\/+$/, '')}`; });

export const CreateReadKeyRequest = z.object({
  name: z.string().trim().min(1, 'Give the key a name, e.g. Slalom app on the club laptop').max(60),
  /** The app's address, if it may also sign people in with this ledger (network mode). */
  appUrl: AppUrl.nullish(),
  /** With an address: the app may also look after uploaders for the people signed in to it. */
  manageUploaders: z.boolean().default(false),
  /** Every uploader, now and later. Otherwise only uploaderIds. */
  allUploaders: z.boolean().default(false),
  uploaderIds: z.array(z.uuid()).max(200).default([]),
}).refine((r) => r.allUploaders || r.uploaderIds.length > 0, { message: 'Choose at least one uploader, or every uploader' })
  .refine((r) => !r.manageUploaders || r.appUrl, { message: 'Looking after uploaders for people needs the app\'s address, so they can sign in to it' });
export type CreateReadKeyRequest = z.input<typeof CreateReadKeyRequest>;

export const ReadKey = z.object({
  id: z.string(),
  name: z.string(),
  /** The start of the key (ldr_<prefix>_…), to tell keys apart. */
  prefix: z.string(),
  allUploaders: z.boolean(),
  uploaders: z.array(z.object({ id: z.string(), name: z.string() })),
  createdBy: z.string().nullable(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
  /** Set when the app may also sign people in with this ledger: its address. */
  appUrl: z.string().nullable(),
  /** The app may also look after uploaders for the people signed in to it. */
  manageUploaders: z.boolean().default(false),
});
export type ReadKey = z.infer<typeof ReadKey>;

export const NewReadKey = z.object({ key: ReadKey, secret: z.string() });
export type NewReadKey = z.infer<typeof NewReadKey>;

/** A new key: the whole key is shown this once and never again. */
export const NewPersonalKey = z.object({ key: PersonalKey, secret: z.string() });
export type NewPersonalKey = z.infer<typeof NewPersonalKey>;

/** The body of a 409 when someone else changed what a change was about first. */
export const StaleConflict = z.object({
  message: z.string(),
  stale: z.object({ changed: z.array(z.string()), by: z.array(z.string()) }),
});
export type StaleConflict = z.infer<typeof StaleConflict>;
