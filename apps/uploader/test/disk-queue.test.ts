import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DiskQueue } from '../src/disk-queue.js';

let dir: string;
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'queue-')); });
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

describe('DiskQueue', () => {
  it('keeps order and survives a restart', async () => {
    const q = await DiskQueue.open<number>(dir);
    for (const n of [1, 2, 3, 4]) await q.append(n);
    expect(q.peek(2)).toEqual([1, 2]);
    await q.ack(2);
    await q.close();
    const again = await DiskQueue.open<number>(dir);
    expect(again.peek(10)).toEqual([3, 4]);
    expect(again.delivered).toBe(2);
    await again.close();
  });

  it('drops a half-written last line from a crash', async () => {
    await fs.writeFile(path.join(dir, 'journal.jsonl'), '1\n2\n{"bro');
    const q = await DiskQueue.open<number>(dir);
    expect(q.peek(10)).toEqual([1, 2]);
    await q.append(3);
    await q.close();
    expect(await fs.readFile(path.join(dir, 'journal.jsonl'), 'utf8')).toBe('1\n2\n3\n');
  });

  it('starts a fresh journal once everything is delivered', async () => {
    const q = await DiskQueue.open<number>(dir, { compactAfter: 3 });
    for (const n of [1, 2, 3]) await q.append(n);
    await q.ack(3);
    expect(await fs.readFile(path.join(dir, 'journal.jsonl'), 'utf8')).toBe('');
    await q.append(4);
    await q.close();
    const again = await DiskQueue.open<number>(dir);
    expect(again.peek(10)).toEqual([4]);
    await again.close();
  });

  it('clamps a cursor left past the end by a crash during compaction', async () => {
    await fs.writeFile(path.join(dir, 'journal.jsonl'), '7\n');
    await fs.writeFile(path.join(dir, 'cursor.json'), '{"acked":5000}');
    const q = await DiskQueue.open<number>(dir);
    expect(q.size).toBe(0);
    await q.close();
  });

  it('wakes a waiting reader when something is added', async () => {
    const q = await DiskQueue.open<number>(dir);
    const t0 = Date.now();
    const waiting = q.waitForEntries(5000);
    setTimeout(() => void q.append(1), 50);
    await waiting;
    expect(Date.now() - t0).toBeLessThan(1000);
    await q.close();
  });

  it('counts what is waiting without opening the queue', async () => {
    expect(await DiskQueue.waiting(dir)).toBe(0);
    const q = await DiskQueue.open<number>(dir);
    for (const n of [1, 2, 3]) await q.append(n);
    await q.ack(1);
    expect(await DiskQueue.waiting(dir)).toBe(2);
    await q.close();
  });
});
