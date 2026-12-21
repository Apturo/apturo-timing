import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GAP_KEEP_MS, gapText, NumberWatch } from '../src/number-watch.js';

let dir: string;
const watches: NumberWatch[] = [];
const open = async () => { const w = await NumberWatch.open(dir); watches.push(w); return w; };
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'numbers-')); });
afterEach(async () => {
  for (const w of watches.splice(0)) await w.saved();
  await fs.rm(dir, { recursive: true, force: true });
});

const range = (g: { from: number; to: number } | null) => (g ? gapText(g) : null);

describe('NumberWatch', () => {
  it('says nothing about the first impulse ever, or about numbers in order', async () => {
    const w = await open();
    expect(w.see(13)).toBeNull();
    expect(w.see(14)).toBeNull();
    expect(w.see(14)).toBeNull(); // the same line again
    expect(w.recent()).toEqual([]);
  });

  it('notices numbers skipped, and numbering restarted above 1', async () => {
    const w = await open();
    w.see(4);
    expect(range(w.see(9))).toBe('#5–#8');
    expect(range(w.see(11))).toBe('#10');
    expect(w.see(1)).toBeNull(); // cleared while connected: starts again at 1
    w.see(2);
    expect(range(w.see(6))).toBe('#3–#5');
    expect(range(w.see(3))).toBe('#1–#2'); // cleared while not connected
    expect(w.recent().map(range)).toEqual(['#5–#8', '#10', '#3–#5', '#1–#2']);
  });

  it('remembers the last number across a restart, so a gap while it was off is caught', async () => {
    const w = await open();
    w.see(20);
    await w.saved();
    const again = await open();
    expect(range(again.see(33))).toBe('#21–#32');
    await again.saved();
    expect((await open()).recent().map(range)).toEqual(['#21–#32']);
  });

  it('reports gaps for 12 hours', async () => {
    const w = await open();
    const t0 = new Date('2026-12-21T09:00:00Z');
    w.see(1, t0);
    w.see(5, t0);
    expect(w.recent(t0.getTime() + GAP_KEEP_MS - 1)).toHaveLength(1);
    expect(w.recent(t0.getTime() + GAP_KEEP_MS)).toHaveLength(0);
  });
});
