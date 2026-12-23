import { formatTimeOfDay, MAX_DECIMALS, type TimeOfDay, tryParseTimeOfDay } from '@apturo-timing/exact-time';
import { DAY_MICROS } from './replay.js';

/** Read a typed run time: 2:15.33, 135.33 or 1:02:15.3. */
export function parseRunTime(t: string): { micros: bigint; decimals: number } | null {
  const m = /^(?:(\d+):)?(?:(\d+):)?(\d+)(?:\.(\d{1,6}))?$/.exec(t);
  if (!m) return null;
  const [h, mi] = m[2] !== undefined ? [Number(m[1]), Number(m[2])] : [0, Number(m[1] ?? 0)];
  const fr = m[4] ?? '';
  const micros = BigInt(((h * 60 + mi) * 60 + Number(m[3])) * 1_000_000) + BigInt((fr + '000000').slice(0, 6));
  return { micros, decimals: fr.length };
}

/** A time already on the boat's row: its time of day and its place on the running clock. */
export interface PlacedTime { at: bigint; time: TimeOfDay }

/**
 * A backup time keyed in by hand, as a time of day and a place on the running clock. The person
 * types a time of day (10:03:15.45) or a run time (2:15.33 or 135.33), which is counted from the
 * boat's start (or back from its finish, when keying a start). `clock` places a typed time of day
 * on the running clock. Refuses a time that would put the finish before the start. `as` says which
 * the text is when the screen knows (otherwise HH:MM:SS is a time of day and anything else a run time).
 */
export function keyedTime(
  typed: string,
  cell: { isStart: boolean; start?: PlacedTime; finish?: PlacedTime },
  clock: (todMicros: bigint) => bigint,
  as?: 'time' | 'run',
): { time: string; at: bigint } | { error: string } {
  const txt = typed.trim();
  const { isStart, start, finish } = cell;
  const tod = as !== 'run' && /^\d{1,2}:\d{2}:\d{2}(\.\d+)?$/.test(txt) ? tryParseTimeOfDay(txt.replace(/^(\d):/, '0$1:')) : null;
  if (as === 'time' && !tod) return { error: 'A time of day looks like 10:14:05.31.' };
  let time: string, at: bigint;
  if (tod) { time = tod.text; at = clock(tod.micros); } else {
    const run = parseRunTime(txt);
    if (!run) return { error: 'Not a time I understand.' };
    const other = isStart ? finish : start;
    if (!other) return { error: isStart ? 'A run time needs a finish time on this row.' : 'A run time needs a start time on this row.' };
    const d = Math.max(other.time.decimals, run.decimals);
    at = isStart ? other.at - run.micros : other.at + run.micros;
    time = formatTimeOfDay(((at % DAY_MICROS) + DAY_MICROS) % DAY_MICROS, Math.min(d, MAX_DECIMALS));
  }
  if (!isStart && start && at <= start.at) return { error: `${time} is before this boat's start (${start.time.text}).` };
  if (isStart && finish && at >= finish.at) return { error: `${time} is after this boat's finish (${finish.time.text}).` };
  return { time, at };
}
