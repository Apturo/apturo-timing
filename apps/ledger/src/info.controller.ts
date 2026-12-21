import { Controller, Get, Inject } from '@nestjs/common';
import { LEDGER_CONFIG, type LedgerConfig } from './config.js';

/** What a browser needs to know before anything else, and what the privacy page says. Open in both modes. */
@Controller('v1/info')
export class InfoController {
  constructor(@Inject(LEDGER_CONFIG) private readonly config: LedgerConfig) {}

  @Get()
  info() {
    const c = this.config;
    return {
      mode: c.LEDGER_MODE,
      siteName: c.SITE_NAME,
      signup: c.LEDGER_MODE === 'network' ? c.SIGNUP : 'invite',
      // For clock checks by apps setting up an uploader.
      serverTime: new Date().toISOString(),
      privacy: {
        contact: c.PRIVACY_CONTACT ?? null,
        termsUrl: c.TERMS_URL ?? null,
        privacyUrl: c.PRIVACY_URL ?? null,
        auditKeepDays: c.AUDIT_KEEP_DAYS,
        sessionDays: 30,
      },
    };
  }
}
