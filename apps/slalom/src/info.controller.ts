import { BadGatewayException, Controller, Get, Inject } from '@nestjs/common';
import { mayRead } from './common/actor.js';
import { SLALOM_CONFIG, type SlalomConfig } from './config.js';
import { LedgerLink } from './ledger-link.js';

/** What a browser needs to know first: the app's mode and release, and how its ledger link is. Open in both modes. */
@Controller('v1/info')
export class InfoController {
  constructor(@Inject(SLALOM_CONFIG) private readonly config: SlalomConfig, private readonly ledger: LedgerLink) {}

  @Get()
  async info() {
    return {
      app: 'slalom',
      mode: this.config.SLALOM_MODE,
      release: this.config.SLALOM_RELEASE ?? null,
      serverTime: new Date().toISOString(),
      ledger: await this.ledger.status(),
    };
  }

  /** The ledger's uploaders this app can read (for choosing a timing point's channels). */
  @Get('uploaders')
  async uploaders() {
    mayRead(this.config);
    try {
      return await this.ledger.client.readableUploaders();
    } catch {
      throw new BadGatewayException('Can\'t list the ledger\'s uploaders right now. Check the ledger link under the event\'s Setup.');
    }
  }
}
