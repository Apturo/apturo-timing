import { promises as fs } from 'node:fs';
import path from 'node:path';

/**
 * A crash-safe FIFO on disk. Every entry is appended to journal.jsonl and
 * flushed before append() returns, so an impulse the Timy sent is never lost
 * once queued. cursor.json records how many entries have been delivered.
 *
 * If the process dies between delivering a batch and saving the cursor, that
 * batch is delivered again on restart. That is safe because each impulse
 * carries its own id and the ledger stores an id only once.
 */
export class DiskQueue<T> {
  private pending: T[] = [];
  private total = 0;
  private acked = 0;
  private chain: Promise<unknown> = Promise.resolve();
  private readonly waiters = new Set<() => void>();

  private constructor(private readonly dir: string, private journal: fs.FileHandle) {}

  static async open<T>(dir: string, opts: { compactAfter?: number } = {}): Promise<DiskQueue<T>> {
    await fs.mkdir(dir, { recursive: true });
    const jp = path.join(dir, 'journal.jsonl');
    const text = await fs.readFile(jp, 'utf8').catch(() => '');
    const entries: T[] = [];
    let complete = text;
    if (text && !text.endsWith('\n')) {
      // A half-written last line from a crash: drop it (it was never acknowledged as queued).
      complete = text.slice(0, text.lastIndexOf('\n') + 1);
      await fs.writeFile(jp, complete);
    }
    for (const line of complete.split('\n')) if (line) entries.push(JSON.parse(line) as T);
    let acked = 0;
    try {
      acked = (JSON.parse(await fs.readFile(path.join(dir, 'cursor.json'), 'utf8')) as { acked: number }).acked;
    } catch { /* no cursor yet */ }
    acked = Math.min(Math.max(0, acked), entries.length);
    const q = new DiskQueue<T>(dir, await fs.open(jp, 'a'));
    q.total = entries.length;
    q.acked = acked;
    q.pending = entries.slice(acked);
    q.compactAfter = opts.compactAfter ?? 5000;
    return q;
  }

  /** How many entries in `dir` are waiting to be delivered, without opening the queue. */
  static async waiting(dir: string): Promise<number> {
    const text = await fs.readFile(path.join(dir, 'journal.jsonl'), 'utf8').catch(() => '');
    const lines = text.split('\n').length - 1;
    let acked = 0;
    try {
      acked = (JSON.parse(await fs.readFile(path.join(dir, 'cursor.json'), 'utf8')) as { acked: number }).acked;
    } catch { /* no cursor yet */ }
    return Math.max(0, lines - Math.max(0, acked));
  }

  private compactAfter = 5000;

  get size(): number { return this.pending.length; }
  get delivered(): number { return this.acked; }

  /** Add an entry; resolves once it is safely on disk. */
  append(entry: T): Promise<void> {
    return this.serial(async () => {
      await this.journal.appendFile(JSON.stringify(entry) + '\n');
      await this.journal.datasync();
      this.pending.push(entry);
      this.total++;
      for (const w of this.waiters) w();
      this.waiters.clear();
    });
  }

  /** The oldest entries not yet delivered. */
  peek(max: number): T[] {
    return this.pending.slice(0, max);
  }

  /** Mark the oldest `n` entries delivered. */
  ack(n: number): Promise<void> {
    return this.serial(async () => {
      n = Math.min(n, this.pending.length);
      if (!n) return;
      this.pending.splice(0, n);
      this.acked += n;
      if (!this.pending.length && this.total >= this.compactAfter) {
        // Everything delivered: start a fresh journal. Truncate first, then reset the
        // cursor; a crash in between leaves a cursor past the end, which open() clamps.
        await this.journal.truncate(0);
        await this.journal.datasync();
        this.total = 0;
        this.acked = 0;
      }
      await this.writeCursor();
    });
  }

  /** Resolves when there is something to deliver (or after `ms`). */
  waitForEntries(ms: number): Promise<void> {
    if (this.pending.length) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => { clearTimeout(t); this.waiters.delete(done); resolve(); };
      const t = setTimeout(done, ms);
      this.waiters.add(done);
    });
  }

  async close(): Promise<void> {
    await this.chain.catch(() => {});
    await this.journal.close();
    for (const w of this.waiters) w();
  }

  private async writeCursor(): Promise<void> {
    const tmp = path.join(this.dir, 'cursor.json.tmp');
    await fs.writeFile(tmp, JSON.stringify({ acked: this.acked }));
    await fs.rename(tmp, path.join(this.dir, 'cursor.json'));
  }

  private serial<R>(fn: () => Promise<R>): Promise<R> {
    const next = this.chain.then(fn, fn);
    this.chain = next.catch(() => {});
    return next;
  }
}
