import net from 'node:net';
import { LineSplitter, parseLine } from '@apturo-timing/timy';
import { afterEach, describe, expect, it } from 'vitest';
import { NO_FAULTS, TimySimulator } from './timy.js';

let sim: TimySimulator | null = null;
afterEach(async () => { await sim?.stop(); sim = null; });

function connect(port: number) {
  const sock = net.connect(port, '127.0.0.1');
  const lines: string[] = [];
  const split = new LineSplitter();
  sock.setEncoding('latin1');
  sock.on('data', (c: string) => lines.push(...split.push(c)));
  return { sock, lines, ready: new Promise<void>((r) => sock.once('connect', () => r())) };
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('TimySimulator', () => {
  it('sends impulse lines the Timy parser understands', async () => {
    sim = new TimySimulator({ ticks: false, seed: 1 });
    const c = connect(await sim.start());
    await c.ready;
    c.sock.write('SIMFIRE3\r');
    await wait(100);
    const imp = parseLine(c.lines[0]!);
    expect(imp).toMatchObject({ kind: 'impulse', number: 1, channel: 3, status: 'ok' });
    if (imp.kind === 'impulse') expect(imp.time).toMatch(/^\d{2}:\d{2}:\d{2}\.\d{4}$/);
    c.sock.destroy();
  });

  it('sends a boat through every timing point', async () => {
    sim = new TimySimulator({ ticks: false, seed: 2, faults: NO_FAULTS, runSeconds: [0.3, 0.3] });
    const c = connect(await sim.start());
    await c.ready;
    c.sock.write('SIMBOAT\r');
    await wait(1200);
    const chans = c.lines.map(parseLine).flatMap((l) => (l.kind === 'impulse' ? [l.channel] : []));
    expect([...chans].sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    c.sock.destroy();
  });

  it('clears its memory and restarts numbering on CLR', async () => {
    sim = new TimySimulator({ ticks: false });
    const c = connect(await sim.start());
    await c.ready;
    sim.fire(0); sim.fire(0);
    c.sock.write('CLR\r');
    await wait(50);
    expect(sim.fire(0).number).toBe(1);
    expect(sim.commandsReceived).toContain('CLR');
    c.sock.destroy();
  });

  it('sends clock ticks and can be synced', async () => {
    sim = new TimySimulator({ ticks: true });
    const c = connect(await sim.start());
    await c.ready;
    c.sock.write('SYNM08:00:00.0000\r');
    await wait(1300);
    const ticks = c.lines.map(parseLine).filter((l) => l.kind === 'tick');
    expect(ticks.length).toBeGreaterThan(0);
    expect(ticks.at(-1)).toMatchObject({ official: true });
    expect(ticks.at(-1)!.kind === 'tick' && ticks.at(-1)!.raw.startsWith('08:00:0')).toBe(true);
    c.sock.destroy();
  });
});
