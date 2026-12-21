import { loadConfig } from './config.js';
import { Uploader } from './uploader.js';

const config = loadConfig();
const log = (msg: string) => console.log(`${new Date().toISOString()} ${msg}`);
const uploader = new Uploader(config, log);
await uploader.start();
log(`Uploading from ${config.TIMY} to ${config.LEDGER_URL}; queue in ${config.QUEUE_DIR}${config.LEDGER_KEY ? '' : ' (key kept there too)'}`);

let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  log('Stopping; undelivered impulses stay queued on disk');
  await uploader.stop();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
