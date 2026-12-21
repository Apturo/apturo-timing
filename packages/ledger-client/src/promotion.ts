/**
 * Apturo hosts a free ledger, and in return its screens carry a small, quiet
 * link to Apturo's coaching marketplace. Off unless turned on (PROMOTION=apturo
 * on the ledger; the hosted console's site.json), so self-hosted copies show none.
 * Never on a working screen during a race, never in copied data, and no trackers:
 * the mark is drawn inline and the link only carries UTM tags.
 */
export const PROMOTIONS = ['none', 'apturo'] as const;
export type Promotion = (typeof PROMOTIONS)[number];

export const APTURO = {
  name: 'Apturo',
  /** One line, for footers and emails. */
  line: 'Free timing from Apturo, the coaching marketplace for every sport',
  /** A second line, where there's room (the "Starting" screen). */
  more: 'Players find a coach for the exact skill they\'re working on.',
  url: 'https://apturo.app/',
} as const;

/**
 * The link to Apturo, tagged with where it was shown, e.g. apturoLink('console', 'starting').
 * Sport-specific products add their sport later (https://apturo.app/?sport=slalom-kayaking).
 */
export function apturoLink(medium: string, content?: string, sport?: string): string {
  const u = new URL(APTURO.url);
  if (sport) u.searchParams.set('sport', sport);
  u.searchParams.set('utm_source', 'apturo-timing');
  u.searchParams.set('utm_medium', medium);
  if (content) u.searchParams.set('utm_content', content);
  return u.toString();
}

/** Apturo's mark (from apturo.app/logo), in one colour: it takes the text colour around it. */
export function apturoMarkSvg(size = 16): string {
  return `<svg class="apturo-mark" xmlns="http://www.w3.org/2000/svg" viewBox="-110 -110 220 220" width="${size}" height="${size}" aria-hidden="true" focusable="false"><g fill="currentColor">`
    + '<path d="M 0 -100 A 100 100 0 0 1 86.6 -50 L 32.9 -19 Z"/><path d="M 86.6 50 A 100 100 0 0 1 0 100 L 0 38 Z"/>'
    + '<path d="M 0 100 A 100 100 0 0 1 -86.6 50 L -32.9 19 Z"/><path d="M -86.6 50 A 100 100 0 0 1 -86.6 -50 L -32.9 -19 Z"/>'
    + '<path d="M -86.6 -50 A 100 100 0 0 1 0 -100 L 0 -38 Z"/><path d="M 86.6 -50 A 100 100 0 0 1 86.6 50 L 32.9 19 Z"/>'
    + '<circle cx="0" cy="0" r="15"/></g></svg>';
}
