import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { type DynamicModule, Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AccessGuard } from './auth/access.js';
import { AuthController } from './auth/auth.controller.js';
import { PeopleController } from './auth/people.controller.js';
import { PeopleService } from './auth/people.service.js';
import { SessionsService } from './auth/sessions.service.js';
import { Activity } from './common/activity.js';
import { AnnounceChanges } from './common/announce.js';
import { runWithRequest } from './common/actor.js';
import { securityHeaders } from './common/security-headers.js';
import { mailConfig, SLALOM_CONFIG, type SlalomConfig } from './config.js';
import { DbModule } from './db/db.module.js';
import { HealthController } from './health.controller.js';
import { InfoController } from './info.controller.js';
import { PersonLedger } from './uploaders/person-ledger.js';
import { SitesController } from './uploaders/sites.controller.js';
import { UploadersController } from './uploaders/uploaders.controller.js';
import { WakeController } from './wake.controller.js';
import { EventPagesController, PublicController } from './events/pages.controller.js';
import { EnterController, EntriesController, StartListController } from './entries/entries.controller.js';
import { StartLists } from './entries/startlist.service.js';
import { EntriesService } from './entries/entries.service.js';
import { MAILER, Notices } from './entries/notices.js';
import { createMailer, type Mailer } from '@apturo-timing/mail';
import { RateLimiter } from './common/rate-limit.js';
import { DownloadController } from './download/download.controller.js';
import { Downloads } from './download/download.service.js';
import { EventPages } from './events/pages.js';
import { LiveBoards } from './events/board.js';
import { LiveResults } from './events/results.js';
import { Housekeeping } from './paddlers/housekeeping.js';
import { PaddlersController } from './paddlers/paddlers.controller.js';
import { PaddlersService } from './paddlers/paddlers.service.js';
import { LedgerLink } from './ledger-link.js';
import { PenaltiesController } from './penalties/penalties.controller.js';
import { JudgingController, JudgePhonesController } from './penalties/judging.controller.js';
import { JudgingService } from './penalties/judging.service.js';
import { PenaltiesService } from './penalties/penalties.service.js';
import { AssistantKeys, AssistantKeysController } from './mcp/keys.js';
import { McpController } from './mcp/mcp.controller.js';
import { RaceController } from './race/race.controller.js';
import { RaceDrafts, RaceDraftsController } from './race/drafts.js';
import { RaceService } from './race/race.service.js';
import { ChangeBus } from './times/bus.js';
import { Placer } from './times/placer.js';
import { TimesController } from './times/times.controller.js';
import { TimesService } from './times/times.service.js';

@Module({})
export class SlalomModule {
  static forRoot(config: SlalomConfig, mailer: Mailer): DynamicModule {
    return {
      module: SlalomModule,
      global: true,
      imports: [DbModule],
      controllers: [HealthController, InfoController, WakeController, AuthController, PeopleController, RaceController, RaceDraftsController, TimesController, PenaltiesController, JudgingController, JudgePhonesController, EventPagesController, PublicController, PaddlersController, EnterController, EntriesController, StartListController, DownloadController, UploadersController, SitesController, AssistantKeysController, McpController],
      providers: [
        { provide: SLALOM_CONFIG, useValue: config }, { provide: MAILER, useValue: mailer }, Notices, LedgerLink, ChangeBus, TimesService, PenaltiesService, JudgingService, RaceService, RaceDrafts, Placer,
        SessionsService, PersonLedger, PeopleService, EventPages, LiveResults, LiveBoards, EntriesService, StartLists, Downloads, PaddlersService, Housekeeping, Activity, RateLimiter, AssistantKeys, { provide: APP_GUARD, useClass: AccessGuard }, { provide: APP_INTERCEPTOR, useClass: AnnounceChanges },
      ],
      exports: [SLALOM_CONFIG],
    };
  }
}

/** Build the slalom app (not yet listening). Used by main.ts and the tests. */
export async function createSlalomApp(config: SlalomConfig, opts: { logger?: false; mailer?: Mailer } = {}): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(SlalomModule.forRoot(config, opts.mailer ?? createMailer(mailConfig(config))), {
    logger: opts.logger,
    bodyParser: false,
    // Live-update streams never end by themselves; screens reconnect.
    forceCloseConnections: true,
  });
  app.getHttpAdapter().getInstance().disable('x-powered-by');
  // The client's address behind a proxy (network mode: an HTTPS proxy on the same machine).
  app.set('trust proxy', config.TRUST_PROXY);
  // Each request carries who it's from down to the history it writes (cell_history.actor_id).
  app.use((_req: unknown, _res: unknown, next: () => void) => runWithRequest(next));
  app.use(securityHeaders({ https: !!config.SLALOM_PUBLIC_URL?.startsWith('https:') }));
  app.use(app.get(Activity).middleware());
  app.useBodyParser('json', { limit: '2mb' });
  const webDir = config.SLALOM_WEB_DIR ?? fileURLToPath(new URL('../../slalom-web/dist', import.meta.url));
  if (webDir !== 'none' && existsSync(`${webDir}/index.html`)) {
    // The run sheet page and the API share one origin, so the page needs no settings.
    app.useStaticAssets(webDir, { index: 'index.html', maxAge: 0 });
  }
  app.enableShutdownHooks();
  return app;
}
