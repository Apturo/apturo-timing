import type { EngineStats, Health, ProblemCode, UploaderSettings, UploaderView } from '../shared/types.js';

/** How long the Timy can be missing before it's a problem (a cable being re-plugged is fine). */
export const TIMY_GRACE_MS = 10_000;
/** How long impulses can wait before it's worth showing. */
export const QUEUE_GRACE_MS = 10_000;
/** Below this, the queues' disk is nearly full. */
export const LOW_DISK_BYTES = 200 * 1024 * 1024;

export interface Timing {
  now: number;
  /** When the background uploader last started. */
  startedAt: number | null;
  /** Since when the Timy has been unreachable, if it is. */
  timyLostSince: number | null;
  /** Since when impulses have been waiting, if they are. */
  queuedSince: number | null;
  /** How long without hearing from the ledger before it counts as unreachable. */
  ledgerStaleMs: number;
  freeBytes: number | null;
}

const RANK: Record<Health, number> = { grey: 0, green: 1, amber: 2, red: 3 };
export const worst = (hs: Health[]): Health => hs.reduce<Health>((w, h) => (RANK[h] > RANK[w] ? h : w), hs.length ? 'green' : 'grey');

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const gapText = (g: { from: number; to: number }) => (g.from === g.to ? `#${g.from}` : `#${g.from}–#${g.to}`);

export interface Problem {
  code: ProblemCode;
  level: 'red' | 'amber';
  text: string;
}

/** Green, amber, red or grey for one uploader, with a summary line and any problems in plain words. */
export function assess(
  s: UploaderSettings,
  run: UploaderView['run'],
  stats: EngineStats | null,
  t: Timing,
): Pick<UploaderView, 'health' | 'summary' | 'problems' | 'codes'> {
  if (!s.ledgerUrl) return { health: 'grey', summary: 'Not set up yet', problems: [], codes: [] };
  if (s.paused) return { health: 'grey', summary: 'Paused', problems: ['Paused: times from this Timy aren\'t being collected. The Timy keeps them in its memory.'], codes: [] };
  if (run === 'restarting') {
    return { health: 'red', summary: 'Restarting after a problem', problems: ['The uploader stopped unexpectedly and is starting again. See the log.'], codes: ['restarting'] };
  }
  if (run !== 'running' || !stats) return { health: 'grey', summary: 'Starting…', problems: [], codes: [] };

  const found: Problem[] = [];
  const add = (code: ProblemCode, level: Problem['level'], text: string) => found.push({ code, level, text });
  if (stats.keyRefused) {
    add('key', 'red', 'The ledger doesn\'t recognise this uploader any more. It may have been removed in the console: choose Pair again.');
  }
  if (!stats.timyConnected && t.timyLostSince !== null && t.now - t.timyLostSince >= TIMY_GRACE_MS) {
    add('timy', 'red', 'Can\'t reach the Timy. Check it\'s switched on and the cable or network adapter is connected.');
  }
  const bad = stats.rejected + stats.conflicts;
  if (bad) add('rejected', 'red', `The ledger wouldn't accept ${plural(bad, 'impulse')}. They're kept in rejected.jsonl in the data folder.`);
  if (t.freeBytes !== null && t.freeBytes < LOW_DISK_BYTES) add('disk', 'red', 'This computer\'s disk is nearly full. Waiting impulses need space.');

  if (stats.pairingCode) add('pairing', 'amber', `Waiting for someone to type pairing code ${stats.pairingCode} into the console.`);
  const since = stats.lastLedgerContact ? Date.parse(stats.lastLedgerContact) : t.startedAt;
  const ledgerStale = !stats.pairingCode && since !== null && t.now - since >= t.ledgerStaleMs;
  if (ledgerStale) {
    add('ledger', 'amber', `Can't reach the ledger${stats.lastError ? ` (${stats.lastError})` : ''}. Times are kept safely on this computer and sent when it's back.`);
  } else if (stats.queued > 0 && t.queuedSince !== null && t.now - t.queuedSince >= QUEUE_GRACE_MS && !stats.pairingCode) {
    add('queued', 'amber', `${plural(stats.queued, 'impulse')} waiting to send.`);
  }
  if (stats.missed.length) {
    add('missed', 'amber', `Timy impulses ${stats.missed.map(gapText).join(', ')} fired while this uploader wasn't listening. Find them in the Timy's memory or printout.`);
  }

  const parts: string[] = [];
  if (stats.pairingCode) parts.push(`Pairing code ${stats.pairingCode}`);
  else {
    parts.push(stats.timyConnected ? 'Timy connected' : 'Timy not connected');
    parts.push(ledgerStale ? `ledger unreachable, ${stats.queued} waiting` : `${stats.queued} waiting`);
  }
  if (stats.lastImpulse) parts.push(`last impulse ${stats.lastImpulse.time.slice(0, 8)}`);
  found.sort((a, b) => Number(b.level === 'red') - Number(a.level === 'red'));
  const health: Health = found.some((p) => p.level === 'red') ? 'red' : found.length ? 'amber' : 'green';
  return { health, summary: parts.join(' · '), problems: found.map((p) => p.text), codes: found.map((p) => p.code) };
}
