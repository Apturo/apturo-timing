import { Injectable } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
export type Labels = Record<string, string>;
export const key = (name: string, labels: Labels = {}) => {
  const l = Object.entries(labels).map(([k, v]) => `${k}="${v.replace(/["\\\n]/g, '_')}"`).join(',');
  return l ? `${name}{${l}}` : name;
};

/** Counters for this process, shown at GET /metrics. Each ledger process keeps its own; scrape them all. */
@Injectable()
export class Metrics {
  private readonly counters = new Map<string, number>();
  streamsOpen = 0;
  readonly startedAt = Date.now();

  inc(name: string, labels?: Labels, by = 1): void {
    const k = key(name, labels);
    this.counters.set(k, (this.counters.get(k) ?? 0) + by);
  }

  counterLines(): string[] {
    return [...this.counters].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k} ${v}`);
  }

  /** Express middleware: counts responses by status class, and open event streams. */
  middleware() {
    return (req: Request, res: Response, next: NextFunction) => {
      const stream = req.path.endsWith('/stream');
      if (stream) this.streamsOpen++;
      let done = false;
      const end = () => {
        if (done) return;
        done = true;
        if (stream) this.streamsOpen--;
        this.inc('ledger_http_responses_total', { status: `${Math.floor(res.statusCode / 100)}xx` });
      };
      res.on('finish', end);
      res.on('close', end);
      next();
    };
  }
}

