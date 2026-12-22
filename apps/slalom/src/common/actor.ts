import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import type { SlalomConfig } from '../config.js';

/**
 * Who is making a change. Local mode: the name they typed, sent as the x-actor header (URL
 * encoded), as on the ledger console. Network mode: people will sign in with Apturo (a later
 * step of the build); until then nothing can be changed there.
 */
export function actorOf(config: SlalomConfig, req: Request): string {
  if (config.SLALOM_MODE === 'network') throw new UnauthorizedException('Signing in with Apturo isn\'t built yet: use the slalom app in local mode for now.');
  const raw = req.headers['x-actor'];
  let name = '';
  try { name = typeof raw === 'string' ? decodeURIComponent(raw).trim() : ''; } catch { /* not encoded properly */ }
  if (!name) throw new BadRequestException('Type your name first: every change records who made it.');
  return name.slice(0, 60);
}

/** Reading needs no name in local mode; network mode waits for Sign in with Apturo. */
export function mayRead(config: SlalomConfig): void {
  if (config.SLALOM_MODE === 'network') throw new UnauthorizedException('Signing in with Apturo isn\'t built yet: use the slalom app in local mode for now.');
}
