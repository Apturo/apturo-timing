/**
 * Drives the real app (Electron) through set-up against a network-mode test
 * ledger and the Timy simulator, then checks the things that matter most:
 * impulses arrive, a crashed uploader comes back, and it starts again by
 * itself next time.
 */
import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LedgerClient } from '@apturo-timing/ledger-client';
import { startTestLedger, type TestLedger } from '@apturo-timing/ledger/testing';
import { NO_FAULTS, TimySimulator } from '@apturo-timing/simulators';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { _electron } = require('playwright-core') as typeof import('playwright-core');
const electronPath = require('electron') as unknown as string;
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'a'.repeat(32);

// Needs a screen; skip on a Linux machine without one.
const canRun = process.platform !== 'linux' || !!process.env.DISPLAY;

let ledger: TestLedger;
let sim: TimySimulator;
let simPort: number;
let home: string;
let app: ElectronApplication | null = null;
const op = () => new LedgerClient({ baseUrl: ledger.url, token: TOKEN });

const until = async (cond: () => Promise<boolean> | boolean, ms = 20_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await cond()) return; await new Promise((r) => setTimeout(r, 150)); }
  throw new Error('timed out waiting');
};

async function launch(): Promise<Page> {
  app = await _electron.launch({
    executablePath: electronPath,
    // Linux CI runners can't use Chromium's sandbox.
    args: process.env.CI && process.platform === 'linux' ? ['--no-sandbox', appDir] : [appDir],
    env: {
      ...process.env,
      APTURO_UPLOADER_HOME: home,
      APTURO_UPLOADER_NO_CONFIRM: '1',
      APTURO_UPLOADER_CHECKIN_SECONDS: '2',
      APTURO_UPLOADER_TEST: '1',
    },
  });
  return app.firstWindow();
}

async function impulsesFor(name: string): Promise<{ deviceTime: string; channel: string; flags: string[] }[]> {
  const ups = await op().listUploaders();
  const u = ups.find((x) => x.name === name);
  return u ? (await op().listImpulses({ uploaderId: u.id, limit: 1000 })).impulses : [];
}

beforeAll(async () => {
  if (!canRun) return;
  ledger = await startTestLedger({ LEDGER_MODE: 'network', PUBLIC_URL: 'http://localhost:3999', LEDGER_ADMIN_TOKEN: TOKEN });
  sim = new TimySimulator({ ticks: true, faults: NO_FAULTS, seed: 3 });
  simPort = await sim.start();
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'apturo-uploader-app-'));
});

afterAll(async () => {
  await app?.close().catch(() => {});
  await sim?.stop();
  await ledger?.close();
  if (home) await fs.rm(home, { recursive: true, force: true });
});

