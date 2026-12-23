import type { Delivery, EngineStats, FeedImpulse } from './types.js';

/** Main process → background uploader. */
export type ToEngine =
  | { type: 'start'; env: Record<string, string>; software: string }
  | { type: 'stop' }
  | { type: 'checkin' }
  /** Queue a test impulse with this id. */
  | { type: 'test'; id: string }
  /** The simulator: queue a real impulse on this channel, with this id. */
  | { type: 'simulate'; id: string; channel: string };

/** Background uploader → main process. */
export type FromEngine =
  | { type: 'log'; line: string }
  | { type: 'stats'; stats: EngineStats }
  | { type: 'queued'; impulse: FeedImpulse }
  | { type: 'delivered'; results: Delivery[]; at: string }
  | { type: 'failed'; message: string }
  | { type: 'stopped' };
