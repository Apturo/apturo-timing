import type { Penalty } from '@apturo-timing/slalom-rules';
import type { penaltyMarks } from '../db/schema.js';

export type MarkRow = typeof penaltyMarks.$inferSelect;

/** A mark's cell in the history: `mark:<run>:<gate>:<judge>` (the judge's name encoded). */
export const markCell = (runId: string, gate: number, judge: string) => `mark:${runId}:${gate}:${encodeURIComponent(judge)}`;

/** What a mark was before a change: the history keeps it, and Undo puts it back (`at`: null if it was never made). */
export interface MarkState { value: Penalty | null; cleared: boolean; at: string | null }
export const markState = (m: MarkRow | undefined): MarkState => ({ value: (m?.value ?? null) as Penalty | null, cleared: m?.cleared ?? false, at: m?.at.toISOString() ?? null });

/** From the history. Changes made before the last entry counted kept only the value. */
export function markBefore(old: unknown): MarkState {
  if (old !== null && typeof old === 'object') return old as MarkState;
  return { value: old as Penalty | null, cleared: false, at: null };
}

/** A row as the rules read it. */
export const entryOf = (m: MarkRow) => ({ ...m, value: m.value as Penalty | null });