it.skipIf(!canRun)('sets up a Timy with the wizard, pairs, uploads, survives a crash and starts again', async () => {
  let page = await launch();
  await page.waitForSelector('text=Connect your Timy');

  // 1. Timy: network adapter, check, fire a channel.
  await page.click('[data-act=conn][data-v=network]');
  await page.fill('#tcp', `127.0.0.1:${simPort}`);
  await page.click('[data-act=check]');
  await page.waitForSelector('text=Timy found');
  const first = sim.fire(0);
  await page.waitForSelector('text=Impulses arriving');
  await page.click('#timynext');
  await page.fill('#name', 'Start box');
  await page.click('[data-act=namenext]');

  // 2. Ledger: a wrong address first, then the right one.
  await page.click('[data-act=kind][data-v=network]');
  await page.fill('#laddr', '127.0.0.1:9');
  await page.click('[data-act=lcheck]');
  await page.waitForSelector('#lcheck .status.bad');
  await page.fill('#laddr', ledger.url);
  await page.click('[data-act=lcheck]');
  await page.waitForSelector('#lcheck .status.ok, #lcheck .status.warn');
  expect(await page.textContent('#lcheck')).toContain('sign-in needed');
  await page.click('[data-act=ledgernext]');

  // 3. Connect: type the pairing code in, as someone in the console would.
  const code = (await (await page.waitForSelector('.code')).textContent())!.trim();
  expect(code).toMatch(/^[A-Z0-9]{3}-[A-Z0-9]{3,4}$/);
  // Copy code puts it on the clipboard, as shown.
  await page.click('[data-act=copypair]');
  await page.waitForSelector(`text=Copied ${code}`);
  expect(await app!.evaluate(({ clipboard }) => clipboard.readText())).toBe(code);
  // Open the console opens the Uploaders page with the code filled in (caught here, not opened).
  await app!.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as { opened?: string[] }).opened = opened;
    shell.openExternal = async (url: string) => { opened.push(url); };
  });
  await page.click('[data-act=openpair]');
  await expect.poll(() => app!.evaluate(() => (globalThis as { opened?: string[] }).opened)).toEqual([`${ledger.url}/#/pair/${code}`]);
  const up = await op().claimPairing({ code });
  expect(up.name).toBe('Start box');
  await page.waitForSelector('text=Connected as');
  await page.click('#connectnext');
  await page.waitForSelector('text=All set');
  // Apturo's quiet link, opening in the browser.
  expect(await page.getAttribute('p.promo a', 'href')).toBe('https://apturo.app/?utm_source=apturo-timing&utm_medium=uploader&utm_content=all-set');
  await page.click('[data-act=finish]');
  await page.waitForSelector('.card .dot.green');

  // The impulse fired while checking the Timy was kept and uploaded.
  await until(async () => (await impulsesFor('Start box')).some((i) => i.deviceTime === first.time));
  const second = sim.fire(5);
  await until(async () => (await impulsesFor('Start box')).some((i) => i.deviceTime === second.time));

  // The live view: an impulse appears as the Timy sends it, then shows it's in the ledger.
  await page.click('nav >> text=Live');
  await page.waitForSelector('#livestrip >> text=connected');
  const live = sim.fire(4);
  await page.waitForSelector(`#feedrows tr:has-text("${live.time}") >> text=in the ledger`);
  // The Test button sends a TEST impulse all the way to the ledger.
  await page.click('#sendtest');
  await page.waitForSelector('#testmsg >> text=It reached the ledger');
  await page.waitForSelector('#feedrows tr.test >> text=in the ledger');
  await until(async () => (await impulsesFor('Start box')).some((i) => i.channel === 'TEST'));

  // The simulator (from Settings): buttons C0 to C3 send real impulses, flagged simulated.
  await page.click('nav >> text=Settings');
  await page.click('[data-act=simulator]');
  await page.waitForSelector('button.sim:not([disabled])');
  expect(await page.$$eval('button.sim b', (bs) => bs.map((b) => b.textContent))).toEqual(['C0', 'C1', 'C2', 'C3']);
  await page.click('button.sim[data-ch=C2]');
  await page.waitForSelector('#feedrows tr:has-text("C2") >> text=in the ledger');
  await until(async () => (await impulsesFor('Start box')).some((i) => i.channel === 'C2' && i.flags.includes('simulated')));
  // Change the buttons: a Finish button on C7, fired with its number key.
  await page.click('[data-sim=edit]');
  await page.click('[data-sim=add]');
  await page.fill('.simrow[data-i="4"] [data-f=channel]', 'C7');
  await page.fill('.simrow[data-i="4"] [data-f=label]', 'Finish');
  await page.click('[data-sim=save]');
  await page.waitForSelector('button.sim[data-ch=C7] >> text=Finish');
  await page.keyboard.press('5');
  await until(async () => (await impulsesFor('Start box')).some((i) => i.channel === 'C7' && i.flags.includes('simulated')));
  // A bad channel isn't saved.
  await page.click('[data-sim=edit]');
  await page.fill('.simrow[data-i="0"] [data-f=channel]', 'C 0');
  await page.click('[data-sim=save]');
  await page.waitForSelector('text=can\'t be a channel');
  await page.click('[data-sim=cancel]');
  const saved = JSON.parse(await fs.readFile(path.join(home, 'settings.json'), 'utf8')) as { uploaders: { simButtons: unknown[] }[] };
  expect(saved.uploaders[0]!.simButtons).toHaveLength(5);
  await page.click('nav >> text=Settings');

  // Kill the background uploader: it comes back by itself, and nothing is lost.
  const settings = JSON.parse(await fs.readFile(path.join(home, 'settings.json'), 'utf8')) as { uploaders: { id: string }[] };
  const id = settings.uploaders[0]!.id;
  const pid = await app!.evaluate((_e, uid) => (globalThis as unknown as { apturoTest: { pidOf(i: string): number } }).apturoTest.pidOf(uid), id);
  expect(pid).toBeGreaterThan(0);
  process.kill(pid, 'SIGKILL');
  await page.waitForSelector('text=Restarting after a problem');
  await page.waitForSelector('.card .dot.green', { timeout: 20_000 });
  const third = sim.fire(1);
  await until(async () => (await impulsesFor('Start box')).some((i) => i.deviceTime === third.time));
  await page.click('nav >> text=Log');
  await page.waitForSelector('text=stopped unexpectedly');
  // New lines appear as they're written.
  await page.evaluate((uid) => (window as unknown as { apturo: { sendTest(i: string): Promise<string> } }).apturo.sendTest(uid), id);
  await page.waitForSelector('#logtext >> text=Test impulse reached the ledger');

  // Quit and start again: it picks up where it was, without the wizard.
  await app!.close();
  app = null;
  page = await launch();
  await page.waitForSelector('text=Settings');
  await page.waitForSelector('.card .dot.green');
  const fourth = sim.fire(2);
  await until(async () => (await impulsesFor('Start box')).some((i) => i.deviceTime === fourth.time));
  expect((await impulsesFor('Start box')).filter((i) => i.channel !== 'TEST').length).toBe(7);
  expect((await impulsesFor('Start box')).filter((i) => i.channel === 'TEST').length).toBe(2);
}, 120_000);
