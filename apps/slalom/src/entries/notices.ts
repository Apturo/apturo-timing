import { Inject, Injectable, Logger } from '@nestjs/common';
import { type Mailer, simpleEmail } from '@apturo-timing/mail';
import { eq } from 'drizzle-orm';
import { SLALOM_CONFIG, type SlalomConfig } from '../config.js';
import { DB, type Db } from '../db/db.module.js';
import { events, people } from '../db/schema.js';

export const MAILER = Symbol('MAILER');

/** A class someone was entered in, withdrawn from or moved to, in words: "C2X with Hine Ngata". */
export interface EntryLine { className: string; partner: string | null }

type EventRow = typeof events.$inferSelect;
const line = (x: EntryLine) => (x.partner ? `${x.className} (with ${x.partner})` : x.className);
const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

/** "Sun 14 March 2027", where the event is held. */
function day(d: string | null): string {
  if (!d) return '';
  return new Date(`${d}T12:00:00Z`).toLocaleDateString('en-NZ', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' });
}

function when(at: Date | null, timeZone: string | null): string {
  if (!at) return '';
  const o: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', hour12: true };
  try { return at.toLocaleString('en-NZ', { ...o, timeZone: timeZone ?? 'UTC' }); } catch { return at.toLocaleString('en-NZ', o); }
}

/**
 * Emails to the people who enter: when they're entered, and when the organisers change one of
 * their entries. Sent to the account that entered (the paddler, or their parent), in network
 * mode only. Sending never makes the change it reports fail: a failure is logged.
 */
@Injectable()
export class Notices {
  private readonly log = new Logger('Notices');

  constructor(@Inject(SLALOM_CONFIG) private readonly config: SlalomConfig, @Inject(DB) private readonly db: Db, @Inject(MAILER) private readonly mailer: Mailer) {}

  private pageUrl(e: EventRow): string {
    return `${this.config.SLALOM_PUBLIC_URL}/#/e/${e.slug}`;
  }

  private async send(personId: string | null, e: EventRow, subject: string, heading: string, paragraphs: string[]): Promise<void> {
    if (this.config.SLALOM_MODE !== 'network' || !personId || !e.slug) return;
    try {
      const [p] = await this.db.select({ email: people.email }).from(people).where(eq(people.id, personId));
      if (!p?.email) return;
      await this.mailer.send(simpleEmail({
        to: p.email, subject, heading, paragraphs,
        button: { label: 'Open the event page', url: this.pageUrl(e) },
        footer: 'You\'re getting this because you entered with your Apturo account. For anything about the race itself, contact its organisers (see the event page).',
      }));
    } catch (err) {
      this.log.warn(`Couldn't email about ${e.name}: ${(err as Error).message}`);
    }
  }

  private where(e: EventRow): string {
    return `${e.name}${e.date ? `, ${day(e.date)}` : ''}${e.venue ? ` at ${e.venue}` : ''}`;
  }

  /** You entered someone (one email for the classes entered together). */
  async entered(personId: string, e: EventRow, paddler: string, lines: EntryLine[]): Promise<void> {
    if (!lines.length) return;
    await this.send(personId, e, `${paddler} is entered: ${e.name}`, `${paddler} is entered`, [
      `${paddler} is entered in ${list(lines.map(line))} at ${this.where(e)}.`,
      ...(e.entriesCloseAt ? [`You can enter other classes or withdraw on the event page until entries close, ${when(e.entriesCloseAt, e.timeZone)}. After that, ask the organisers.`] : []),
      ...(e.hideNames ? [] : ['The entered list on the event page shows their name, club and class.']),
    ]);
  }

  /** The start list is on the event page: each of your paddlers' bibs, classes and start times. */
  async startList(personId: string, e: EventRow, starts: { name: string; bib: string; className: string; sched: string }[]): Promise<void> {
    if (!starts.length) return;
    await this.send(personId, e, `Start list: ${e.name}`, 'The start list is out', [
      `The start list for ${this.where(e)} is on the event page.`,
      ...starts.map((x) => `${x.name}: bib ${x.bib}, ${x.className}${x.sched ? `, starts ${x.sched.slice(0, 5)}` : ''}`),
      'Start times can still change: check the event page on the day.',
    ]);
  }

  /** The organisers withdrew, moved or brought back an entry someone made with their account. */
  async changedByOrganisers(personId: string | null, e: EventRow, paddler: string, what: 'withdrawn' | 'back' | 'moved', x: EntryLine, from?: string): Promise<void> {
    const text = what === 'withdrawn' ? `The organisers have withdrawn ${paddler} from ${line(x)} at ${this.where(e)}.`
      : what === 'back' ? `The organisers have put ${paddler} back in ${line(x)} at ${this.where(e)}.`
        : `The organisers have moved ${paddler} from ${from} to ${line(x)} at ${this.where(e)}.`;
    const subject = what === 'withdrawn' ? `${paddler} withdrawn: ${e.name}` : what === 'back' ? `${paddler} is entered again: ${e.name}` : `${paddler} moved to ${x.className}: ${e.name}`;
    await this.send(personId, e, subject, subject.split(':')[0]!, [text, 'If that\'s not right, contact the organisers.']);
  }
}
