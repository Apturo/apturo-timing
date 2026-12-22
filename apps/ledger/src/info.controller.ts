import { Controller, Get, Inject } from '@nestjs/common';
import { Activity } from './common/activity.js';
import { LEDGER_CONFIG, type LedgerConfig } from './config.js';

/** What a browser needs to know before anything else, and what the privacy page says. Open in both modes. */
@Controller('v1/info')
export class InfoController {
  constructor(@Inject(LEDGER_CONFIG) private readonly config: LedgerConfig, private readonly activity: Activity) {}

  @Get()
  async info() {
    const c = this.config;
    return {
      mode: c.LEDGER_MODE,
      siteName: c.SITE_NAME,
      release: c.LEDGER_RELEASE ?? null,
      promotion: c.PROMOTION === 'none' ? null : c.PROMOTION,
      signup: c.LEDGER_MODE === 'network' ? c.SIGNUP : 'invite',
      // For clock checks by apps setting up an uploader.
      serverTime: new Date().toISOString(),
      // How busy it is, for hosting that stops an idle ledger (docs/hosting-plan.md).
      activity: await this.activity.view(),
      privacy: {
        contact: c.PRIVACY_CONTACT ?? null,
        termsUrl: c.TERMS_URL ?? null,
        privacyUrl: c.PRIVACY_URL ?? null,
        auditKeepDays: c.AUDIT_KEEP_DAYS,
        impulseKeepDays: c.IMPULSE_KEEP_DAYS,
        sessionDays: 30,
      },
    };
  }
}
