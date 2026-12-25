/**
 * The ledger's wire format, shared by the ledger service and everything that
 * talks to it. The ledger is sport-agnostic: nothing here knows about bibs,
 * events, penalties or which channel is a start.
 */
import { tryParseTimeOfDay } from '@apturo-timing/exact-time';
import { z } from 'zod';

/** Ledger sequence numbers are 64-bit, so they travel as decimal strings. */
export const SeqString = z.string().regex(/^\d{1,19}$/, 'expected a sequence number');

export const Channel = z.string().regex(/^[A-Za-z0-9_-]{1,16}$/, 'channel: 1 to 16 letters, digits, - or _');

/**
 * Flags describe the impulse as the device or uploader saw it. Common ones:
 * `manual` (manual impulse on the device), `keyed` (time keyed in by a person),
 * `cleared` (deleted on the device), `invalid` (device marked it invalid),
 * `test` (a test impulse, see TEST_FLAG), `estimated` (see ESTIMATED_FLAG).
 */
export const Flag = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/, 'flag: lowercase letters, digits and -');

/**
 * A test impulse, from an uploader's Test button: it travels the same way as
 * a real time (the uploader's queue, the ledger, an event's live stream) to
 * show the route works, without a device. It's stored like any impulse, and
 * shown in the Activity view and when identifying uploaders, but never goes on a
 * race sheet.
 */
export const TEST_FLAG = 'test';
/** The channel test impulses use. */
export const TEST_CHANNEL = 'TEST';
export const isTestImpulse = (i: { flags: readonly string[] }): boolean => i.flags.includes(TEST_FLAG);
/**
 * An impulse from an uploader's built-in simulator: a person pressed a button for a channel
 * instead of a device firing it. Unlike a test impulse it's a real time on a real channel, and
 * goes on race sheets like any other; the flag only says where it came from.
 */
export const SIMULATED_FLAG = 'simulated';

/**
 * The device lost sight of the competitor at the line and worked the time out from how they were
 * moving (a camera). It's used like any other time; race sheets say so beside it.
 */
export const ESTIMATED_FLAG = 'estimated';

export const DeviceTime = z
  .string()
  .refine((s) => tryParseTimeOfDay(s) !== null, 'deviceTime: expected HH:MM:SS with up to 6 decimals');

/** One impulse as an uploader sends it. */
export const ImpulseInput = z.object({
  /** Chosen by the uploader (UUID). Sending the same id again is safe: it is stored once. */
  id: z.uuid(),
  channel: Channel,
  /** Time of day exactly as the device reported it. */
  deviceTime: DeviceTime,
  /** The device's own impulse number, if it has one. It may restart when the device is cleared. */
  deviceNumber: z.int().min(0).max(2_147_483_647).nullish(),
  flags: z.array(Flag).max(10).default([]),
  /** The raw line from the device, for audit. */
  raw: z.string().max(1000).nullish(),
  /** When the uploader received it from the device (ISO 8601). */
  deviceReceivedAt: z.iso.datetime({ offset: true }).nullish(),
  /**
   * Who crossed, when the device knows: a bib read by a camera, a timing chip.
   * Timys never send one. Optional.
   */
  identifier: z.string().trim().min(1).max(64).nullish(),
  /** Free-form extra detail, e.g. who keyed a time in. Kept small. */
  meta: z.record(z.string(), z.unknown()).nullish(),
});
export type ImpulseInput = z.input<typeof ImpulseInput>;

export const MAX_BATCH = 500;
export const PostImpulsesRequest = z.object({ impulses: z.array(ImpulseInput).min(1).max(MAX_BATCH) });
export type PostImpulsesRequest = z.input<typeof PostImpulsesRequest>;

/** created: stored now. duplicate: already stored, identical. conflict: id already used for a different impulse. */
export const PostStatus = z.enum(['created', 'duplicate', 'conflict']);
export type PostStatus = z.infer<typeof PostStatus>;

export const PostImpulsesResponse = z.object({
  results: z.array(z.object({ id: z.string(), seq: SeqString.nullable(), status: PostStatus })),
});
export type PostImpulsesResponse = z.infer<typeof PostImpulsesResponse>;

