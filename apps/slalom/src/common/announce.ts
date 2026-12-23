import { type CallHandler, type ExecutionContext, Injectable, type NestInterceptor } from '@nestjs/common';
import { type Observable, tap } from 'rxjs';
import { ChangeBus } from '../times/bus.js';
import type { SlalomRequest } from './actor.js';

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Every change that went through to a race (a start list pasted, a course, a class, a timing
 * point, people…) tells its open screens, so other officials see it without reloading. The
 * race is the one the access check found for the request; announced once the change is saved.
 * (Services that change a race outside a request, such as the placer, announce it themselves.)
 */
@Injectable()
export class AnnounceChanges implements NestInterceptor {
  constructor(private readonly bus: ChangeBus) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = ctx.switchToHttp().getRequest<SlalomRequest>();
    if (!UNSAFE.has(req.method)) return next.handle();
    return next.handle().pipe(tap({ complete: () => { if (req.eventId) this.bus.changed(req.eventId); } }));
  }
}
