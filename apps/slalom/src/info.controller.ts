import { BadGatewayException, BadRequestException, Controller, Get, Inject, NotFoundException, Param, ParseUUIDPipe, Query, Req } from '@nestjs/common';
import { LedgerError } from '@apturo-timing/ledger-client';
import { eq } from 'drizzle-orm';
import { Public } from './auth/access.js';
import { Activity } from './common/activity.js';
import type { SlalomRequest } from './common/actor.js';
import { DB, type Db } from './db/db.module.js';
import { people } from './db/schema.js';
import { Placer } from './times/placer.js';
import { SLALOM_CONFIG, type SlalomConfig } from './config.js';
import { LedgerLink } from './ledger-link.js';

/** What a browser needs to know first (the app's mode and release, and how its ledger link is: open in both modes), and what the ledger offers for setting up a race. */
@Controller('v1/info')
export class InfoController {
  constructor(@Inject(SLALOM_CONFIG) private readonly config: SlalomConfig, private readonly ledger: LedgerLink, private readonly activity: Activity,
    @Inject(DB) private readonly db: Db, private readonly placer: Placer,
  ) {}

  @Get()
  @Public()
  async info() {
    return {
      app: 'slalom',
      mode: this.config.SLALOM_MODE,
      release: this.config.SLALOM_RELEASE ?? null,
      serverTime: new Date().toISOString(),
      ledger: await this.ledger.status(),
      // For hosting that stops the app when it's idle (the same shape as the ledger's).
      activity: await this.activity.view(),
      // What the privacy page says.
      privacy: {
        contact: this.config.PRIVACY_CONTACT ?? null,
        privacyUrl: this.config.PRIVACY_URL ?? null,
        sessionDays: this.config.SESSION_DAYS,
        // Accounts and passkeys live in the ledger (Sign in with Apturo), so its page covers them.
        ledgerPrivacyUrl: this.config.SLALOM_MODE === 'network' ? `${this.config.LEDGER_URL.replace(/\/$/, '')}/#/privacy` : null,
      },
    };
  }

  /**
   * The ledger's uploaders this app can read (for choosing a timing point's channels). Signed in,
   * each says whether it's yours (you keep it in the ledger), and every one says which sites it's used at.
   */
  @Get('uploaders')
  async uploaders(@Req() req: SlalomRequest) {
    try {
      const [p] = req.person ? await this.db.select({ sub: people.ledgerSub }).from(people).where(eq(people.id, req.person.id)) : [];
      return await this.ledger.client.readableUploaders(p ? { person: p.sub } : {});
    } catch {
      this.ledger.wake();
      throw new BadGatewayException('Can\'t list the ledger\'s uploaders right now. Check the ledger link under the event\'s Setup.');
    }
  }

  /** The channels an uploader has sent on lately (the ledger doesn't know what a device has). */
  @Get('uploaders/:id/channels')
  async channels(@Param('id', ParseUUIDPipe) id: string) {
    try {
      return await this.ledger.client.uploaderChannels(id);
    } catch (e) {
      if (e instanceof LedgerError && e.status === 404) throw new NotFoundException('No such uploader');
      this.ledger.wake();
      throw new BadGatewayException('Can\'t read the ledger right now. If it was asleep it\'s starting: try again in a minute.');
    }
  }

  /** Sites in the ledger and their saved setups, for making a race from one. */
  @Get('sites')
  async sites() {
    try {
      return await this.ledger.client.readableSites();
    } catch {
      this.ledger.wake();
      throw new BadGatewayException('Can\'t read the ledger\'s sites right now. If it was asleep it\'s starting: try again in a minute.');
    }
  }

  /**
   * Fire to identify: which uploaders and channels fired after `after` (in the last two minutes),
   * never their times. Without `after`, just the newest seq to start from.
   */
  @Get('fired')
  fired(@Query('after') after?: string) {
    if (after !== undefined && !/^\d{1,19}$/.test(after)) throw new BadRequestException('after must be a seq');
    return this.placer.fired(after);
  }
}
