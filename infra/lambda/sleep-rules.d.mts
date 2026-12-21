export interface Rules { idleMinutes: number; liveSetIdleMinutes: number; minUpMinutes: number }
export interface Activity { upSeconds: number; sinceImpulseSeconds: number | null; sincePersonSeconds: number | null; liveSets: number }
export const RULES: Rules;
export function shouldSleep(activity: Partial<Activity> | null | undefined, rules?: Rules): { sleep: boolean; why: string };
export function rulesFrom(env: Record<string, string | undefined>): Rules;
