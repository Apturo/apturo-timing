/**
 * Run the purge once (docs/retention-plan.md): archive events with no activity
 * for IMPULSE_KEEP_DAYS, then remove impulses that old which no open event can
 * use. Hosted ledgers run this nightly from a schedule; it doesn't need the
 * ledger to be awake.
 *
 *   node dist/purge-cli.js            run it (skips if a race is on)
 *   node dist/purge-cli.js --dry-run  say what it would do, change nothing
 *   node dist/purge-cli.js --force    run even if a race is on
 */
import { createLedgerApp } from './app.js';
import { Purge } from './common/purge.js';
import { loadConfig } from './config.js';
import { runMigrations } from './db/migrate.js';

const args = new Set(process.argv.slice(2));
const config = loadConfig();
if (config.LEDGER_MIGRATE) await runMigrations(config.DATABASE_URL);
const app = await createLedgerApp(config, { logger: false });
await app.init();
try {
  const r = await app.get(Purge).run({ dryRun: args.has('--dry-run'), force: args.has('--force') });
  const would = args.has('--dry-run') ? 'would be ' : '';
  console.log(`${r.outcome}: ${r.eventsArchived} events ${would}archived, ${r.impulsesDeleted} impulses ${would}removed${r.note ? `. ${r.note}` : ''}`);
  process.exitCode = r.outcome === 'failed' ? 1 : 0;
} finally {
  await app.close();
}
