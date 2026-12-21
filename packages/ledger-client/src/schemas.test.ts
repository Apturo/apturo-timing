import { describe, expect, it } from 'vitest';
import { ImpulseInput, PostImpulsesRequest } from './schemas.js';

const ok = { id: '0b8f6a1e-6c1f-4a8a-9b7e-2d4c1f0a9e11', channel: 'C0', deviceTime: '17:05:07.6410' };

describe('ImpulseInput', () => {
  it('accepts a minimal impulse and defaults flags', () => {
    expect(ImpulseInput.parse(ok).flags).toEqual([]);
  });
  it('rejects a bad time, channel or flag', () => {
    expect(ImpulseInput.safeParse({ ...ok, deviceTime: '25:00:00' }).success).toBe(false);
    expect(ImpulseInput.safeParse({ ...ok, channel: 'C 0' }).success).toBe(false);
    expect(ImpulseInput.safeParse({ ...ok, flags: ['Manual'] }).success).toBe(false);
    expect(ImpulseInput.safeParse({ ...ok, id: 'not-a-uuid' }).success).toBe(false);
  });
  it('limits batch size', () => {
    expect(PostImpulsesRequest.safeParse({ impulses: [] }).success).toBe(false);
    expect(PostImpulsesRequest.safeParse({ impulses: Array(501).fill(ok) }).success).toBe(false);
  });
});
