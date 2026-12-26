import { Body, ConflictException, Controller, Delete, Get, HttpCode, Inject, Injectable, NotFoundException, Param, ParseUUIDPipe, Post, Put, Req } from '@nestjs/common';
import { RaceAnswers, type RaceDraft, RaceDraftRequest } from '@apturo-timing/slalom-client';
import { and, count, desc, eq } from 'drizzle-orm';
import type { Request } from 'express';
import type { z } from 'zod';
import { whoOf } from '../common/actor.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { SLALOM_CONFIG, type SlalomConfig } from '../config.js';
import { DB, type Db } from '../db/db.module.js';
import { raceDrafts } from '../db/schema.js';

type DraftBody = z.output<typeof RaceDraftRequest>;
/** Plenty for anyone, and few enough that nobody can fill the database with them. */
const MOST = 20;
const toDraft = (r: typeof raceDrafts.$inferSelect): RaceDraft => ({ id: r.id, step: r.step, answers: RaceAnswers.parse(r.answers), updatedAt: r.updatedAt.toISOString() });

/** New races left half way: each person's own, never anyone else's (not even an operator's to see). */
@Injectable()
export class RaceDrafts {
  constructor(@Inject(DB) private readonly db: Db) {}

  async list(owner: string): Promise<RaceDraft[]> {
    return (await this.db.select().from(raceDrafts).where(eq(raceDrafts.ownerId, owner)).orderBy(desc(raceDrafts.updatedAt))).map(toDraft);
  }

  async add(owner: string, b: DraftBody): Promise<RaceDraft> {
    const [n] = await this.db.select({ n: count() }).from(raceDrafts).where(eq(raceDrafts.ownerId, owner));
    if ((n?.n ?? 0) >= MOST) throw new ConflictException({ message: `You have ${MOST} unfinished races. Finish or discard one under Your races first.` });
    const [r] = await this.db.insert(raceDrafts).values({ ownerId: owner, step: b.step, answers: b.answers }).returning();
    return toDraft(r!);
  }

  async save(owner: string, id: string, b: DraftBody): Promise<RaceDraft> {
    const [r] = await this.db.update(raceDrafts).set({ step: b.step, answers: b.answers, updatedAt: new Date() })
      .where(and(eq(raceDrafts.id, id), eq(raceDrafts.ownerId, owner))).returning();
    if (!r) throw new NotFoundException('No such unfinished race. It may have been created or discarded already.');
    return toDraft(r);
  }

  async remove(owner: string, id: string): Promise<void> {
    await this.db.delete(raceDrafts).where(and(eq(raceDrafts.id, id), eq(raceDrafts.ownerId, owner)));
  }
}

@Controller('v1/race-drafts')
export class RaceDraftsController {
  constructor(@Inject(SLALOM_CONFIG) private readonly config: SlalomConfig, private readonly drafts: RaceDrafts) {}

  private owner(req: Request): string { return whoOf(this.config, req).id; }

  @Get()
  list(@Req() req: Request) { return this.drafts.list(this.owner(req)); }

  @Post()
  add(@Req() req: Request, @Body(new ZodPipe(RaceDraftRequest)) b: DraftBody) { return this.drafts.add(this.owner(req), b); }

  @Put(':id')
  save(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(RaceDraftRequest)) b: DraftBody) { return this.drafts.save(this.owner(req), id, b); }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string) { await this.drafts.remove(this.owner(req), id); }
}
