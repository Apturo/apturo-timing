import { ConflictException, Global, Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { SLALOM_CONFIG, type SlalomConfig } from '../config.js';
import * as schema from './schema.js';

export const PG_POOL = Symbol('PG_POOL');
export const DB = Symbol('DB');
export type Db = NodePgDatabase<typeof schema>;

/**
 * A locked run or race refuses changes in the database itself (0021_locks.sql), so no way in is
 * missed: officials, judges' phones, undo, arriving times, assistants. This says so in words.
 */
export function refusal(e: unknown): unknown {
  for (let x = e as { code?: string; detail?: string; cause?: unknown } | undefined; x; x = x.cause as typeof x) {
    if (x.code === 'SL001') return new ConflictException({ message: x.detail, locked: true });
  }
  return e;
}

function open(pool: pg.Pool): Db {
  const db: Db = drizzle(pool, { schema });
  const transaction = db.transaction.bind(db);
  db.transaction = async (fn, config) => { try { return await transaction(fn, config); } catch (e) { throw refusal(e); } };
  return db;
}

@Global()
@Module({
  providers: [
    {
      provide: PG_POOL,
      inject: [SLALOM_CONFIG],
      useFactory: (c: SlalomConfig) => new pg.Pool({ connectionString: c.DATABASE_URL, max: c.DATABASE_POOL_MAX }),
    },
    { provide: DB, inject: [PG_POOL], useFactory: open },
  ],
  exports: [PG_POOL, DB],
})
export class DbModule implements OnApplicationShutdown {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
