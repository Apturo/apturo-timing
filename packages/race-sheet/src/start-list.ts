import { tryParseTimeOfDay } from '@apturo-timing/exact-time';
import type { Row } from './state.js';

export interface PastedRow { bib: string; name: string; sched: string; label: string }

/** A pasted line for the slalom app: the race sheet's fields, plus class and club (from a header row). */
export interface PastedEntry extends PastedRow { cls: string; club: string }

const isSched = (t: string) => /^\d{1,2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(t);
const sched = (t: string) => (t.length <= 5 ? t + ':00' : t);
const isBib = (t: string) => /^[A-Za-z0-9-]{1,12}$/.test(t) && /\d/.test(t);
/** Run labels people use, so a label column isn't mistaken for names. */
const isRunLabel = (t: string) => /^(re-?run|run\s*\d+|r\d+|\d+(st|nd|rd|th)?\s*run|first|second|third)$/i.test(t);

/** 'auto' (a blank header cell) is read like a line with no header; null is ignored. */
type Field = 'bib' | 'name' | 'sched' | 'label' | 'cls' | 'club' | 'auto' | null;
/** What a header cell names. Anything else (country...) is ignored; the race sheet ignores class and club too. */
function headerField(h: string): Field {
  const t = h.toLowerCase().replace(/[^a-z#]/g, '');
  if (!t) return 'auto';
  if (/^(class|category|cat|division|event|boatclass)$/.test(t)) return 'cls';
  if (/^(club|team)$/.test(t)) return 'club';
  if (/^(bib|bibno|bibnumber|no|number|num|#|startno|startnumber)$/.test(t)) return 'bib';
  if (/^(start|starttime|time|sched|scheduled|scheduledstart)$/.test(t)) return 'sched';
  if (/^(run|label|runlabel)$/.test(t)) return 'label';
  if (/name|competitor|athlete|paddler|crew|surname|given|family/.test(t)) return 'name';
  return null;
}

/** Excel pastes are tab-separated (and names may hold commas); otherwise commas or semicolons. */
function cellsOf(line: string): string[] {
  const sep = line.includes('\t') ? '\t' : /[,;]/.test(line) ? /[,;]/ : null;
  return sep ? line.split(sep).map((c) => c.trim()) : [];
}

/**
 * Read a start list pasted from Excel, one competitor per line in start
 * order. With a header row (Bib, Name, Start, Run; first and last names
 * may be separate columns, and other columns such as Club are ignored) the
 * columns are taken from it. Without one: the bib first, then a time of
 * day is the start time, a run label such as Rerun or R2 is the run label,
 * and other text is the name. The bib may be left out (a list of names):
 * those rows come back with bib '' for the console to number (see bibs.ts).
 * Blank lines and unreadable lines are skipped.
 */
export function parseStartList(text: string): PastedRow[] {
  return parseEntryList(text).map(({ bib, name, sched, label }) => ({ bib, name, sched, label }));
}

/**
 * The same as parseStartList, for the slalom app: also the class and club, when a header row
 * names them (Class, Category; Club). Without a header they're '' (a class such as K1M can't be
 * told from a bib).
 */
export function parseEntryList(text: string): PastedEntry[] {
  const out: PastedEntry[] = [];
  let header: Field[] | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cells = cellsOf(line);
    if (!out.length && !header && cells.length > 1 && !isBib(cells[0]!)) {
      const fields = cells.map(headerField);
      if (fields.includes('bib') || fields.includes('name')) { header = fields; continue; }
    }
    // A header typed with spaces, or a one-column header such as "Name": skip it.
    if (!out.length && !header && !cells.length && line.trim().split(/\s+/).every((w) => { const f = headerField(w); return f !== null && f !== 'auto'; })) continue;
    const row = header && cells.length > 1 ? byHeader(cells, header) : cells.length > 1 ? byCells(cells) : byWords(line.trim().split(/\s+/));
    if (row) out.push({ ...row, name: row.name.slice(0, 60), label: row.label.slice(0, 24), cls: row.cls.slice(0, 24), club: row.club.slice(0, 60) });
  }
  return out;
}

function byHeader(cells: string[], fields: Field[]): PastedEntry | null {
  const r: PastedEntry = { bib: '', name: '', sched: '', label: '', cls: '', club: '' };
  const names: string[] = [];
  cells.forEach((c, i) => {
    const f = fields[i] ?? 'auto';
    if (!c || !f) return;
    if (f === 'auto') {
      if (!r.sched && isSched(c)) r.sched = sched(c);
      else if (!r.label && isRunLabel(c)) r.label = c;
      return;
    }
    if (f === 'bib' && !r.bib) r.bib = c;
    else if (f === 'sched' && !r.sched && isSched(c)) r.sched = sched(c);
    else if (f === 'label' && !r.label) r.label = c;
    else if (f === 'name') names.push(c);
    else if (f === 'cls' && !r.cls) r.cls = c;
    else if (f === 'club' && !r.club) r.club = c;
  });
  r.name = names.join(' ');
  // A bib that isn't one (a note, "bad") skips the line; no bib at all needs a name.
  return r.bib ? (isBib(r.bib) ? r : null) : r.name ? r : null;
}

function byCells(cells: string[]): PastedEntry | null {
  const [bib = '', ...rest] = isBib(cells[0] ?? '') ? cells : ['', ...cells];
  const r: PastedEntry = { bib, name: '', sched: '', label: '', cls: '', club: '' };
  for (const c of rest) {
    if (!c) continue;
    if (!r.sched && isSched(c)) r.sched = sched(c);
    else if (!r.label && isRunLabel(c)) r.label = c;
    else if (!r.name) r.name = c;
    // further columns (club, class...) are ignored
  }
  return bib || r.name ? r : null;
}

function byWords(words: string[]): PastedEntry | null {
  const [bib = '', ...rest] = isBib(words[0] ?? '') ? words : ['', ...words];
  const r: PastedEntry = { bib, name: '', sched: '', label: '', cls: '', club: '' };
  const before: string[] = [], after: string[] = [];
  for (const w of rest) {
    if (!r.sched && isSched(w)) r.sched = sched(w);
    else (r.sched ? after : before).push(w);
  }
  const tail = after.join(' ');
  if (tail && isRunLabel(tail)) r.label = tail;
  else if (tail && !before.length) r.name = tail;
  if (!r.name) {
    const words = before.join(' ');
    if (isRunLabel(words)) r.label ||= words; else r.name = words;
  }
  return bib || r.name ? r : null;
}

/** Drop pasted rows whose bib and scheduled start are already in the set. */
export function newRowsOnly(existing: readonly Row[], pasted: readonly PastedRow[]): PastedRow[] {
  const have = new Set(existing.map((r) => `${r.bib}|${r.sched}`));
  return pasted.filter((p) => !have.has(`${p.bib}|${p.sched}`));
}

/**
 * Run numbers for repeated bibs: blank labels count 1, 2, ... in start order;
 * labelled rows show their label and don't take a number. A bib listed once
 * with no label gets ''.
 */
export function runLabels(rows: readonly Row[]): Map<string, string> {
  const count = new Map<string, number>();
  for (const r of rows) if (r.bib) count.set(r.bib, (count.get(r.bib) ?? 0) + 1);
  const n = new Map<string, number>();
  const out = new Map<string, string>();
  for (const r of rows) {
    if (r.label) { out.set(r.id, r.label); continue; }
    if ((count.get(r.bib) ?? 0) < 2) { out.set(r.id, ''); continue; }
    const k = (n.get(r.bib) ?? 0) + 1;
    n.set(r.bib, k);
    out.set(r.id, `run ${k}`);
  }
  return out;
}

/** Sort key for a scheduled start, or null if blank or unreadable. */
export const schedMicros = (s: string): bigint | null => tryParseTimeOfDay(s)?.micros ?? null;
