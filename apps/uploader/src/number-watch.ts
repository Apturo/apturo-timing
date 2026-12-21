import { promises as fs } from 'node:fs';
import path from 'node:path';

/** Device impulses that never reached this uploader: numbers `from` to `to`, noticed at `noticedAt`. */
export interface NumberGap {
  from: number;
  to: number;
  noticedAt: string;
}

/** How long a gap is reported for. */
export const GAP_KEEP_MS = 12 * 3600_000;

/** At most this many gaps are kept, newest last. */
const MAX_GAPS = 20;

/**
 * Notices impulses the device fired while this uploader wasn't listening.
 *
 * The Timy numbers its impulses 1, 2, 3... and starts again from 1 when its
 * memory is cleared. If the next number this uploader sees is more than one
 * past the last, the ones between fired while it wasn't running or connected;
 * if numbering starts again above 1, the ones before it did. The last number
 * is kept on disk, so a gap across a restart is caught too. The very first
 * impulse an uploader ever sees has nothing to compare with, so it isn't
 * checked: the device may hold numbers from an earlier day.
 */
export class NumberWatch {
  private last: number | null = null;
  private gaps: NumberGap[] = [];

  private constructor(private readonly file: string) {}

  static async open(dir: string): Promise<NumberWatch> {
    const w = new NumberWatch(path.join(dir, 'device-numbers.json'));
    try {
      const saved = JSON.parse(await fs.readFile(w.file, 'utf8')) as { last?: unknown; gaps?: unknown };
      if (typeof saved.last === 'number') w.last = saved.last;
      if (Array.isArray(saved.gaps)) w.gaps = saved.gaps.filter(isGap);
    } catch { /* none yet */ }
    return w;
  }

  /**
   * Record the next impulse number; returns the gap it shows, if any. The
   * change is made at once and saved in the background, one save at a time
   * (see `saved`).
   */
  see(n: number, now = new Date()): NumberGap | null {
    if (n === this.last) return null;
    let gap: NumberGap | null = null;
    if (this.last !== null) {
      const noticedAt = now.toISOString();
      if (n > this.last + 1) gap = { from: this.last + 1, to: n - 1, noticedAt };
      else if (n < this.last && n > 1) gap = { from: 1, to: n - 1, noticedAt };
    }
    if (gap) this.gaps = [...this.recent(now.getTime()), gap].slice(-MAX_GAPS);
    this.last = n;
    const state = JSON.stringify({ last: this.last, gaps: this.gaps });
    this.saving = this.saving.then(() => this.write(state)).catch(() => { /* kept in memory; the next save tries again */ });
    return gap;
  }

  /** Resolves once everything seen so far is on disk. */
  saved(): Promise<void> {
    return this.saving;
  }

  /** Gaps noticed in the last 12 hours, oldest first. */
  recent(now = Date.now()): NumberGap[] {
    return this.gaps.filter((g) => now - Date.parse(g.noticedAt) < GAP_KEEP_MS);
  }

  private saving: Promise<void> = Promise.resolve();

  private async write(state: string): Promise<void> {
    const tmp = this.file + '.tmp';
    await fs.writeFile(tmp, state);
    await fs.rename(tmp, this.file);
  }
}

const isGap = (g: unknown): g is NumberGap => {
  const x = g as Partial<NumberGap> | null;
  return !!x && typeof x.from === 'number' && typeof x.to === 'number' && typeof x.noticedAt === 'string';
};

/** "#5" or "#1–#12". */
export const gapText = (g: { from: number; to: number }): string => (g.from === g.to ? `#${g.from}` : `#${g.from}–#${g.to}`);
