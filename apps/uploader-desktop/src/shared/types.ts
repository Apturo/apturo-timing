/**
 * What the main process, the background uploaders and the window share.
 * Types only (and a few plain constants), so the window can import it.
 */

export const APTURO_URL = 'https://ledger.apturo.app';

/**
 * Apturo Uploader is Apturo's app: a quiet link to Apturo's coaching marketplace on the
 * "All set" step, at the foot of Settings and in the tray menu. The same line and mark as
 * the hosted console (ledger-client's promotion.ts; copied because the window can't load
 * packages).
 */
export const APTURO_PROMO = {
  line: 'Free timing from Apturo, the coaching marketplace for every sport',
  link: (content: string) => `https://apturo.app/?utm_source=apturo-timing&utm_medium=uploader&utm_content=${encodeURIComponent(content)}`,
  mark: (size: number) => `<svg class="apturo-mark" xmlns="http://www.w3.org/2000/svg" viewBox="-110 -110 220 220" width="${size}" height="${size}" aria-hidden="true" focusable="false"><g fill="currentColor">`
    + '<path d="M 0 -100 A 100 100 0 0 1 86.6 -50 L 32.9 -19 Z"/><path d="M 86.6 50 A 100 100 0 0 1 0 100 L 0 38 Z"/>'
    + '<path d="M 0 100 A 100 100 0 0 1 -86.6 50 L -32.9 19 Z"/><path d="M -86.6 50 A 100 100 0 0 1 -86.6 -50 L -32.9 -19 Z"/>'
    + '<path d="M -86.6 -50 A 100 100 0 0 1 0 -100 L 0 -38 Z"/><path d="M 86.6 -50 A 100 100 0 0 1 86.6 50 L 32.9 19 Z"/>'
    + '<circle cx="0" cy="0" r="15"/></g></svg>',
} as const;

/** One uploader: a Timy and the ledger it sends to. */
export interface UploaderSettings {
  id: string;
  name: string;
  /** tcp://host:port or serial:///dev/...?baud=9600 */
  timy: string;
  /** Null until set-up has chosen a ledger. */
  ledgerUrl: string | null;
  ledgerKind: LedgerKind | null;
  paused: boolean;
  /** Commands sent to the Timy after connecting, comma separated. */
  timyInit: string;
  /** Set the Timy's clock from this computer on connect. */
  syncClock: boolean;
  /** The simulator's buttons, in order. */
  simButtons: SimButton[];
}

/** One simulator button: pressing it sends a real impulse on `channel`. */
export interface SimButton {
  channel: string;
  /** What the button says, e.g. Start; blank shows the channel. */
  label: string;
}

/** The simulator's buttons until someone changes them. */
export const DEFAULT_SIM_BUTTONS: SimButton[] = ['C0', 'C1', 'C2', 'C3'].map((channel) => ({ channel, label: '' }));
/** A channel name the ledger takes (and not TEST, which is for test impulses). */
export const isSimChannel = (c: string): boolean => /^[A-Za-z0-9_-]{1,16}$/.test(c) && c !== 'TEST';

export type LedgerKind = 'apturo' | 'network';

export interface AppSettings {
  version: 1;
  uploaders: UploaderSettings[];
  startAtLogin: boolean;
  keepAwake: boolean;
  /** Where the Apturo button points. */
  apturoUrl: string;
}

/** The uploader's own figures, as reported by the background process. */
export interface EngineStats {
  pairingCode: string | null;
  uploaderName: string | null;
  lastCheckIn: string | null;
  timyConnected: boolean;
  queued: number;
  delivered: number;
  conflicts: number;
  rejected: number;
  lastTick: string | null;
  clockOffsetMs: number | null;
  computerOffsetMs: number | null;
  lastError: string | null;
  lastImpulse: { channel: string; time: string; at: string } | null;
  lastLedgerContact: string | null;
  keyRefused: boolean;
  missed: { from: number; to: number; noticedAt: string }[];
}

export type Health = 'green' | 'amber' | 'red' | 'grey';

/** One impulse as queued for the ledger (the parts the live view shows). */
export interface FeedImpulse {
  id: string;
  channel: string;
  deviceTime: string;
  deviceNumber: number | null;
  flags: string[];
  /** When this computer received it. */
  heardAt: string;
}

/** What the ledger said about one impulse. rejected: it never will accept it. */
export interface Delivery { id: string; seq: string | null; status: 'created' | 'duplicate' | 'conflict' | 'rejected' }

/** A line in the live view: an impulse, and what's happened to it. */
export interface FeedEntry extends FeedImpulse {
  test: boolean;
  /** waiting: on disk here, not yet in the ledger. */
  status: 'waiting' | Delivery['status'];
  /** The ledger's number for it, once it has it. */
  seq: string | null;
  deliveredAt: string | null;
}

