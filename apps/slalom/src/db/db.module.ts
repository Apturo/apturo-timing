import { Global, Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { SLALOM_CONFIG, type SlalomConfig } from '../config.js';
import * as schema from './schema.js';

export const PG_POOL = Symbol('PG_POOL');
export const DB = Symbol('DB');
export type Db = NodePgDatabase<typeof schema>;

@Global()
@Module({
  providers: [
    {
      provide: PG_POOL,
      inject: [SLALOM_CONFIG],
      useFactory: (c: SlalomConfig) => new pg.Pool({ connectionString: c.DATABASE_URL, max: c.DATABASE_POOL_MAX }),
    },
    { provide: DB, inject: [PG_POOL], useFactory: (pool: pg.Pool): Db => drizzle(pool, { schema }) },
  ],
  exports: [PG_POOL, DB],
})
export class DbModule implements OnApplicationShutdown {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