/** One impulse as the ledger stores and returns it. */
export const Impulse = z.object({
  seq: SeqString,
  id: z.string(),
  uploaderId: z.string(),
  channel: z.string(),
  deviceTime: z.string(),
  /** Microseconds since midnight, as a decimal string. Exact. */
  timeMicros: z.string(),
  /** Decimal places the device reported. */
  decimals: z.int(),
  deviceNumber: z.int().nullable(),
  flags: z.array(z.string()),
  raw: z.string().nullable(),
  deviceReceivedAt: z.string().nullable(),
  /** When the ledger stored it. */
  receivedAt: z.string(),
  identifier: z.string().nullable().default(null),
  meta: z.record(z.string(), z.unknown()).nullable(),
});
export type Impulse = z.infer<typeof Impulse>;

export const ListImpulsesQuery = z.object({
  afterSeq: SeqString.optional(),
  uploaderId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(500),
});
export type ListImpulsesQuery = z.input<typeof ListImpulsesQuery>;

export const ListImpulsesResponse = z.object({
  impulses: z.array(Impulse),
  /** Pass as afterSeq to get the next page. Null when there were no results. */
  nextAfterSeq: SeqString.nullable(),
});
export type ListImpulsesResponse = z.infer<typeof ListImpulsesResponse>;

/**
 * Uploaders send a device's impulses to the ledger: one uploader per device.
 * What's behind it (a Timy, a button, a camera) is only a note (device).
 */

/** What kind of thing produces impulses, e.g. timer or manual (people keying times in). */
export const UploaderKind = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);

export const CreateUploaderRequest = z.object({
  name: z.string().trim().min(1).max(100),
  /** Any kind but manual, which is the race sheet's own (keyed-in times). */
  kind: UploaderKind.refine((k) => k !== 'manual', 'The kind "manual" is reserved for the race sheet').default('timer'),
  description: z.string().max(500).nullish(),
  /** What's behind it, for people: e.g. "ALGE Timy3, serial 12345". */
  device: z.string().max(200).nullish(),
});
export type CreateUploaderRequest = z.input<typeof CreateUploaderRequest>;

/** Change an uploader (its admins only). */
export const UpdateUploaderRequest = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().max(500).nullable(),
  device: z.string().max(200).nullable(),
}).partial();
export type UpdateUploaderRequest = z.input<typeof UpdateUploaderRequest>;

/** Make someone with an account an admin of an uploader. */
export const AddUploaderAdminRequest = z.object({ email: z.email().max(200) });

export const UploaderAdmin = z.object({ id: z.string(), name: z.string() });

/** Device impulses that never reached the uploader, by the device's own numbers (e.g. Timy impulses #1 to #12). */
export const MissedImpulses = z.object({
  from: z.int().min(0),
  to: z.int().min(0),
  /** When the uploader noticed: the first impulse after the gap arrived. */
  noticedAt: z.iso.datetime({ offset: true }),
});
export type MissedImpulses = z.infer<typeof MissedImpulses>;

export const UploaderStatus = z.object({
  checkedInAt: z.string(),
  /** Checked in within the last 90 seconds. */
  online: z.boolean(),
  deviceConnected: z.boolean().nullable(),
  /**
   * The device's clock minus the ledger's, in ms (rough: within a few ms on a
   * LAN). Compare two uploaders' values to see whether their clocks agree.
   */
  clockOffsetMs: z.number().nullable(),
  queued: z.int().nullable(),
  software: z.string().nullable(),
  /** Gaps in the device's impulse numbers the uploader noticed in the last 12 hours: impulses it never received. */
  missed: z.array(MissedImpulses).default([]),
  /** Someone cleared the missed-impulse warnings then: gaps noticed before it aren't in `missed`. */
  missedCleared: z.object({ at: z.string(), by: z.string().nullable() }).nullable().default(null),
});
export type UploaderStatus = z.infer<typeof UploaderStatus>;

export const Uploader = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.string(),
  description: z.string().nullable(),
  device: z.string().nullable().default(null),
  createdAt: z.string(),
  /** Who looks after it (network mode). Only they can change it or see its keys. */
  admins: z.array(UploaderAdmin).default([]),
  /** Whether you can change it: you're an admin, an operator, the admin token, or in local mode. */
  canManage: z.boolean().default(true),
  /** When its newest impulse arrived. */
  lastImpulseAt: z.string().nullable().default(null),
  /** Organisations its admins have tagged themselves into (network mode), for finding a club's uploaders. */
  organisations: z.array(z.object({ id: z.string(), name: z.string() })).default([]),
  /** What it said when it last checked in. Null if it never has. */
  status: UploaderStatus.nullable().default(null),
});
export type Uploader = z.infer<typeof Uploader>;

