import type { Activity, Rules } from '../lambda/sleep-rules.mjs';

type Fetch = typeof fetch;
export function raceOn(activity: Activity | null | undefined, rules?: Rules): string | null;
export function info(base: string, f?: Fetch): Promise<{ release?: string | null; siteName?: string; mode?: string; activity?: Activity } | null>;
export function waitQuiet(base: string, opts?: { f?: Fetch; log?: (s: string) => void; everyMs?: number; maxMs?: number }): Promise<boolean>;
export function smoke(base: string, release: string, opts?: { f?: Fetch; log?: (s: string) => void; pollMs?: number; maxMs?: number }): Promise<boolean>;
