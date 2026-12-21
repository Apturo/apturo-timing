import { EventEmitter } from 'node:events';
import { channelName } from '@apturo-timing/timy';
import { DiskQueue, NumberWatch, parseTimyAddress, TimyLink, toImpulseInput } from '@apturo-timing/uploader';
import type { ProbeEvent } from '../shared/types.js';

/**
 * Listens to a Timy while someone sets it up, to show it's there. Impulses
 * heard are kept: they go into the uploader's own queue on disk and are
 * uploaded with everything else once it's running.
 */
export class TimyProbe extends EventEmitter<{ event: [ProbeEvent] }> {
  private link: TimyLink | null = null;
  private queue: DiskQueue<ReturnType<typeof toImpulseInput>> | null = null;
  private numbers: NumberWatch | null = null;
  private lastFailure = '';

  async start(timy: string, queueDir: string): Promise<void> {
    await this.stop();
    const address = parseTimyAddress(timy);
    this.queue = await DiskQueue.open(queueDir);
    this.numbers = await NumberWatch.open(queueDir);
    const link = new TimyLink({ address });
    this.link = link;
    const emit = (e: ProbeEvent) => this.emit('event', e);
    link.on('connected', () => { this.lastFailure = ''; emit({ type: 'connected' }); });
    link.on('disconnected', () => emit({ type: 'disconnected' }));
    link.on('failed', (message) => {
      if (message === this.lastFailure) return;
      this.lastFailure = message;
      emit({ type: 'failed', message });
    });
    link.on('line', (l) => {
      const now = new Date();
      if (l.kind === 'tick') {
        let offsetMs: number | null = null;
        if (l.official) {
          const [h, m, s] = l.time.split(/[:.]/).map(Number);
          const t = new Date(now);
          t.setHours(h!, m!, s!, 0);
          offsetMs = t.getTime() - now.getTime();
          if (offsetMs > 43_200_000) offsetMs -= 86_400_000;
          if (offsetMs < -43_200_000) offsetMs += 86_400_000;
        }
        emit({ type: 'tick', timy: l.time, offsetMs });
      } else if (l.kind === 'impulse') {
        void this.queue?.append(toImpulseInput(l, now));
        this.numbers?.see(l.number, now);
        emit({ type: 'impulse', channel: channelName(l.channel), time: l.time, number: l.number });
      } else if (l.kind === 'unknown' && l.raw.trim()) {
        emit({ type: 'unknown', raw: l.raw });
      }
    });
    link.start();
  }

  async stop(): Promise<void> {
    const link = this.link;
    this.link = null;
    this.lastFailure = '';
    await link?.stop();
    await this.queue?.close();
    await this.numbers?.saved();
    this.queue = null;
    this.numbers = null;
  }

  get running(): boolean {
    return this.link !== null;
  }
}
