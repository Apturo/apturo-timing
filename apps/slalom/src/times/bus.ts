import { Injectable } from '@nestjs/common';
import { EventEmitter } from 'node:events';

/** Tells open screens that an event changed (after the change is committed), so they fetch it again. */
@Injectable()
export class ChangeBus {
  private readonly e = new EventEmitter().setMaxListeners(0);
  changed(eventId: string): void { this.e.emit(eventId); }
  on(eventId: string, fn: () => void): () => void {
    this.e.on(eventId, fn);
    return () => this.e.off(eventId, fn);
  }
}
