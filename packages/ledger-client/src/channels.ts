/**
 * A channel as someone typed it: "c0" or just "0" is C0, and a letter O among a C channel's digits
 * is a zero ("CO"), since devices number their channels and the two look alike.
 */
export function typedChannel(raw: string): string {
  const s = raw.trim().toUpperCase();
  return /^C?[O\d]+$/.test(s) ? `C${s.replace(/^C/, '').replaceAll('O', '0')}` : s;
}
/** Whether a saved channel was most likely typed with a letter O for a zero, so nothing ever arrives on it. */
export const looksMistyped = (channel: string): boolean => /O/.test(channel) && typedChannel(channel) !== channel;
