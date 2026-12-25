import { AsyncLocalStorage } from 'node:async_hooks';
import { and, desc, lt } from 'drizzle-orm';
import type { AuditEntry } from './api.js';
import { audit } from './schema.js';
import type { AuthDb } from './service.js';

/** Who is asking and from where, for the request being handled. */
export interface RequestContext {
  ip: string | null;
  userAgent: string | null;
  /** Set once the request is signed in (or uses the admin token). */
  actor?: { id: string | null; name: string; /** The connected app doing it for them. */ via?: string };
}

const store = new AsyncLocalStorage<RequestContext>();

/** Run a request's handling with its context, so audit entries know the IP and who is asking. */
export function runWithRequest<T>(ctx: RequestContext, fn: () => T): T {
  return store.run(ctx, fn);
}

export function requestContext(): RequestContext | undefined {
  return store.getStore();
}

export interface AuditEvent {
  kind: string;
  /** Defaults to the signed-in person on the current request. */
  actor?: { id: string | null; name: string } | null;
  subject?: string | null;
  detail?: Record<string, unknown>;
}

/** The append-only audit log. Recording never makes the action it records fail. */
export class AuditLog {
  constructor(private readonly db: AuthDb, private readonly onError: (e: unknown) => void = (e) => console.error('Audit log write failed:', e)) {}

  async record(e: AuditEvent): Promise<void> {
    const ctx = requestContext();
    const actor = e.actor === undefined ? ctx?.actor ?? null : e.actor;
    try {
      await this.db.insert(audit).values({
        kind: e.kind,
        actorId: actor?.id ?? null,
        actorName: actor?.name ?? null,
        subject: e.subject ?? null,
        detail: ctx?.actor?.via ? { ...e.detail, via: ctx.actor.via } : e.detail ?? null,
        // Through an app, these are its server's, not the person's.
        ip: ctx?.actor?.via ? null : ctx?.ip ?? null,
        userAgent: ctx?.actor?.via ? null : ctx?.userAgent?.slice(0, 300) ?? null,
      });
    } catch (err) {
      this.onError(err);
    }
  }

  /** Newest first. Pass the last id seen as `before` for the next page. */
  async list(opts: { before?: string; limit?: number } = {}): Promise<AuditEntry[]> {
    const rows = await this.db.select().from(audit)
      .where(opts.before ? and(lt(audit.id, BigInt(opts.before))) : undefined)
      .orderBy(desc(audit.id))
      .limit(Math.min(opts.limit ?? 100, 500));
    return rows.map((r) => ({
      id: r.id.toString(), at: r.at.toISOString(), kind: r.kind, actorId: r.actorId, actorName: r.actorName,
      subject: r.subject, detail: r.detail ?? null, ip: r.ip, userAgent: r.userAgent,
    }));
  }
}
