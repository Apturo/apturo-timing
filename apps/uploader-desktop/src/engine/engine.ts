/**
 * One uploader, run in its own background process (Electron's utility
 * process) so that nothing the window does can stop it. The main process
 * starts it, restarts it if it ever exits unexpectedly, and asks it to stop.
 */
import { loadConfig, Uploader } from '@apturo-timing/uploader';
import type { FromEngine, ToEngine } from '../shared/engine-messages.js';

const port = process.parentPort;
const send = (m: FromEngine) => port.postMessage(m);
const log = (line: string) => send({ type: 'log', line });

let uploader: Uploader | null = null;
let timer: NodeJS.Timeout | null = null;
let last = '';

function report(force = false): void {
  if (!uploader) return;
  const json = JSON.stringify(uploader.stats);
  if (!force && json === last) return;
  last = json;
  send({ type: 'stats', stats: JSON.parse(json) });
}

async function stop(): Promise<void> {
  if (timer) clearInterval(timer);
  const u = uploader;
  uploader = null;
  await u?.stop();
  send({ type: 'stopped' });
  process.exit(0);
}

port.on('message', (e: { data: ToEngine }) => {
  const m = e.data;
  if (m.type === 'start' && !uploader) {
    try {
      uploader = new Uploader(loadConfig({ ...m.env, STATUS_EVERY_SECONDS: '0' }), log, {
        software: m.software,
        onFeed: (f) => {
          if (f.type === 'delivered') { send({ type: 'delivered', results: f.results, at: f.at }); return; }
          const i = f.impulse;
          send({
            type: 'queued',
            impulse: { id: i.id, channel: i.channel, deviceTime: i.deviceTime, deviceNumber: i.deviceNumber ?? null, flags: i.flags ?? [], heardAt: i.deviceReceivedAt ?? new Date().toISOString() },
          });
        },
      });
    } catch (err) {
      send({ type: 'failed', message: (err as Error).message });
      process.exit(1);
    }
    uploader.start().then(
      () => {
        report(true);
        timer = setInterval(() => report(), 500);
        // A full report now and then, in case the window missed one.
        setInterval(() => report(true), 10_000).unref();
      },
      (err: Error) => { send({ type: 'failed', message: err.message }); process.exit(1); },
    );
  } else if (m.type === 'stop') {
    void stop();
  } else if (m.type === 'test') {
    void uploader?.sendTest(m.id).catch((err: Error) => log(`Couldn't send a test impulse: ${err.message}`));
  } else if (m.type === 'simulate') {
    void uploader?.simulate(m.channel, m.id).catch((err: Error) => log(`Couldn't simulate ${m.channel}: ${err.message}`));
  } else if (m.type === 'checkin') {
    void uploader?.checkIn().catch(() => { /* the uploader logs failures */ });
  }
});

process.on('uncaughtException', (err) => {
  log(`Uploader stopped by an error: ${err.stack ?? err.message}`);
  process.exit(1);
});
