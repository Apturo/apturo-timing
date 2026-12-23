import 'reflect-metadata';
import { type DynamicModule, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { SLALOM_CONFIG, type SlalomConfig } from './config.js';
import { DbModule } from './db/db.module.js';
import { HealthController } from './health.controller.js';
import { InfoController } from './info.controller.js';
import { LedgerLink } from './ledger-link.js';
import { RaceController } from './race/race.controller.js';
import { RaceService } from './race/race.service.js';
import { ChangeBus } from './times/bus.js';
import { Placer } from './times/placer.js';
import { TimesController } from './times/times.controller.js';
import { TimesService } from './times/times.service.js';

@Module({})
export class SlalomModule {
  static forRoot(config: SlalomConfig): DynamicModule {
    return {
      module: SlalomModule,
      global: true,
      imports: [DbModule],
      controllers: [HealthController, InfoController, RaceController, TimesController],
      providers: [{ provide: SLALOM_CONFIG, useValue: config }, LedgerLink, ChangeBus, TimesService, RaceService, Placer],
      exports: [SLALOM_CONFIG],
    };
  }
}

/** Build the slalom app (not yet listening). Used by main.ts and the tests. */
export async function createSlalomApp(config: SlalomConfig, opts: { logger?: false } = {}): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(SlalomModule.forRoot(config), {
    logger: opts.logger,
    bodyParser: false,
    // Live-update streams never end by themselves; screens reconnect.
    forceCloseConnections: true,
  });
  app.getHttpAdapter().getInstance().disable('x-powered-by');
  app.useBodyParser('json', { limit: '2mb' });
  app.enableShutdownHooks();
  return app;
}
