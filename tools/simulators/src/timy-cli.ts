#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline';
import { DEFAULT_FAULTS, NO_FAULTS, TimySimulator } from './timy.js';

const { values } = parseArgs({
  options: {
    port: { type: 'string', default: '4100' },
    host: { type: 'string', default: '127.0.0.1' },
    boats: { type: 'string', default: '60' },
    seed: { type: 'string' },
    'no-ticks': { type: 'boolean', default: false },
    'no-faults': { type: 'boolean', default: false },
    quiet: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (values.help) {
  console.log(`timy-sim: a pretend ALGE Timy on a TCP port

  --port N        TCP port (default 4100)
  --host H        address to listen on (default 127.0.0.1; 0.0.0.0 for the network)
  --boats S       start a boat every S seconds; 0 for none (default 60)
  --seed N        repeatable random faults
  --no-ticks      don't send clock ticks
  --no-faults     no missed beams or splashes
  --quiet         don't print the lines sent

While running, type a channel number (0-9) and Enter to fire it, or "b" for a boat.
Wiring: start C0 primary, C1 backup, C2 button; split 1 C3; split 2 C4; finish C5, C6, C7.`);
  process.exit(0);
}

const sim = new TimySimulator({
  port: Number(values.port),
  host: values.host,
  ticks: !values['no-ticks'],
  boatEverySeconds: Number(values.boats),
  faults: values['no-faults'] ? NO_FAULTS : DEFAULT_FAULTS,
  seed: values.seed ? Number(values.seed) : undefined,
});
if (!values.quiet) {
  sim.on('line', (l) => console.log(`> ${JSON.stringify(l)}`));
  sim.on('command', (c) => console.log(`< ${c}`));
}
const port = await sim.start();
console.log(`Timy simulator on ${values.host}:${port}. Type 0-9 to fire a channel, b for a boat, Ctrl+C to stop.`);

createInterface({ input: process.stdin }).on('line', (l) => {
  const t = l.trim();
  if (/^\d$/.test(t)) sim.fire(Number(t));
  else if (t === 'b') sim.boat();
});
const stop = async () => { await sim.stop(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
