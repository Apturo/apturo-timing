/**
 * Coming back to the same page after signing in. The ledger normally brings people straight back
 * to where they were, but someone who makes an account on the way comes back from an emailed link,
 * at the front page: this browser remembers where they were going (joining or entering a race).
 */
const KEY = 'slalom.signin-place';
const KEEP_MS = 86_400_000;

/** Off to the ledger to sign in, and back to this page afterwards. */
export function signInHere(): void {
  localStorage.setItem(KEY, JSON.stringify({ hash: location.hash, at: Date.now() }));
  location.href = `/auth/sign-in?next=${encodeURIComponent(location.pathname + location.hash)}`;
}

/** Signed in: go to the page they were on (within a day), if they've landed on the front page. Once only. */
export function returnToPlace(): void {
  try {
    const p = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { hash: string; at: number } | null;
    localStorage.removeItem(KEY);
    if (p?.hash && Date.now() - p.at < KEEP_MS && /^(#\/?)?$/.test(location.hash)) history.replaceState(null, '', location.pathname + p.hash);
  } catch { /* nothing remembered */ }
}
