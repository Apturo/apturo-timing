import { networkInterfaces } from 'node:os';
import { AuthService } from '@apturo-timing/auth';
import { createMailer } from '@apturo-timing/mail';
import { createLedgerApp } from './app.js';
import { loadConfig, mailConfig } from './config.js';
import { runMigrations } from './db/migrate.js';

const config = loadConfig();
if (config.LEDGER_MIGRATE) await runMigrations(config.DATABASE_URL);
const mailer = createMailer(mailConfig(config));
const app = await createLedgerApp(config, { mailer });
await app.listen(config.PORT, config.HOST);
const port = (app.getHttpServer().address() as { port: number }).port;

if (config.LEDGER_MODE === 'local') {
  const wildcard = config.HOST === '0.0.0.0' || config.HOST === '::';
  const lan = wildcard
    ? Object.values(networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => a!.address)
    : [config.HOST];
  console.log(`Ledger running in local mode: anyone on this network can open the console.`);
  console.log(`  On this computer:   http://localhost:${port}`);
  for (const ip of lan) console.log(`  From other devices: http://${ip}:${port}`);
} else {
  console.log(`Ledger running in network mode on http://${config.HOST}:${port}, for ${config.PUBLIC_URL} (put an HTTPS proxy in front of it).`);
  console.log(`Email: ${mailer.description}.`);
  if (config.MAIL_TRANSPORT === 'log' && config.PUBLIC_URL?.startsWith('https:')) {
    console.log('  Warning: invites and recovery links are not being emailed. Set MAIL_TRANSPORT to ses or smtp.');
  }
  const auth = app.get(AuthService);
  if ((await auth.userCount()) === 0) {
    const link = await auth.createSetupLink();
    console.log('');
    console.log('No one has an account yet. Open this link to create the first one (an admin) with a passkey.');
    console.log(`It works once and expires at ${link.expiresAt.toLocaleTimeString()}; restart the ledger for a new one:`);
    console.log(`  ${link.url}`);
  }
}
