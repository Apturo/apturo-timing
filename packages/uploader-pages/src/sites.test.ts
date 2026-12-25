import { ConfigContent } from '@apturo-timing/race-sheet';
import { describe, expect, it } from 'vitest';
import { setupFromPoints } from './sites.js';

const A = '00000000-0000-4000-8000-00000000000a', B = '00000000-0000-4000-8000-00000000000b';

describe('setupFromPoints', () => {
  it('keeps a race\'s timing points in order, with each uploader once', () => {
    const s = setupFromPoints('Shed', [
      { name: 'Start', role: 'start', channels: [{ uploaderId: A, channel: 'C0' }, { uploaderId: A, channel: 'C1' }] },
      { name: 'Finish', role: 'finish', channels: [{ uploaderId: B, channel: 'C0' }, { uploaderId: A, channel: 'C5' }] },
    ]);
    expect(s.uploaderIds).toEqual([A, B]);
    expect(s.columns.map((c) => [c.name, c.role, c.channels.map((h) => h.channel).join()])).toEqual([['Start', 'start', 'C0,C1'], ['Finish', 'finish', 'C0,C5']]);
    expect(ConfigContent.parse(s).name).toBe('Shed');
  });
});
