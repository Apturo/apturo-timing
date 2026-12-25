import type { UploaderWithKeys } from '@apturo-timing/ledger-client';
import { describe, expect, it } from 'vitest';
import { likelyFirst, missedText, needsLooking, statusHtml } from './status.js';

const esc = (s: unknown) => String(s).replace(/</g, '&lt;');
const status = (over: object = {}) => ({ checkedInAt: new Date().toISOString(), online: true, deviceConnected: true, clockOffsetMs: 0, queued: 0, software: null, missed: [], missedCleared: null, ...over });
const up = (name: string, over: object = {}) => ({
  id: name, name, kind: 'timer', description: null, device: null, createdAt: '', admins: [], canManage: false, lastImpulseAt: null, organisations: [], status: null, keys: [], ...over,
}) as UploaderWithKeys;
const gap = [{ from: 5, to: 7, noticedAt: new Date().toISOString() }];

describe('needsLooking', () => {
  it('is for yours that can\'t reach their device or missed impulses, not ones switched off', () => {
    const mine = { canManage: true, admins: [{ id: 'me', name: 'Me' }] };
    expect(needsLooking(up('a', { ...mine, status: status({ deviceConnected: false }) }), 'me')).toBe(true);
    expect(needsLooking(up('a', { ...mine, status: status({ missed: gap }) }), null)).toBe(true);
    expect(needsLooking(up('a', { ...mine, status: status({ online: false, deviceConnected: false }) }), 'me')).toBe(false);
    expect(needsLooking(up('a', { ...mine }), 'me')).toBe(false);
    expect(needsLooking(up('a', { canManage: true, status: status({ missed: gap }) }), 'me')).toBe(false);
  });
});

describe('likelyFirst', () => {
  it('puts yours before others, by the app\'s own idea of yours, and leaves out keyed-in times', () => {
    const list = [up('Busy', { status: status() }), up('Zed', { canManage: true }), up('Aroha'), up('Manual', { kind: 'manual' })];
    expect(likelyFirst(list, null, { mine: (u) => u.canManage }).map((u) => u.name)).toEqual(['Zed', 'Busy', 'Aroha']);
    expect(likelyFirst(list, { id: 'me' }, { chosen: ['Aroha'] }).map((u) => u.name)).toEqual(['Aroha', 'Busy', 'Zed']);
  });
});

describe('words', () => {
  it('offers Clear only to people who can use it, and escapes names', () => {
    expect(missedText(up('a', { status: status({ missed: gap }) }), esc, true)).not.toContain('Clear');
    expect(missedText(up('a', { canManage: true, status: status({ missed: gap }) }), esc, true)).toContain('Clear');
    expect(statusHtml(up('a', { status: status() }), esc, { uploaderId: 'a', eventName: '<b>' })).toContain('live on &lt;b>');
  });
});
