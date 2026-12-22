/**
 * Operator actions on an event's race sheet. Every change an official makes
 * is one action, appended to the event's log and never edited. The sheet's
 * current state is the log folded in order (see state.ts), so the log is also
 * the change history, and undo is just another action.
 *
 * Ids for sets and rows are chosen by the client (UUIDs), so every screen
 * folds the same log to the same state.
 */
import { z } from 'zod';

/**
 * Ids chosen by the client (sets, rows, columns, channels): letters, digits,
 * - and _ only. They end up in the page's HTML, so nothing else is allowed.
 */
export const Id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'ids are 1 to 64 letters, digits, - or _');

export const Role = z.enum(['start', 'split', 'finish', 'ignored']);
export type Role = z.infer<typeof Role>;

const ChannelRefShape = z.object({ uploaderId: Id, channel: Id });
/** Older logs (before uploaders were called that) say sourceId. */
const legacyChannel = (v: unknown) => {
  if (v && typeof v === 'object' && 'sourceId' in v && !('uploaderId' in v)) {
    const { sourceId, ...rest } = v as { sourceId: unknown };
    return { ...rest, uploaderId: sourceId };
  }
  return v;
};
export const ChannelRef = z.preprocess(legacyChannel, ChannelRefShape) as unknown as typeof ChannelRefShape;
export type ChannelRef = z.infer<typeof ChannelRefShape>;

/** A time column: a name, a role, and its channels in priority order (primary, backup, button). */
export const Column = z.object({
  id: Id,
  name: z.string().max(40),
  role: Role,
  channels: z.array(ChannelRef).max(8),
  hidden: z.boolean().default(false),
});
export type Column = z.infer<typeof Column>;

export const RowStatus = z.enum(['', 'DNS', 'DNF']);
export type RowStatus = z.infer<typeof RowStatus>;

export const NewRow = z.object({
  id: Id,
  bib: z.string().max(12),
  /** Competitor's name, from the start list. Optional. */
  name: z.string().max(60).default(''),
  /** Scheduled start, e.g. "10:02:00". Optional. */
  sched: z.string().max(16).default(''),
  /** Free-text run label, e.g. "Rerun". Blank means automatic numbering. */
  label: z.string().max(24).default(''),
});
export type NewRow = z.input<typeof NewRow>;

const Seqs = z.array(z.string().regex(/^\d+$/)).min(1).max(16);
const SetId = Id;
const Pins = z.array(z.object({ seqs: Seqs, row: Id })).max(20000);