export const UploaderKey = z.object({
  id: z.string(),
  /** Safe to show and log; identifies the key. */
  prefix: z.string(),
  createdAt: z.string(),
  revokedAt: z.string().nullable(),
});
export type UploaderKey = z.infer<typeof UploaderKey>;

/** Returned once when a key is created. The full key is never shown again. */
export const NewUploaderKey = UploaderKey.extend({ key: z.string() });
export type NewUploaderKey = z.infer<typeof NewUploaderKey>;

export const CreateUploaderResponse = z.object({ uploader: Uploader, key: NewUploaderKey });
export type CreateUploaderResponse = z.infer<typeof CreateUploaderResponse>;

export const UploaderWithKeys = Uploader.extend({ keys: z.array(UploaderKey) });
export type UploaderWithKeys = z.infer<typeof UploaderWithKeys>;

// ---------- registering, checking in, identifying ----------

/** How long an uploader can go without checking in before it shows as offline. */
export const ONLINE_WITHIN_MS = 90_000;

/**
 * A pairing code as people type it: letters and digits, with or without the
 * dash. Codes avoid look-alike characters (0/O, 1/I/L).
 */
export const PAIRING_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const normalisePairingCode = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** An uploader with no key asks for one. Local mode registers it straight away; network mode gives a pairing code. */
export const StartPairingRequest = z.object({
  /** What to call it, e.g. "Start box". People can rename it later. */
  name: z.string().trim().min(1).max(100).optional(),
  device: z.string().trim().max(200).optional(),
});
export type StartPairingRequest = z.input<typeof StartPairingRequest>;

/**
 * waiting: a person hasn't typed the code in yet. paired: the key works now.
 * expired: nobody typed it in time; ask for a new code.
 */
export const PairingState = z.enum(['waiting', 'paired', 'expired']);

export const PairingStatus = z.object({
  status: PairingState,
  /** e.g. K7P-4QX. */
  code: z.string(),
  expiresAt: z.string(),
  uploader: z.object({ id: z.string(), name: z.string() }).nullable(),
});
export type PairingStatus = z.infer<typeof PairingStatus>;

/** The key comes back once, here. It only works once someone types the code in (network mode). */
export const StartPairingResponse = PairingStatus.extend({ key: z.string() });
export type StartPairingResponse = z.infer<typeof StartPairingResponse>;

/** A signed-in person types the code in: a new uploader (they're its admin), or a new key for one they look after. */
export const ClaimPairingRequest = z.object({
  code: z.string().trim().min(4).max(20),
  name: z.string().trim().min(1).max(100).optional(),
  device: z.string().trim().max(200).optional(),
  /** Give the device a key to this existing uploader instead (e.g. a replacement computer). */
  uploaderId: z.uuid().optional(),
});
export type ClaimPairingRequest = z.input<typeof ClaimPairingRequest>;

/** What an uploader reports about itself every 30 seconds or so. */
export const CheckInRequest = z.object({
  /** Whether it can reach its device (e.g. the Timy's cable is in). */
  deviceConnected: z.boolean().nullish(),
  /** The device's clock minus this computer's clock, in ms, from the device's last clock tick. */
  clockOffsetMs: z.number().min(-86_400_000).max(86_400_000).nullish(),
  /** This computer's clock minus the ledger's, in ms, measured on the last check-in. */
  computerOffsetMs: z.number().min(-86_400_000).max(86_400_000).nullish(),
  /** Impulses waiting to be delivered. */
  queued: z.int().min(0).nullish(),
  /** e.g. "apturo-uploader 0.1.0". */
  software: z.string().max(100).nullish(),
  /** Gaps in the device's impulse numbers noticed in the last 12 hours, oldest first. */
  missed: z.array(MissedImpulses).max(20).nullish(),
});
export type CheckInRequest = z.input<typeof CheckInRequest>;

/** How busy a ledger is (GET /v1/info), for hosting that stops an idle ledger and starts it on demand. */
export const LedgerActivity = z.object({
  /** Seconds since this ledger process started. */
  upSeconds: z.number(),
  /** Seconds since an impulse was last stored, or null if none since it started. */
  sinceImpulseSeconds: z.number().nullable(),
  /** Seconds since a person last did something in the console or through an assistant, or null. */
  sincePersonSeconds: z.number().nullable(),
  /** Events with a live set. */
  liveSets: z.number(),
});
export type LedgerActivity = z.infer<typeof LedgerActivity>;

