import { ConsoleClient } from '@apturo-timing/race-sheet';
import { expect, it } from 'vitest';
import { startTestLedger } from './helpers.js';

it('shuts down promptly while a console is following an event', async () => {
  const t = await startTestLedger();
  const c = new ConsoleClient({ baseUrl: t.url, actor: 'Sam' });
  const ev = await c.create({ name: 'Open on a laptop' });
  let heard = false;
  const following = c.stream(ev.event.id, { action: () => { heard = true; } }).catch(() => { /* cut off by the shutdown */ });
  await c.act(ev.event.id, { type: 'set.add', setId: crypto.randomUUID(), name: 'Heats', rows: [] });
  for (let i = 0; i < 50 && !heard; i++) await new Promise((r) => setTimeout(r, 100));
  expect(heard).toBe(true);

  const t0 = Date.now();
  await t.close();
  expect(Date.now() - t0).toBeLessThan(5000);
  await following;
}, 20_000);