const BaseActionShape = z.discriminatedUnion('type', [
  z.object({ type: z.literal('set.add'), setId: SetId, name: z.string().min(1).max(60), rows: z.array(NewRow).max(2000) }),
  z.object({ type: z.literal('set.rename'), setId: SetId, name: z.string().min(1).max(60) }),
  z.object({ type: z.literal('set.delete'), setId: SetId }),
  /** Insert rows at an index, or at the end when `at` is null. */
  z.object({ type: z.literal('rows.add'), setId: SetId, rows: z.array(NewRow).min(1).max(2000), at: z.int().min(0).nullable().default(null) }),
  z.object({ type: z.literal('rows.remove'), setId: SetId, rowIds: z.array(Id).min(1).max(2000) }),
  z.object({
    type: z.literal('row.update'),
    setId: SetId,
    rowId: Id,
    patch: z.object({ bib: z.string().max(12), name: z.string().max(60), sched: z.string().max(16), label: z.string().max(24), status: RowStatus }).partial(),
  }),
  z.object({ type: z.literal('row.move'), setId: SetId, rowId: Id, delta: z.int().min(-1000).max(1000) }),
  /** Lock rows (after their times are copied). Carries the pins that hold their times in place. */
  z.object({
    type: z.literal('rows.lock'),
    setId: SetId,
    rowIds: z.array(Id).min(1).max(2000),
    copied: z.boolean(),
    pins: Pins,
  }),
  z.object({ type: z.literal('row.unlock'), setId: SetId, rowId: Id }),
  /** Make a set live (or stop, with null). afterSeq is stamped by the server: impulses after it go to this set. */
  z.object({ type: z.literal('live'), setId: SetId.nullable(), afterSeq: z.string().regex(/^\d+$/).default('0') }),
  /** "The next impulse on this column goes on this row." afterSeq is stamped by the server. */
  z.object({ type: z.literal('pointer'), setId: SetId, pt: Id, row: Id, afterSeq: z.string().regex(/^\d+$/).default('0') }),
  /** Clear a cell (on) so no automatic time lands in it, for a time to be keyed in or recovered; off lets them land again. */
  z.object({ type: z.literal('cell.clear'), setId: SetId, row: Id, pt: Id, on: z.boolean().default(true) }),
  /** Pause a column (on) or resume it: while paused, its new times land on no boat (Recover time finds them). Stamped like a pointer. */
  z.object({ type: z.literal('hold'), setId: SetId, pt: Id, on: z.boolean(), afterSeq: z.string().regex(/^\d+$/).default('0') }),
  /** Put a crossing (all its impulses) on a row and keep it there. Also un-voids it. */
  z.object({ type: z.literal('pin'), seqs: Seqs, row: Id }),
  z.object({ type: z.literal('unpin'), seqs: Seqs }),
  /**
   * Hold times where they are, added by the ledger to any change that would otherwise move a time
   * already on the sheet to another boat (see keep-times.ts). Folded like pins, but they aren't
   * shown as pinned: nobody placed these times by hand.
   */
  z.object({ type: z.literal('keep'), pins: Pins.min(1) }),
  z.object({ type: z.literal('void'), seqs: Seqs }),
  /** Use a particular channel's time for a crossing (key = the crossing's lowest seq). */
  /** channel is a channel key, "<uploaderId>/<channel>" (see chanKey). */
  z.object({ type: z.literal('choose'), key: z.string().regex(/^\d+$/), channel: z.string().regex(/^[A-Za-z0-9_-]{1,64}\/[A-Za-z0-9_-]{1,64}$/, 'a channel key: <uploader>/<channel>') }),
  z.object({ type: z.literal('columns'), columns: z.array(Column).max(64) }),
  /** Which ledger uploaders (Timys) feed this event. Empty means every uploader. */
  z.object({ type: z.literal('uploaders'), uploaderIds: z.array(Id).max(16) }),
  /**
   * Swap a failed uploader for a spare: the spare takes its place in the
   * uploader list and every column. Its earlier times (up to afterSeq, stamped
   * by the server) count as the spare's, so they stay where they are.
   */
  z.object({ type: z.literal('swap'), from: Id, to: Id, afterSeq: z.string().regex(/^\d+$/).default('0') }),
  /** Finish the event (read-only) or reopen it for corrections. Can't be undone; reopen instead. */
  z.object({ type: z.literal('status'), finished: z.boolean() }),
  z.object({ type: z.literal('settings'), autoHide: z.boolean().optional(), keep: z.int().min(0).max(20).optional() }),
  /**
   * Reverse an earlier action. Undoing an undo redoes it. `keep` holds times that reversing it
   * would otherwise move to another boat (added by the ledger, like the keep action).
   */
  z.object({ type: z.literal('undo'), target: z.string().regex(/^\d+$/), keep: Pins.optional() }),
]);
/** Older logs have a "sources" action with sourceIds; read it as "uploaders". */
const legacyAction = (v: unknown) => {
  if (v && typeof v === 'object' && (v as { type?: unknown }).type === 'sources') {
    const { sourceIds, ...rest } = v as { sourceIds: unknown };
    return { ...rest, type: 'uploaders', uploaderIds: sourceIds };
  }
  return v;
};
const BaseAction = z.preprocess(legacyAction, BaseActionShape) as unknown as typeof BaseActionShape;
type BaseAction = z.output<typeof BaseAction>;

/** Not allowed inside `many`: they are stamped or checked by the server one at a time. */
const SOLO = new Set(['live', 'pointer', 'hold', 'status', 'undo', 'swap']);

/** Several changes made as one step, so one undo reverses them all (e.g. a move that swaps two times). */
const Many = z.object({
  type: z.literal('many'),
  actions: z.array(BaseAction).min(1).max(5000)
    .refine((list) => list.every((a) => !SOLO.has(a.type)), 'live, pointer, hold, status, swap and undo must be sent on their own'),
});

export const Action = z.union([BaseAction, Many]);
export type Action = BaseAction | z.output<typeof Many>;
export type ActionInput = z.input<typeof Action>;

/** One stored action. seq orders the log. */
export interface LogEntry {
  seq: string;
  actor: string;
  /** The signed-in person behind it (network mode), including through their AI-assistant keys. */
  actorId?: string | null;
  at: string;
  action: Action;
}
