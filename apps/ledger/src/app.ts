import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { type DynamicModule, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AuthService, runWithRequest } from '@apturo-timing/auth';
import { AuthController } from './auth/auth.controller.js';
import { AccessGuard, SiteAdminGuard, UploaderKeyGuard } from './auth/guards.js';
import { createMailer, type Mailer } from '@apturo-timing/mail';
import { RateLimiter, RateLimitGuard } from './common/rate-limit.js';
import { securityHeaders } from './common/security-headers.js';
import { LEDGER_CONFIG, type LedgerConfig, mailConfig } from './config.js';
import { ConsoleHub } from './console/console-hub.js';
import { ConsoleController, InvitationsController } from './console/console.controller.js';
import { ConsoleService } from './console/console.service.js';
import { SitesController } from './console/sites.controller.js';
import { SitesService } from './console/sites.service.js';
import { EventPeopleService } from './console/event-people.service.js';
import { DB, type Db, DbModule } from './db/db.module.js';
import { HealthController } from './health.controller.js';
import { InfoController } from './info.controller.js';
import { ImpulseHub } from './impulses/impulse-hub.js';
import { ImpulsesController } from './impulses/impulses.controller.js';
import { ImpulsesService } from './impulses/impulses.service.js';
import { UploadersController } from './uploaders/uploaders.controller.js';
import { UploadersService } from './uploaders/uploaders.service.js';
import { PairingController } from './uploaders/pairing.controller.js';
import { PairingService } from './uploaders/pairing.service.js';
import { AccountService } from './account/account.service.js';
import { Limits } from './common/limits.js';
import { Housekeeping } from './common/housekeeping.js';
import { Purge } from './common/purge.js';
import { Activity } from './common/activity.js';
import { Metrics } from './common/metrics.js';
import { MetricsController } from './common/metrics.controller.js';
import { WakeController } from './wake.controller.js';
import { OrganisationsController } from './organisations/organisations.controller.js';
import { OrganisationsService } from './organisations/organisations.service.js';
import { AppAccessController } from './account/app-access.controller.js';
import { PersonalKeysController } from './account/personal-keys.controller.js';
import { PersonalKeysService } from './account/personal-keys.service.js';
import { ReadController, ReadKeysController } from './read/read.controller.js';
import { ReadKeysService } from './read/read-keys.service.js';
import { ReadGuard } from './read/read.guard.js';
import { McpController } from './mcp/mcp.controller.js';
import { OidcController } from './oidc/oidc.controller.js';
import { OidcService } from './oidc/oidc.service.js';

@Module({})
export class LedgerModule {
  static forRoot(config: LedgerConfig, mailer?: Mailer): DynamicModule {
    return {
      module: LedgerModule,
      global: true,
      imports: [DbModule],
      controllers: [HealthController, InfoController, AuthController, UploadersController, ImpulsesController, ConsoleController, InvitationsController, SitesController, OrganisationsController, PairingController, MetricsController, PersonalKeysController, AppAccessController, McpController, WakeController, ReadController, ReadKeysController, OidcController],
      providers: [
        { provide: LEDGER_CONFIG, useValue: config },
        UploadersService, ImpulsesService, ImpulseHub, UploaderKeyGuard, AccessGuard, SiteAdminGuard, RateLimiter, RateLimitGuard,
        {
          provide: AuthService,
          inject: [DB],
          useFactory: (db: Db) => new AuthService(db, {
            publicUrl: config.PUBLIC_URL ?? `http://localhost:${config.PORT}`,
            siteName: config.SITE_NAME,
            mailer: mailer ?? createMailer(mailConfig(config)),
          }),
        },
        ConsoleService, ConsoleHub, EventPeopleService, SitesService, OrganisationsService, AccountService, Limits, PairingService, Metrics, Activity, Housekeeping, Purge, PersonalKeysService, ReadKeysService, ReadGuard, OidcService,
      ],
      exports: [LEDGER_CONFIG, AuthService],
    };
  }
}

/** Build the ledger app (not yet listening). Used by main.ts and the tests. */
export async function createLedgerApp(config: LedgerConfig, opts: { logger?: false; mailer?: Mailer } = {}): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(LedgerModule.forRoot(config, opts.mailer), {
    logger: opts.logger,
    bodyParser: false,
    // Live-update streams and keep-alive connections never end by themselves; without this a
    // ledger with any console open would never finish shutting down (systemd or Docker kill it).
    // Clients reconnect, and uploaders re-send anything not acknowledged.
    forceCloseConnections: true,
  });
  const http = app.getHttpAdapter().getInstance();
  http.disable('x-powered-by');
  // The client's address, from a trusted proxy (TRUST_PROXY), for rate limits and the audit log.
  app.set('trust proxy', config.TRUST_PROXY);
  app.use(app.get(Metrics).middleware());
  app.use(app.get(Activity).middleware());
  app.use(securityHeaders({ https: config.LEDGER_MODE === 'network' && !!config.PUBLIC_URL?.startsWith('https:') }));
  // Each request carries its address and user agent (and, once signed in, who it is) to the audit log.
  app.use((req: { ip?: string; headers: Record<string, string | string[] | undefined> }, _res: unknown, next: () => void) =>
    runWithRequest({ ip: req.ip ?? null, userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null }, next));
  // A full batch of 500 impulses with raw lines is well under this.
  app.useBodyParser('json', { limit: '1mb' });
  // OAuth's token endpoint takes a form. Other endpoints still only accept JSON objects.
  app.useBodyParser('urlencoded', { extended: false, limit: '16kb' });
  const consoleDir = config.LEDGER_CONSOLE_DIR ?? fileURLToPath(new URL('../../ledger-console/dist', import.meta.url));
  if (consoleDir !== 'none' && existsSync(`${consoleDir}/index.html`)) {
    // The console page and the API share one origin, so the page needs no settings.
    app.useStaticAssets(consoleDir, { index: 'index.html', maxAge: 0 });
  }
  app.enableShutdownHooks();
  return app;
}
