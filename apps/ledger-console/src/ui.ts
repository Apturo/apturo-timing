/**
 * Small pieces of the new design shared by its pages: status tags, section icons. Status is
 * never colour alone: every coloured tag says what it means in words.
 */
import type { UploaderWithKeys } from '@apturo-timing/ledger-client';
import type { LiveUploader } from '@apturo-timing/race-sheet';

export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const svg = (d: string, size = 18) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
export const ICON = {
  events: svg('<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><path d="M4 22v-7"/>'),
  sites: svg('<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>'),
  uploaders: svg('<circle cx="12" cy="14" r="8"/><path d="M12 14v-4M10 2h4"/>'),
  pulse: svg('<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>'),
  play: svg('<path d="M6 4l14 8-14 8z"/>'),
  plus: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  done: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0 text-success" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/></svg>',
  todo: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" class="shrink-0 text-line-strong" aria-hidden="true"><circle cx="12" cy="12" r="9"/></svg>',
};

export const tag = (cls: string, text: string, dot = false) =>
  `<span class="tag ${cls}">${dot ? '<span class="size-1.5 rounded-full bg-current" aria-hidden="true"></span>' : ''}${text}</span>`;

/** "#5" or "#1–#12". */
export const range = (g: { from: number; to: number }) => (g.from === g.to ? `#${g.from}` : `#${g.from}–#${g.to}`);

/** Online / Offline / Never checked in, then Can't reach device and Missed #x–#y, then where it's live. */
export function statusTags(u: UploaderWithKeys, live?: LiveUploader | null): string {
  const s = u.status;
  const out = [
    !s ? tag('bg-track text-muted', 'Never checked in')
      : s.online ? tag('bg-success-soft text-success', 'Online', true) : tag('bg-track text-muted', 'Offline'),
  ];
  if (s?.online && s.deviceConnected === false) out.push(tag('bg-danger-soft text-danger', "Can't reach device"));
  for (const g of s?.missed ?? []) out.push(tag('bg-danger-soft text-danger', `Missed ${range(g)}`));
  if (live) out.push(tag('bg-coach-soft text-coach', `Live on ${esc(live.eventName)}`));
  return out.join('');
}
