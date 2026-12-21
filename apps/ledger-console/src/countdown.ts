/**
 * Start countdown: a reminder for the operator when a boat is due to go (they often get a radio
 * call too). From 30 s before a boat's scheduled start its bib gets a small green dot, which
 * pulses for the last 5 s; with beeps on, there's a short beep each second from 5 to 1 and a
 * long one at 0, as on a start clock. Only for the live set's boats that haven't started.
 *
 * Scheduled starts are times of day where the race is: the event's time zone if it has one,
 * otherwise this computer's.
 */

const DAY_MS = 86_400_000;
/** The dot shows from this long before a boat's start… */
const DOT_BEFORE_MS = 30_000;
/** …until it starts, or this long after its scheduled time if it hasn't. */
const DOT_AFTER_MS = 60_000;
const BEEPS = 5;

export interface Due { rowId: string; bib: string; sched: string }

const fmt = new Map<string, Intl.DateTimeFormat>();
/** Milliseconds since midnight now, where the race is. */
export function todMs(zone: string | null, d = new Date()): number {
  if (!zone) return ((d.getHours() * 60 + d.getMinutes()) * 60 + d.getSeconds()) * 1000 + d.getMilliseconds();
  let f = fmt.get(zone);
  if (!f) {
    try { f = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }); }
    catch { return todMs(null, d); }
    fmt.set(zone, f);
  }
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  return ((Number(p.hour) * 60 + Number(p.minute)) * 60 + Number(p.second)) * 1000 + d.getMilliseconds();
}

/** A scheduled start (10:04:00) in ms since midnight, or null. */
export function schedMs(s: string): number | null {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2})(\.\d+)?)?$/.exec(s.trim());
  if (!m) return null;
  return ((Number(m[1]) * 60 + Number(m[2])) * 60 + Number(m[3] ?? 0)) * 1000 + Math.round(Number(m[4] ?? 0) * 1000);
}

/** How long until a time of day, -12 h to +12 h, so it works across midnight. */
export function untilMs(target: number, now: number): number {
  let d = (target - now) % DAY_MS;
  if (d > DAY_MS / 2) d -= DAY_MS;
  if (d < -DAY_MS / 2) d += DAY_MS;
  return d;
}

export interface CountdownState { dot: boolean; counting: boolean; left: number }
/** Whether a boat due in `ms` gets the dot, and whether it's in the last 5 s. */
export function dueState(ms: number): CountdownState {
  return { dot: ms <= DOT_BEFORE_MS && ms > -DOT_AFTER_MS, counting: ms <= BEEPS * 1000 && ms > -1000, left: Math.max(0, Math.ceil(ms / 1000)) };
}

const KEY = 'console.countdownBeeps';
export const beepsOn = (): boolean => localStorage.getItem(KEY) !== 'off';
export const setBeeps = (on: boolean): void => localStorage.setItem(KEY, on ? 'on' : 'off');

let ctx: AudioContext | null = null;
function audio(): AudioContext | null {
  try { ctx ??= new AudioContext(); } catch { return null; }
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx;
}
// Browsers only start sound after someone clicks or types on the page: be ready from the first.
if (typeof document !== 'undefined') for (const t of ['pointerdown', 'keydown']) document.addEventListener(t, () => { if (beepsOn() && ctx?.state !== 'running') audio(); }, { capture: true });

/** One beep at `at` (the audio clock), with soft edges so it doesn't click. */
function tone(a: AudioContext, at: number, secs: number) {
  const o = a.createOscillator(), g = a.createGain();
  o.frequency.value = 1000;
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(0.2, at + 0.01);
  g.gain.setValueAtTime(0.2, at + secs - 0.02);
  g.gain.linearRampToValueAtTime(0, at + secs);
  o.connect(g).connect(a.destination);
  o.start(at);
  o.stop(at + secs + 0.01);
}

/** A short beep now: so turning beeps on shows they work. */
export function testBeep(): void {
  const a = audio();
  if (a) tone(a, a.currentTime + 0.02, 0.15);
}

const played = new Set<string>();
/**
 * Called a few times a second (and at least once a second in a background tab): queues each beep
 * on the audio clock when it's under 1.1 s away, so it sounds on the second however late the tick.
 */
export function scheduleBeeps(boats: readonly Due[], now: number): void {
  if (!beepsOn() || !boats.length) return;
  for (const b of boats) {
    const at = schedMs(b.sched);
    if (at === null) continue;
    const ms = untilMs(at, now);
    if (ms > BEEPS * 1000 + 1100 || ms < -200) continue;
    for (let k = BEEPS; k >= 0; k--) {
      const wait = ms - k * 1000;
      const key = `${b.rowId}|${b.sched}|${k}`;
      if (wait < -200 || wait >= 1100 || played.has(key)) continue;
      played.add(key);
      const a = audio();
      if (!a || a.state !== 'running') continue;
      tone(a, a.currentTime + Math.max(0, wait) / 1000, k === 0 ? 0.8 : 0.15);
    }
  }
  if (played.size > 2000) played.clear();
}
