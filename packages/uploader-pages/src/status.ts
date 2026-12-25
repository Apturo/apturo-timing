/** How uploaders are described, in words and tags: shared by every page that shows one. */
import { clockWords, type Fired, type LedgerClient, type UploaderWithKeys } from '@apturo-timing/ledger-client';

/** An event an uploader's times are going to right now. */
export interface LiveOn { uploaderId: string; eventName: string; lead?: string | null }

/** "4 s ago", "2 min ago", "3 h ago", or a date. */
export function ago(iso: string | null): string {
  if (!iso) return 'never';
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return `${Math.round(s)} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Sent an impulse within `ms`. */
export const recentlyActive = (u: { lastImpulseAt: string | null }, ms = 120_000) => !!u.lastImpulseAt && Date.now() - Date.parse(u.lastImpulseAt) < ms;

/** Checked in within the last 90 seconds (or, for an uploader too old to check in, fired in the last two minutes). */
export const isOnline = (u: UploaderWithKeys) => (u.status ? u.status.online : recentlyActive(u));

/** How a device's clock compares with real time (the ledger's clock), or null if unknown. */
export function clockText(u: UploaderWithKeys): string | null {
  const ms = u.status?.clockOffsetMs;
  return ms === null || ms === undefined ? null : clockWords(ms);
}

/**
 * "#5" or "#1–#12", each gap with when it was noticed: impulses the device fired that its uploader
 * never received. With `clear`, people who look after the uploader get a Clear button for old ones.
 */
export function missedText(u: UploaderWithKeys, esc: (s: unknown) => string, clear = false): string | null {
  const m = u.status?.missed ?? [];
  if (!m.length) return null;
  return m.map((g) => `${g.from === g.to ? `#${g.from}` : `#${g.from}–#${g.to}`} <span class="q">(${esc(ago(g.noticedAt))})</span>`).join(', ')
    + (clear ? clearMissedBtn(u, esc) : '');
}

/** Stops showing the gaps noticed so far (old ones nobody needs); gaps noticed later still show. */
export function clearMissedBtn(u: UploaderWithKeys, esc: (s: unknown) => string, cls = 'linkish'): string {
  return u.canManage && u.status?.missed.length
    ? ` <button type="button" class="${cls}" data-pl="clearmissed" data-id="${esc(u.id)}" title="Stop showing these. Any gaps noticed from now on still show.">Clear</button>`
    : '';
}

/** "online", "online, can't reach its device", "offline since …", "never checked in", then the last impulse and where it's live. */
export function statusHtml(u: UploaderWithKeys, esc: (s: unknown) => string, liveOn?: LiveOn | null, clear = false): string {
  const s = u.status;
  const head = !s
    ? recentlyActive(u) ? '<span class="pill ok">active</span>' : '<span class="q">never checked in</span>'
    : s.online
      ? `<span class="pill ok">online</span>${s.deviceConnected === false ? ' <b class="warnt">can\'t reach its device</b>' : ''}`
      : `<span class="pill off">offline</span> <span class="q">since ${esc(ago(s.checkedInAt))}</span>`;
  const missed = missedText(u, esc, clear);
  return `${head} <span class="q">· last impulse ${esc(ago(u.lastImpulseAt))}</span>${missed ? ` · <b class="warnt">missed impulses</b> ${missed}` : ''}${liveOn ? ` · <b>live on ${esc(liveOn.eventName)}${liveOn.lead ? ` (${esc(liveOn.lead)})` : ''}</b>` : ''}`;
}

/**
 * Fire to identify: calls onFire for every impulse from any uploader (which
 * one and which channel, never the time) until the returned stop is called
 * or keepGoing() says no.
 */
export function watchFired(ledger: LedgerClient, onFire: (f: Fired) => void, keepGoing: () => boolean = () => true): () => void {
  let stopped = false;
  const going = () => !stopped && keepGoing();
  void (async () => {
    let after: string | undefined;
    while (going() && after === undefined) {
      try { after = (await ledger.fired()).lastSeq; } catch { await new Promise((r) => setTimeout(r, 2000)); }
    }
    while (going()) {
      await new Promise((r) => setTimeout(r, 1000));
      if (!going()) break;
      try {
        const r = await ledger.fired(after);
        after = r.lastSeq;
        if (going()) r.fired.forEach(onFire);
      } catch { /* try again in a second */ }
    }
  })();
  return () => { stopped = true; };
}

/**
 * Uploaders in the order people are most likely to want them: already chosen,
 * used at this site, yours, your organisations', fired in the last day, then
 * the rest by name.
 */
export function likelyFirst(list: UploaderWithKeys[], me: { id: string } | null, opts: { chosen?: string[]; site?: string[]; orgs?: string[]; mine?: (u: UploaderWithKeys) => boolean } = {}): UploaderWithKeys[] {
  const score = (u: UploaderWithKeys) =>
    (opts.chosen?.includes(u.id) ? 0 : opts.site?.includes(u.id) ? 1 : (opts.mine ? opts.mine(u) : me && u.admins.some((a) => a.id === me.id)) ? 2
      : u.organisations.some((o) => opts.orgs?.includes(o.id)) ? 3 : isOnline(u) || recentlyActive(u, 86_400_000) ? 4 : 5);
  return [...list].filter((u) => u.kind !== 'manual').sort((a, b) => score(a) - score(b) || a.name.localeCompare(b.name));
}

/** "1 column", "4 columns". */
export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * An uploader of yours (you're one of its admins; anyone's in local mode) that needs looking at: online but can't reach its device, or
 * with impulses it never received (the last 12 hours). One that's simply switched off
 * between races isn't a problem.
 */
export const needsLooking = (u: UploaderWithKeys, meId: string | null) =>
  (meId ? u.admins.some((a) => a.id === meId) : u.canManage) && !!u.status && ((u.status.online && u.status.deviceConnected === false) || u.status.missed.length > 0);