export interface UploaderView {
  settings: UploaderSettings;
  /** stopped: paused or not set up. restarting: the background process stopped unexpectedly and is coming back. */
  run: 'stopped' | 'starting' | 'running' | 'restarting';
  stats: EngineStats | null;
  health: Health;
  /** One line for the menu and the settings page. */
  summary: string;
  /** Problems worth reading, in plain words. */
  problems: string[];
  codes: ProblemCode[];
}

export type ProblemCode = 'restarting' | 'key' | 'timy' | 'rejected' | 'disk' | 'pairing' | 'ledger' | 'queued' | 'missed';

export interface AppView {
  settings: AppSettings;
  uploaders: UploaderView[];
  health: Health;
  platform: NodeJS.Platform;
  version: string;
  dataDir: string;
  computerName: string;
  /** Free space where the queues live, in bytes. */
  freeBytes: number | null;
}

export interface SerialPortChoice {
  path: string;
  label: string;
  detail: string;
  likely: boolean;
}

export type ProbeEvent =
  | { type: 'connected' }
  | { type: 'failed'; message: string }
  | { type: 'disconnected' }
  | { type: 'tick'; timy: string; offsetMs: number | null }
  | { type: 'impulse'; channel: string; time: string; number: number }
  | { type: 'unknown'; raw: string };

export type LedgerProblem =
  | 'no-network'
  | 'no-internet'
  | 'not-available'
  | 'not-found'
  | 'refused'
  | 'unreachable'
  | 'timeout'
  | 'tls'
  | 'not-a-ledger'
  | 'database'
  | 'asleep'
  | 'bad-address'
  | 'other';

export type LedgerCheck =
  | {
      ok: true;
      url: string;
      siteName: string;
      mode: 'local' | 'network';
      roundTripMs: number;
      /** This computer's clock minus the ledger's, in ms. */
      clockOffsetMs: number | null;
    }
  | { ok: false; url: string | null; problem: LedgerProblem; message: string; hints: string[] };

/** What the window can ask of the main process. */
export interface Bridge {
  state(): Promise<AppView>;
  onState(cb: (v: AppView) => void): () => void;
  listPorts(): Promise<SerialPortChoice[]>;
  /** Listen to a Timy. Impulses heard go into that uploader's queue. */
  probeStart(uploaderId: string, timy: string): Promise<void>;
  probeStop(): Promise<void>;
  onProbe(cb: (e: ProbeEvent) => void): () => void;
  checkLedger(kind: LedgerKind, address: string): Promise<LedgerCheck>;
  /** Make an uploader that isn't set up yet, to hold anything heard while testing. */
  createDraft(): Promise<UploaderSettings>;
  update(id: string, patch: Partial<Omit<UploaderSettings, 'id'>>): Promise<void>;
  /** Choose the ledger and start uploading (pairing if needed). */
  connect(id: string, kind: LedgerKind, url: string): Promise<void>;
  setPaused(id: string, paused: boolean): Promise<void>;
  /** Drop the key and get a new one (pair again). */
  forgetKey(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  setApp(patch: Partial<Pick<AppSettings, 'startAtLogin' | 'keepAwake' | 'apturoUrl'>>): Promise<void>;
  log(id: string | null): Promise<string[]>;
  /** Each new log line as it's written; `labelled` carries the uploader's name, for the Everything view. */
  onLog(cb: (l: { id: string; line: string; labelled: string }) => void): () => void;
  /** The latest impulses, newest last. */
  feed(id: string): Promise<FeedEntry[]>;
  onFeed(cb: (id: string, e: FeedEntry) => void): () => void;
  /** Send a test impulse to the ledger (channel TEST). Resolves with its id. */
  sendTest(id: string): Promise<string>;
  /** The simulator: send a real impulse on this channel, timed now. Resolves with its id. */
  simulate(id: string, channel: string): Promise<string>;
  openExternal(url: string): Promise<void>;
  showDataFolder(): Promise<void>;
  closeWindow(): Promise<void>;
}

/** Problems that can hold up a test impulse: it's made on this computer, so the Timy never matters. */
const HOLDS_UP_A_TEST: ProblemCode[] = ['restarting', 'key', 'pairing', 'ledger', 'disk'];

/**
 * Why a test impulse hasn't reached the ledger yet, in plain words: the first problem on the
 * way to the ledger, or (none found) that the ledger hasn't answered, which is usually it
 * starting after a sleep.
 */
export function testDelayReason(u: Pick<UploaderView, 'problems' | 'codes'> | undefined): string {
  const i = u ? u.codes.findIndex((c) => HOLDS_UP_A_TEST.includes(c)) : -1;
  return i >= 0 ? u!.problems[i]! : 'The ledger hasn\'t answered yet. A ledger that has been asleep takes about a minute to start.';
}
