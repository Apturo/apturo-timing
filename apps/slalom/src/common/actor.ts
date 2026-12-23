import { AsyncLocalStorage } from 'node:async_hooks';
import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import type { SlalomConfig } from '../config.js';

/**
 * Who is making a change. `name` goes on the change for everyone to see; `id` tells people
 * apart for Undo and for gate marks: a signed-in person's id (network mode), or the name typed
 * (local mode, where the name is all there is).
 */
export interface Actor { id: string; name: string }

/** A signed-in person (network mode). */
export interface Person { id: string; name: string; email: string | null; operator: boolean }

export interface SlalomRequest extends Request {
  actor?: Actor;
  person?: Person;
  sessionId?: string;
  /** The race the request is about, as the access check found it (for announcing changes). */
  eventId?: string;
}

/** The request being handled, for writes deep in the services (cell_history's actor_id). */
const current = new AsyncLocalStorage<{ actor?: Actor }>();
export const runWithRequest = (next: () => void) => current.run({}, next);
export const setRequestActor = (a: Actor) => { const s = current.getStore(); if (s) s.actor = a; };
/** The id of whoever the request is from, if their name is `name` (so the placer's own writes stay the placer's). */
export function actorIdFor(name: string): string {
  const a = current.getStore()?.actor;
  return a && a.name === name ? a.id : name;
}

/** The name typed in local mode, sent as the x-actor header (URL encoded), as on the ledger console. */
export function typedName(req: Request): string {
  const raw = req.headers['x-actor'];
  let name = '';
  try { name = typeof raw === 'string' ? decodeURIComponent(raw).trim() : ''; } catch { /* not encoded properly */ }
  return name.slice(0, 60);
}

/** Who is making a change (the access guard has already decided they may). */
export function whoOf(config: SlalomConfig, req: Request): Actor {
  const a = (req as SlalomRequest).actor;
  if (a) return a;
  if (config.SLALOM_MODE === 'network') throw new UnauthorizedException('Sign in first');
  throw new BadRequestException('Type your name first: every change records who made it.');
}

/** The name that goes on a change. */
export function actorOf(config: SlalomConfig, req: Request): string {
  return whoOf(config, req).name;
}
