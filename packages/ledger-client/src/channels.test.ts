import { expect, it } from 'vitest';
import { looksMistyped, typedChannel } from './channels.js';

it('reads a typed channel, with a letter O as a zero', () => {
  expect(['CO', 'co', ' c0 ', '0', '3', 'C1O', 'C12', 'TEST', 'FOO', 'COM1', 'C_O'].map(typedChannel)).toEqual(['C0', 'C0', 'C0', 'C0', 'C3', 'C10', 'C12', 'TEST', 'FOO', 'COM1', 'C_O']);
  expect(['CO', 'C0', 'FOO', 'C1O'].map(looksMistyped)).toEqual([true, false, false, true]);
});
