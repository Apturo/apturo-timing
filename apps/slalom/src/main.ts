import { networkInterfaces } from 'node:os';
import { createSlalomApp } from './app.js';
import { loadConfig } from './config.js';
import { runMigrations } from './db/migrate.js';
import { MAILER } from './entries/notices.js';
import { LedgerLink } from './ledger-link.js';
import type { Mailer } from '@apturo-timing/mail';

const config = loadConfig();
if (config.SLALOM_MIGRATE) await runMigrations(config.DATABASE_URL);
const app = await createSlalomApp(config);
await app.listen(config.PORT, config.HOST);
const port = (app.getHttpServer().address() as { port: number }).port;

if (config.SLALOM_MODE === 'local') {
  const wildcard = config.HOST === '0.0.0.0' || config.HOST === '::';
  const lan = wildcard
    ? Object.values(networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => a!.address)
    : [config.HOST];
  console.log('Slalom app running in local mode: anyone on this network can open it.');
  console.log(`  On this computer:   http://localhost:${port}`);
  for (const ip of lan) console.log(`  From other devices: http://${ip}:${port}`);
} else {
  console.log(`Slalom app running in network mode on http://${config.HOST}:${port} (put an HTTPS proxy in front of it).`);
  console.log(`Emails to paddlers: ${app.get<Mailer>(MAILER).description}.`);
}
const ledger = await app.get(LedgerLink).status();
console.log(ledger.canRead ? `Reading impulses from the ledger at ${ledger.url}.` : `Ledger: ${ledger.problem}`);
