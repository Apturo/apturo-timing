import type { EngineStats } from './types.js';

/** Main process → background uploader. */
export type ToEngine =
  | { type: 'start'; env: Record<string, string>; software: string }
  | { type: 'stop' }
  | { type: 'checkin' };

/** Background uploader → main process. */
export type FromEngine =
  | { type: 'log'; line: string }
  | { type: 'stats'; stats: EngineStats }
  | { type: 'failed'; message: string }
  | { type: 'stopped' };
