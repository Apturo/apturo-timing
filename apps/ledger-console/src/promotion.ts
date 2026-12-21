/**
 * The quiet link to Apturo on Apturo's hosted ledger (see ledger-client's promotion.ts).
 * Turned on by the hosted console's own site.json, which answers even while the ledger
 * sleeps, or by the ledger's /v1/info (PROMOTION=apturo). Anything else: nothing shown.
 */
import { APTURO, apturoLink, apturoMarkSvg } from '@apturo-timing/ledger-client';

let on = false;

async function json(path: string): Promise<{ promotion?: unknown } | null> {
  try {
    const r = await fetch(`${location.origin}${path}`, { cache: 'no-cache' });
    if (!r.ok || !(r.headers.get('content-type') ?? '').includes('json')) return null;
    return (await r.json()) as { promotion?: unknown };
  } catch {
    return null;
  }
}

/** Resolves once it's known whether to show the link (quickly: site.json first). */
export const promotionReady: Promise<void> = (async () => {
  if ((await json('/site.json'))?.promotion === 'apturo') { on = true; return; }
  if ((await json('/v1/info'))?.promotion === 'apturo') on = true;
})();

/** The sidebar's line under your name (from the design): "Free timing from Apturo", or '' when off. */
export function promoNavHtml(): string {
  if (!on) return '';
  return `<a class="m-0 text-xs text-subtle no-underline hover:text-muted" href="${apturoLink('console', 'nav')}" target="_blank" rel="noopener" title="${APTURO.line}">Free timing from <span class="font-semibold text-muted">Apturo</span></a>`;
}

/**
 * A link to Apturo, or '' when off. `spot` says where it was shown (for Apturo's counts).
 * line: one small line, for the foot of a page. card: with a second line, for the Starting screen.
 */
export function promoHtml(spot: string, kind: 'line' | 'card' = 'line'): string {
  if (!on) return '';
  const href = apturoLink('console', spot);
  const [lead, rest] = APTURO.line.split(/,\s*/, 2);
  if (kind === 'card') {
    return `<a class="promo card" href="${href}" target="_blank" rel="noopener">${apturoMarkSvg(28)}<span><b>${lead!.replace('Apturo', '<span class="brand">Apturo</span>')}</b><br>${rest ? rest[0]!.toUpperCase() + rest.slice(1) + '. ' : ''}${APTURO.more}</span></a>`;
  }
  return `<p class="promo line"><a href="${href}" target="_blank" rel="noopener">${apturoMarkSvg(14)}<span>${lead!.replace('Apturo', '<b class="brand">Apturo</b>')}${rest ? `, ${rest}` : ''}</span></a></p>`;
}