/** GET /v1/info: what anyone may know about a ledger before signing in. */
export const LedgerInfo = z.object({
  mode: z.enum(['local', 'network']),
  siteName: z.string().nullish(),
  /** Which build is running, if the ledger was told (LEDGER_RELEASE). */
  release: z.string().nullish(),
  /** Whether this ledger's screens carry a link to whoever hosts it (see promotion.ts). */
  promotion: z.string().nullish(),
  signup: z.string(),
  serverTime: z.string(),
  activity: LedgerActivity.optional(),
}).passthrough();
export type LedgerInfo = z.infer<typeof LedgerInfo>;

export const CheckInResponse = z.object({
  /** The ledger's clock, so the uploader can tell how far off its own clock is. */
  serverTime: z.string(),
  uploader: z.object({ id: z.string(), name: z.string() }),
});
export type CheckInResponse = z.infer<typeof CheckInResponse>;


/** An impulse arriving, without its time: for "fire to identify". */
export const Fired = z.object({ seq: SeqString, uploaderId: z.string(), channel: z.string(), receivedAt: z.string() });
export type Fired = z.infer<typeof Fired>;
export const FiredResponse = z.object({ fired: z.array(Fired), lastSeq: SeqString });
export type FiredResponse = z.infer<typeof FiredResponse>;

/** Server-sent event names on GET /v1/impulses/stream. */
export const STREAM_EVENTS = { impulse: 'impulse.received', ping: 'ping' } as const;

/** An uploader as an app with a read-only key sees it (GET /v1/read/uploaders). */
export const ReadableUploader = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.string(),
  description: z.string().nullable(),
  device: z.string().nullable(),
  /** When its newest impulse arrived. */
  lastImpulseAt: z.string().nullable(),
  /** The sites it's used at (linked by its keepers, or in a site's setup). */
  siteIds: z.array(z.string()).default([]),
  /** Checked in with the ledger in the last little while (its uploader is running). */
  online: z.boolean().default(false),
  /** When it last checked in (null: never). */
  checkedInAt: z.string().nullable().default(null),
  /** Whether it can reach its device (null: it hasn't said). */
  deviceConnected: z.boolean().nullable().default(null),
  /** Its device's clock minus the ledger's, in ms, as of that check-in (null: not known). See checkClocks. */
  clockOffsetMs: z.number().nullable().default(null),
  /** With ?person=: whether that person keeps it (registered it, or was made one of its admins). */
  yours: z.boolean().optional(),
});
export type ReadableUploader = z.infer<typeof ReadableUploader>;

/** The channels an uploader has sent on lately, newest first. */
export const UploaderChannels = z.object({ channels: z.array(z.object({ channel: z.string(), lastAt: z.string() })) });
export type UploaderChannels = z.infer<typeof UploaderChannels>;

/** A time column of a site's setup: a name, a role and its channels in priority order (beam, backup beam, button). */
export const ReadableColumn = z.object({
  name: z.string(),
  role: z.enum(['start', 'split', 'finish', 'ignored']),
  channels: z.array(z.object({ uploaderId: z.string(), channel: z.string() })),
});
export type ReadableColumn = z.infer<typeof ReadableColumn>;

/**
 * A site as an app with a read-only key sees it (GET /v1/read/sites): where races are held, and
 * its saved setups (configurations), each with its uploaders and time columns. Only setups whose
 * uploaders the key may all read are listed.
 */
export const ReadableSite = z.object({
  id: z.string(),
  name: z.string(),
  location: z.string().nullable(),
  timeZone: z.string().nullable(),
  configs: z.array(z.object({
    id: z.string(),
    name: z.string(),
    version: z.int(),
    uploaderIds: z.array(z.string()),
    columns: z.array(ReadableColumn),
  })),
  /** Uploaders whose admins say they're used here (setups may use others). */
  linkedUploaderIds: z.array(z.string()).default([]),
});
export type ReadableSite = z.infer<typeof ReadableSite>;

/**
 * Accounts deleted after a time (the ledger's `sub` for each, as Sign in with Apturo gives it), so
 * an app that signs people in can delete what it keeps about them too. `until`: ask again from here.
 */
export const DeletedAccounts = z.object({ accounts: z.array(z.string()), until: z.string() });
export type DeletedAccounts = z.infer<typeof DeletedAccounts>;
