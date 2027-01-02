#!/usr/bin/env node
/**
 * Used by the deploy workflow, around `cdk deploy`:
 *
 *   node infra/scripts/deploy-check.mjs wait-quiet https://ledger-staging.apturo.app
 *     Waits until no race is running there, so a deploy never restarts the ledger mid-race.
 *     A sleeping ledger has no race. Gives up (exit 1) after WAIT_MINUTES (default 300).
 *
 *   node infra/scripts/deploy-check.mjs smoke https://ledger-staging.apturo.app <release>
 *     Wakes the ledger and checks the new release is the one answering, the console loads,
 *     and /metrics isn't reachable from outside.
 *
 * Both work the same for the slalom app (https://slalom-staging.apturo.app), whose /v1/info
 * has the same activity; its smoke test also checks it can read its ledger.
 *
 *   node infra/scripts/deploy-check.mjs smoke-website https://timing-staging.apturo.app <release>
 *     Checks the website's files are the new release's and both pages load.
 *
 * Plain JavaScript with no dependencies, so it runs before anything is installed.
 */
import { pathToFileURL } from 'node:url';
import { RULES } from '../lambda/sleep-rules.mjs';

/** Requests from here never count as someone using the ledger. */
const BACKGROUND = { 'x-apturo-background': '1' };

/**
 * Why this activity (from /v1/info) means a race is on, or null. A race is a live set with
 * something happening: the same rule that keeps the sleeper from stopping the ledger.
 */
export function raceOn(activity, rules = RULES) {
  if (!activity || !(activity.liveSets > 0)) return null;
  const up = activity.upSeconds ?? 0;
  const idle = Math.min(activity.sinceImpulseSeconds ?? up, activity.sincePersonSeconds ?? up);
  if (idle >= rules.liveSetIdleMinutes * 60) return null;
  return `${activity.liveSets} live set${activity.liveSets === 1 ? '' : 's'}, last used ${Math.round(idle / 60)} min ago`;
}

/** /v1/info, or null when the ledger isn't answering (asleep or starting). */
export async function info(base, f = fetch) {
  try {
    const r = await f(`${base}/v1/info`, { headers: BACKGROUND, signal: AbortSignal.timeout(15_000) });
    if (!r.ok || !(r.headers.get('content-type') ?? '').includes('json')) return null;
    return await r.json();
  } catch {
    return null;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function waitQuiet(base, { f = fetch, log = console.log, everyMs = 5 * 60_000, maxMs = 300 * 60_000 } = {}) {
  const until = Date.now() + maxMs;
  for (;;) {
    const i = await info(base, f);
    const why = i ? raceOn(i.activity) : null;
    if (!why) {
      log(i ? 'No race running: deploying.' : 'The ledger is asleep, so no race is running: deploying.');
      return true;
    }
    if (Date.now() + everyMs > until) {
      log(`A race is still running (${why}). Not deploying; run the workflow again later.`);
      return false;
    }
    log(`A race is running (${why}). Waiting ${Math.round(everyMs / 60_000)} min before checking again.`);
    await sleep(everyMs);
  }
}

export async function smoke(base, release, { f = fetch, log = console.log, pollMs = 5000, maxMs = 6 * 60_000 } = {}) {
  const problems = [];
  const wake = await f(`${base}/v1/wake`, { method: 'POST', headers: BACKGROUND }).catch((e) => ({ ok: false, status: e.message }));
  if (!wake.ok) problems.push(`POST /v1/wake answered ${wake.status}`);
  const until = Date.now() + maxMs;
  let i = null;
  // The slalom app wakes its ledger when it finds it asleep, so give that time too.
  const ready = (x) => x?.release === release && (x.app !== 'slalom' || x.ledger?.canRead === true);
  while (Date.now() < until) {
    i = await info(base, f);
    if (ready(i)) break;
    await sleep(pollMs);
  }
  if (i?.release !== release) problems.push(`release ${release} isn't answering (last seen: ${i ? i.release ?? 'none' : 'no answer'})`);
  else log(`Release ${release} is running (${i.siteName ?? i.app}, ${i.mode} mode).`);
  if (i?.app === 'slalom' && i.ledger?.canRead !== true) problems.push(`the slalom app can't read its ledger: ${i.ledger?.problem ?? 'no answer'}`);
  const health = await f(`${base}/health`).then((r) => r.json()).catch(() => null);
  if (health?.ok !== true) problems.push('/health isn\'t ok');
  const page = await f(`${base}/`).catch(() => null);
  const html = page?.ok ? await page.text() : '';
  if (!/<html/i.test(html)) problems.push(`the page didn't load (${page?.status ?? 'no answer'})`);
  const metrics = await f(`${base}/metrics`).catch(() => null);
  if (metrics?.ok) problems.push('/metrics is reachable from outside');
  for (const p of problems) log(`Problem: ${p}`);
  if (!problems.length) log('Smoke test passed.');
  return problems.length === 0;
}

export async function smokeWebsite(base, release, { f = fetch, log = console.log, pollMs = 5000, maxMs = 6 * 60_000 } = {}) {
  const text = (path) => f(`${base}${path}`, { signal: AbortSignal.timeout(15_000) }).then((r) => (r.ok ? r.text() : ''), () => '');
  const problems = [];
  // A new address can take a few minutes to be known everywhere.
  const until = Date.now() + maxMs;
  let seen = '';
  while ((seen = (await text('/release.txt')).trim()) !== release && Date.now() < until) await sleep(pollMs);
  if (seen !== release) problems.push(`release ${release} isn't there (last seen: ${seen.slice(0, 40) || 'no answer'})`);
  for (const path of ['/', '/race-sheet.html', '/slalom.html', '/setup.html']) if (!(await text(path)).includes('Apturo')) problems.push(`${path} didn't load`);
  for (const p of problems) log(`Problem: ${p}`);
  if (!problems.length) log(`Release ${release} is there. Smoke test passed.`);
  return problems.length === 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, base, release] = process.argv.slice(2);
  const url = (base ?? '').replace(/\/+$/, '');
  let ok;
  if (cmd === 'wait-quiet' && url) ok = await waitQuiet(url, { maxMs: Number(process.env.WAIT_MINUTES ?? 300) * 60_000 });
  else if (cmd === 'smoke' && url && release) ok = await smoke(url, release);
  else if (cmd === 'smoke-website' && url && release) ok = await smokeWebsite(url, release);
  else {
    console.error('Usage: deploy-check.mjs wait-quiet <url> | smoke <url> <release> | smoke-website <url> <release>');
    ok = false;
  }
  process.exit(ok ? 0 : 1);
}
