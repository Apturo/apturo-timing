/**
 * What the page's parts share: main.ts fills in `shell` when it starts (the client, the page
 * frame, notes, dialogs, who is signed in), and the other parts (the public pages, the event
 * page editor, paddlers and entries) use it, so they don't depend on main.ts itself.
 */
import type { ReadableSite } from '@apturo-timing/ledger-client';
import type { EventDetail, Me, SlalomClient } from '@apturo-timing/slalom-client';

/** A race's tabs, in the order the race bar shows them. */
export type RaceTab = 'run' | 'judging' | 'results' | 'entries' | 'setup' | 'page';

export interface Shell {
  api(): SlalomClient;
  /** For refreshes nobody asked for: they don't wake a sleeping app or keep it awake. */
  bgApi(): SlalomClient;
  /** A page in the app's frame (the bar on top). */
  page(body: string, wide?: boolean): string;
  /** A page on the public side: a simple bar on top, and nothing of the organisers'. */
  publicPage(body: string): string;
  /** One of a race's pages: the app's bar, then the race's own (its name, tabs and timing status). */
  racePage(d: EventDetail, tab: RaceTab, body: string): string;
  note(text: string, bad?: boolean): void;
  errText(e: unknown): string;
  /** The session ended: back to signing in (true), or not that (false). */
  signedOut(e: unknown): boolean;
  /** A dialog with Cancel and okLabel; with okLabel '' it only shows something, with one Close button. */
  dialog(title: string, body: string, okLabel: string, ok: (f: HTMLFormElement) => Promise<boolean | void>): void;
  /** A small menu at a point on the screen (the first item focused; Escape closes it). */
  menu(x: number, y: number, items: ([string, () => void] | '-')[]): void;
  mode(): 'local' | 'network';
  person(): Me['person'];
  /** Local mode: the name typed, or ''. */
  me(): string;
  route(): void;
  /** The ledger's sites with their saved setups (none if it can't say). */
  sites(): Promise<ReadableSite[]>;
}
export const shell = {} as Shell;

export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
export const app = () => $('app');
/** Someone who runs or helps with a race (a laptop: whoever has typed their name). Only they see links to the organisers' pages on the public side. */
export const isOrganiser = (): boolean => (shell.mode() === 'local' ? !!shell.me() : !!shell.person()?.organiser);

/**
 * A dialog for deleting something for good: its red button only works once "delete" is typed.
 * `ok` returns false to keep the dialog open.
 */
const DELETE_WORD = 'delete';
export function askDelete(what: string, body: string, ok: () => Promise<boolean>): void {
  const typed = (f: HTMLFormElement) => (f.elements.namedItem('word') as HTMLInputElement).value.trim().toLowerCase() === DELETE_WORD;
  shell.dialog(`Delete ${what}?`, `${body}
    <label class="f">Type ${DELETE_WORD} to confirm<input name="word" autocomplete="off" autocapitalize="off" spellcheck="false"></label>`,
  `Delete ${what}`, async (f) => (typed(f) ? ok() : false));
  const f = $<HTMLFormElement>('dlgF');
  const b = f.querySelector<HTMLButtonElement>('button[value=ok]')!;
  b.className = 'danger';
  b.disabled = true;
  f.querySelector<HTMLInputElement>('input[name=word]')!.oninput = () => { b.disabled = !typed(f); };
}

/** "Sun, 7 March 2027" for a date (YYYY-MM-DD). */
export function day(d: string | null, withYear = true): string {
  if (!d) return '';
  return new Date(`${d}T12:00:00Z`).toLocaleDateString('en-NZ', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'long', ...(withYear ? { year: 'numeric' } : {}) });
}

/** "Sun 7 – Mon 8 March 2027", or one day. */
export function days(from: string | null, to: string | null): string {
  if (!from) return '';
  if (!to || to === from) return day(from);
  return `${day(from, from.slice(0, 4) !== to.slice(0, 4))} – ${day(to)}`;
}

/** An instant as a day and time where the event is held: "Sun 21 February, 11:59 pm". */
export function when(iso: string | null, timeZone: string | null): string {
  if (!iso) return '';
  const opts: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', hour12: true };
  try { return new Date(iso).toLocaleString('en-NZ', { ...opts, ...(timeZone ? { timeZone } : {}) }); } catch { return new Date(iso).toLocaleString('en-NZ', opts); }
}

/** The date (YYYY-MM-DD) an instant falls on where the event is held. */
export function dateIn(iso: string, timeZone: string | null): string {
  try { return new Date(iso).toLocaleDateString('en-CA', { timeZone: timeZone ?? 'UTC' }); } catch { return iso.slice(0, 10); }
}

function offsetMs(at: Date, timeZone: string): number {
  const f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second)) - Math.floor(at.getTime() / 1000) * 1000;
}

/** 23:59:59 on a day where the event is held, as an ISO instant (the app does the same). */
export function endOfDayIn(date: string, timeZone: string | null): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const wall = Date.UTC(y, m - 1, d, 23, 59, 59);
  if (!timeZone) return new Date(wall).toISOString();
  try {
    const first = wall - offsetMs(new Date(wall), timeZone);
    return new Date(wall - offsetMs(new Date(first), timeZone)).toISOString();
  } catch { return new Date(wall).toISOString(); }
}

/** Plain text as paragraphs, with web addresses as links (opening elsewhere). */
export function prose(text: string): string {
  return text.trim().split(/\n\s*\n/).map((para) => `<p>${esc(para).replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)'"]/g, (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer nofollow">${u}</a>`).replace(/\n/g, '<br>')}</p>`).join('');
}

/** The address of an event's public page. */
export const pageUrl = (slug: string) => `${location.origin}/#/e/${slug}`;
