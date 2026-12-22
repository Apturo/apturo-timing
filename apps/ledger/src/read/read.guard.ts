import { type CanActivate, type ExecutionContext, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { requestContext } from '@apturo-timing/auth';
import type { Request } from 'express';
import { SiteAdminGuard } from '../auth/guards.js';
import { bearer, readKeyPrefix, sameSecret } from '../auth/keys.js';
import { RateLimiter, tooMany } from '../common/rate-limit.js';
import { LEDGER_CONFIG, type LedgerConfig } from '../config.js';
import { ReadKeysService, type ReadScope } from './read-keys.service.js';

export interface ReadRequest extends Request {
  /** Set when a read-only key or LEDGER_READ_TOKEN let the request in: what it may read. */
  readScope?: ReadScope;
}

/**
 * Reading impulses and uploaders: a read-only key (`ldr_…`, every uploader or chosen ones),
 * LEDGER_READ_TOKEN (every uploader), or otherwise whoever may read raw impulses today
 * (operators, the admin token, anyone in local mode). Event streams may pass the key as
 * ?access_token=, as EventSource can't send headers.
 */
@Injectable()
export class ReadGuard implements CanActivate {
  constructor(
    @Inject(LEDGER_CONFIG) private readonly config: LedgerConfig,
    private readonly keys: ReadKeysService,
    private readonly admin: SiteAdminGuard,
    private readonly limiter: RateLimiter,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<ReadRequest>();
    const q = req.method === 'GET' && req.path.endsWith('/stream') ? req.query['access_token'] : undefined;
    const token = bearer(req.headers.authorization) ?? (typeof q === 'string' ? q : null);
    if (token && readKeyPrefix(token)) {
      const scope = await this.keys.scope(token);
      if (!scope) {
        if (this.config.RATE_LIMITS === 'on') {
          const wait = await this.limiter.hit(`badsecret|ip:${req.ip}`, 20, 60_000);
          if (wait) throw tooMany(wait, req.res);
        }
        throw new UnauthorizedException('Unknown or revoked read key');
      }
      req.readScope = scope;
      const c = requestContext();
      if (c) c.actor = { id: null, name: 'read key' };
      return true;
    }
    if (token && this.config.LEDGER_READ_TOKEN && sameSecret(token, this.config.LEDGER_READ_TOKEN)) {
      req.readScope = 'all';
      const c = requestContext();
      if (c) c.actor = { id: null, name: 'read token' };
      return true;
    }
    return this.admin.canActivate(ctx);
  }
}

/** Whether a request may read this uploader's impulses. */
export const mayRead = (req: ReadRequest, uploaderId: string): boolean =>
  req.readScope === undefined || req.readScope === 'all' || req.readScope.has(uploaderId);

/** The uploaders a request is limited to, or undefined for all. */
export const readLimit = (req: ReadRequest): string[] | undefined =>
  req.readScope === undefined || req.readScope === 'all' ? undefined : [...req.readScope];
