/**
 * Apturo Uploader: the main process. Lives in the menu bar (macOS) or the
 * notification area (Windows), runs each uploader in its own background
 * process, and opens a window for set-up and settings.
 */
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  app, BrowserWindow, dialog, ipcMain, Menu, type MenuItemConstructorOptions, nativeImage, Notification,
  powerMonitor, powerSaveBlocker, shell, Tray, screen,
} from 'electron';
import { parseTimyAddress } from '@apturo-timing/uploader';
import { APTURO_PROMO, type AppView, type Bridge, type Health, isSimChannel, type LedgerKind, type ProblemCode, type UploaderSettings, type UploaderView } from '../shared/types.js';
import { checkLedger, ledgerUrlFrom, listPorts } from './checks.js';
import { worst } from './health.js';
import { statusIconPng } from './icons.js';
import { UploaderManager } from './manager.js';
import { TimyProbe } from './probe.js';
import { newUploader, SettingsStore, simButtons } from './settings-store.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PRODUCT = 'Apturo Uploader';
app.setName(PRODUCT);
// Windows only shows notifications from apps with an id (the installer's appId).
if (process.platform === 'win32') app.setAppUserModelId('app.apturo.uploader');
const dataDir = process.env.APTURO_UPLOADER_HOME ?? path.join(app.getPath('appData'), PRODUCT);
app.setPath('userData', dataDir);
const checkInSeconds = Number(process.env.APTURO_UPLOADER_CHECKIN_SECONDS ?? 30);
/** For automated tests: quit without asking. */
const noConfirm = process.env.APTURO_UPLOADER_NO_CONFIRM === '1';
const computerName = os.hostname().replace(/\.local$/, '').slice(0, 100) || 'Timy';
const PLATFORM_NAME: Partial<Record<NodeJS.Platform, string>> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };

if (!app.requestSingleInstanceLock()) {
  // Already running: the other copy shows its window instead.
  app.quit();
} else {
  void main();
}

async function main(): Promise<void> {
  await app.whenReady();
  if (process.platform === 'darwin') app.dock?.hide();
  Menu.setApplicationMenu(process.platform === 'darwin'
    ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }])
    : null);

  const store = await SettingsStore.open(dataDir);
  const manager = new UploaderManager({
    dataDir,
    enginePath: path.join(here, '../engine/engine.js'),
    software: `apturo-uploader-desktop ${app.getVersion()} (${PLATFORM_NAME[process.platform] ?? process.platform})`,
    checkInSeconds,
  });
  const probe = new TimyProbe();
  let probing: { id: string; resume: boolean } | null = null;
  let win: BrowserWindow | null = null;
  let tray: Tray | null = null;
  let blocker: number | null = null;
  let quitting = false;
  let shuttingDown = false;

  manager.log('app', `${PRODUCT} ${app.getVersion()} starting; data in ${dataDir}`);

  // ---- state -------------------------------------------------------------

  const views = (): UploaderView[] => store.current.uploaders.map((u) => manager.view(u));
  const view = (): AppView => {
    const uploaders = views();
    const live = uploaders.filter((u) => u.settings.ledgerUrl);
    return {
      settings: store.current,
      uploaders,
      health: live.length ? worst(live.map((u) => u.health)) : 'grey',
      platform: process.platform,
      version: app.getVersion(),
      dataDir,
      computerName,
      freeBytes: manager.freeBytes,
    };
  };

  async function updateFreeSpace(): Promise<void> {
    try {
      const st = await fs.statfs(dataDir);
      manager.freeBytes = st.bavail * st.bsize;
    } catch { manager.freeBytes = null; }
  }

  // ---- notifications -----------------------------------------------------

  const told = new Map<string, Set<ProblemCode>>();
  const missedSeen = new Map<string, number>();
  const NOTIFY: Partial<Record<ProblemCode, string>> = {
    timy: 'Can\'t reach the Timy',
    ledger: 'Can\'t reach the ledger',
    key: 'The ledger doesn\'t recognise this uploader',
    rejected: 'Impulses the ledger wouldn\'t accept',
    disk: 'Disk nearly full',
    restarting: 'The uploader stopped unexpectedly',
  };
  const BACK: Partial<Record<ProblemCode, string>> = { timy: 'Timy connected again', ledger: 'Ledger reachable again' };

  function notify(title: string, body: string): void {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title, body });
    n.on('click', () => showWindow('#/settings'));
    n.show();
  }

  function checkNotifications(vs: UploaderView[]): void {
    for (const v of vs) {
      const id = v.settings.id;
      const before = told.get(id) ?? new Set<ProblemCode>();
      const now = new Set(v.codes);
      for (const c of now) {
        if (!before.has(c) && NOTIFY[c]) {
          const text = v.problems[v.codes.indexOf(c)] ?? '';
          notify(`${v.settings.name}: ${NOTIFY[c]}`, c === 'ledger' && v.stats ? `${v.stats.queued} impulses waiting. They're kept safely and sent when it's back.` : text);
          manager.log(id, `${NOTIFY[c]}`);
        }
      }
      for (const c of before) {
        if (!now.has(c) && BACK[c] && v.run === 'running') {
          notify(`${v.settings.name}: ${BACK[c]}`, '');
          manager.log(id, BACK[c]!);
        }
      }
      told.set(id, now);
      const gaps = v.stats?.missed.length ?? 0;
      if (gaps > (missedSeen.get(id) ?? 0)) {
        notify(`${v.settings.name}: missed impulses`, v.problems[v.codes.indexOf('missed')] ?? '');
      }
      if (v.stats) missedSeen.set(id, gaps);
    }
  }

  // ---- tray --------------------------------------------------------------

  const iconCache = new Map<string, Electron.NativeImage>();
  const icon = (h: Health, small = false): Electron.NativeImage => {
    const key = `${h}${small}`;
    let img = iconCache.get(key);
    if (!img) {
      img = nativeImage.createFromBuffer(statusIconPng(h, small ? 24 : 32), { scaleFactor: 2 });
      iconCache.set(key, img);
    }
    return img;
  };
  let menuSignature = '';

  function updateTray(v: AppView): void {
    if (!tray) {
      tray = new Tray(icon(v.health));
      if (process.platform === 'win32') tray.on('click', () => tray?.popUpContextMenu());
    }
    tray.setImage(icon(v.health));
    const live = v.uploaders.filter((u) => u.settings.ledgerUrl);
    tray.setToolTip(live.length
      ? `${PRODUCT}\n${live.map((u) => `${u.settings.name}: ${u.summary}`).join('\n')}`
      : `${PRODUCT}: not set up yet`);

    const ledgers = [...new Set(live.map((u) => u.settings.ledgerUrl!))];
    // Each uploader's line opens its live view: the impulses as they arrive, and a Test button.
    const items: MenuItemConstructorOptions[] = live.map((u) => ({
      label: `${u.settings.name}: ${u.summary}`,
      icon: icon(u.health, true),
      click: () => showWindow(`#/live/${u.settings.id}`),
    }));
    if (!live.length) items.push({ label: 'Set up a Timy…', click: () => showWindow('#/wizard') });
    items.push({ type: 'separator' });
    if (live.length) items.push({ label: 'Live view and test…', click: () => showWindow('#/live') });
    if (ledgers.length === 1) items.push({ label: 'Open the console', click: () => void shell.openExternal(ledgers[0]!) });
    else if (ledgers.length > 1) {
      items.push({ label: 'Open the console', submenu: ledgers.map((l) => ({ label: l.replace(/^https?:\/\//, ''), click: () => void shell.openExternal(l) })) });
    }
    items.push(
      { label: 'Settings…', click: () => showWindow('#/settings') },
      { label: 'Add a Timy…', click: () => showWindow('#/wizard') },
      { label: 'View log', click: () => showWindow('#/log') },
      { type: 'separator' },
      { label: 'About Apturo…', click: () => void shell.openExternal(APTURO_PROMO.link('tray')) },
      { label: `Quit ${PRODUCT}`, click: () => app.quit() },
    );
    // Only rebuild when something changed, so an open menu isn't disturbed every second.
    const sig = JSON.stringify(items.map((i) => [i.label, i.type, (i.submenu as MenuItemConstructorOptions[] | undefined)?.length])) + v.uploaders.map((u) => u.health).join();
    if (sig !== menuSignature) {
      menuSignature = sig;
      tray.setContextMenu(Menu.buildFromTemplate(items));
    }
  }

  // ---- keep awake --------------------------------------------------------

  function updateKeepAwake(): void {
    const running = store.current.uploaders.some((u) => manager.isRunning(u.id));
    const want = store.current.keepAwake && running;
    if (want && blocker === null) {
      blocker = powerSaveBlocker.start('prevent-app-suspension');
      manager.log('app', 'Keeping this computer awake while uploading');
    } else if (!want && blocker !== null) {
      powerSaveBlocker.stop(blocker);
      blocker = null;
    }
  }

  // ---- start at login ----------------------------------------------------

  function applyLoginItem(): void {
    if (!app.isPackaged) return; // A development copy would register the bare Electron binary.
    app.setLoginItemSettings({ openAtLogin: store.current.startAtLogin, args: process.platform === 'win32' ? ['--hidden'] : [] });
  }

  // ---- refresh -----------------------------------------------------------

  let pending: NodeJS.Timeout | null = null;
  function refresh(): void {
    if (pending) return;
    pending = setTimeout(() => {
      pending = null;
      const v = view();
      updateTray(v);
      updateKeepAwake();
      checkNotifications(v.uploaders);
      win?.webContents.send('state', v);
    }, 150);
  }
  manager.on('changed', refresh);
  setInterval(refresh, 1000);
  setInterval(() => void updateFreeSpace(), 60_000);
  await updateFreeSpace();

  // ---- window ------------------------------------------------------------

  function showWindow(route: string): void {
    if (win) {
      void win.webContents.executeJavaScript(`location.hash = ${JSON.stringify(route)}`);
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      return;
    }
    if (process.platform === 'darwin') void app.dock?.show();
    // Tall enough for a wizard step and its result without scrolling, on screens that fit it.
    const height = Math.min(880, screen.getPrimaryDisplay().workAreaSize.height - 40);
    const w = new BrowserWindow({
      width: 780,
      height,
      minWidth: 600,
      minHeight: 520,
      title: PRODUCT,
      show: false,
      webPreferences: {
        preload: path.join(here, '../preload/preload.cjs'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    win = w;
    w.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//.test(url)) void shell.openExternal(url);
      return { action: 'deny' };
    });
    w.webContents.on('will-navigate', (e) => e.preventDefault());
    w.once('ready-to-show', () => { w.show(); w.focus(); });
    w.on('closed', () => {
      win = null;
      void stopProbe();
      if (process.platform === 'darwin') app.dock?.hide();
    });
    void w.loadFile(path.join(here, '../renderer/index.html'), { hash: route.replace(/^#/, '') });
  }

  // ---- what the window can ask for ---------------------------------------

  async function stopProbe(): Promise<void> {
    await probe.stop();
    const p = probing;
    probing = null;
    if (p?.resume) {
      const s = store.get(p.id);
      if (s) manager.start(s);
    }
  }

  const need = (id: unknown): UploaderSettings => {
    const s = typeof id === 'string' ? store.get(id) : undefined;
    if (!s) throw new Error('That uploader no longer exists.');
    return s;
  };
  const keyFile = (id: string) => path.join(manager.queueDir(id), 'key.json');

  const handlers: { [K in keyof Bridge]?: (...args: never[]) => unknown } = {
    state: () => view(),
    listPorts: () => listPorts(),

    probeStart: async (id: string, timy: string) => {
      const s = need(id);
      parseTimyAddress(String(timy));
      await stopProbe();
      const resume = manager.isRunning(id);
      if (resume) await manager.stop(id);
      probing = { id, resume };
      await probe.start(String(timy), manager.queueDir(s.id));
    },
    probeStop: () => stopProbe(),

    checkLedger: (kind: LedgerKind, address: string) =>
      checkLedger(kind, kind === 'apturo' ? store.current.apturoUrl : String(address)),

    createDraft: async () => {
      // Clear away earlier set-ups that were never finished and heard nothing.
      for (const d of store.current.uploaders.filter((u) => !u.ledgerUrl)) {
        if (probing?.id === d.id) continue;
        if ((await manager.waiting(d.id)) === 0) {
          await store.update((s) => { s.uploaders = s.uploaders.filter((u) => u.id !== d.id); });
          await fs.rm(manager.queueDir(d.id), { recursive: true, force: true });
        }
      }
      const taken = new Set(store.current.uploaders.map((u) => u.name));
      let name = store.current.uploaders.length ? `${computerName} Timy` : computerName;
      for (let i = 2; taken.has(name); i++) name = `${computerName} Timy ${i}`;
      const u = newUploader(name);
      await store.update((s) => { s.uploaders.push(u); });
      return u;
    },

    update: async (id: string, patch: Partial<UploaderSettings>) => {
      const s = need(id);
      const next = { ...s };
      if (typeof patch.name === 'string') {
        const name = patch.name.trim().slice(0, 100);
        if (!name) throw new Error('Give it a name.');
        next.name = name;
      }
      if (typeof patch.timy === 'string') { parseTimyAddress(patch.timy); next.timy = patch.timy; }
      if (typeof patch.timyInit === 'string') next.timyInit = patch.timyInit.slice(0, 500);
      if (typeof patch.syncClock === 'boolean') next.syncClock = patch.syncClock;
      if (patch.simButtons !== undefined) {
        if (!Array.isArray(patch.simButtons) || patch.simButtons.some((b) => !isSimChannel(String(b?.channel ?? '').trim()))) {
          throw new Error('Each button needs a channel: letters and digits, such as C0.');
        }
        next.simButtons = simButtons(patch.simButtons.map((b) => ({ channel: String(b.channel).trim(), label: String(b.label ?? '') })));
      }
      await store.update((st) => { Object.assign(st.uploaders.find((u) => u.id === id)!, next); });
      // The simulator's buttons are the window's business: no need to restart the uploader.
      const { simButtons: _a, ...was } = s;
      const { simButtons: _b, ...now } = next;
      if (manager.isRunning(id) && JSON.stringify(was) !== JSON.stringify(now)) await manager.restart(next);
      refresh();
    },

    connect: async (id: string, kind: LedgerKind, url: string) => {
      const s = need(id);
      const ledgerUrl = ledgerUrlFrom(String(url));
      if (!ledgerUrl) throw new Error('That isn\'t a ledger address.');
      if (!s.timy) throw new Error('Connect the Timy first.');
      if (probing?.id === id) await stopProbe();
      await manager.stop(id);
      if (s.ledgerUrl && s.ledgerUrl !== ledgerUrl) {
        // The key belongs to the old ledger.
        await fs.rm(keyFile(id), { force: true });
        manager.log(id, `Changed ledger from ${s.ledgerUrl} to ${ledgerUrl}`);
      }
      await store.update((st) => {
        const u = st.uploaders.find((x) => x.id === id)!;
        u.ledgerUrl = ledgerUrl;
        u.ledgerKind = kind === 'apturo' ? 'apturo' : 'network';
        u.paused = false;
      });
      manager.start(store.get(id)!);
      refresh();
    },

    setPaused: async (id: string, paused: boolean) => {
      need(id);
      await store.update((st) => { st.uploaders.find((u) => u.id === id)!.paused = !!paused; });
      if (paused) await manager.stop(id);
      else manager.start(store.get(id)!);
      manager.log(id, paused ? 'Paused' : 'Resumed');
      refresh();
    },

    forgetKey: async (id: string) => {
      const s = need(id);
      await manager.stop(id);
      await fs.rm(keyFile(id), { force: true });
      manager.log(id, 'Forgot the key; pairing again');
      manager.start(s);
      refresh();
    },

    remove: async (id: string) => {
      const s = need(id);
      if (probing?.id === id) await stopProbe();
      await manager.stop(id);
      // Never delete a queue: keep it aside, in case it still holds times.
      const dir = manager.queueDir(id);
      const waiting = await manager.waiting(id);
      if (waiting > 0) {
        const aside = path.join(dataDir, 'removed', `${new Date().toISOString().replace(/[:.]/g, '-')} ${s.name.replace(/[^\w -]/g, '')}`);
        await fs.mkdir(path.dirname(aside), { recursive: true });
        await fs.rename(dir, aside).catch(() => {});
        manager.log('app', `Removed "${s.name}"; its ${waiting} undelivered impulses are kept in ${aside}`);
      } else {
        await fs.rm(dir, { recursive: true, force: true });
        manager.log('app', `Removed "${s.name}"`);
      }
      await store.update((st) => { st.uploaders = st.uploaders.filter((u) => u.id !== id); });
      refresh();
    },

    setApp: async (patch: { startAtLogin?: boolean; keepAwake?: boolean; apturoUrl?: string }) => {
      if (typeof patch.apturoUrl === 'string' && !ledgerUrlFrom(patch.apturoUrl)) throw new Error('That isn\'t an address.');
      await store.update((s) => {
        if (typeof patch.startAtLogin === 'boolean') s.startAtLogin = patch.startAtLogin;
        if (typeof patch.keepAwake === 'boolean') s.keepAwake = patch.keepAwake;
        if (typeof patch.apturoUrl === 'string') s.apturoUrl = ledgerUrlFrom(patch.apturoUrl)!;
      });
      applyLoginItem();
      refresh();
    },

    log: (id: string | null) =>
      manager.logLines(typeof id === 'string' ? id : null, new Map(store.current.uploaders.map((u) => [u.id, u.name]))),
    feed: async (id: string) => manager.feed(String(id)),
    sendTest: async (id: string) => {
      const s = store.current.uploaders.find((u) => u.id === id);
      if (!s?.ledgerUrl) throw new Error('Finish setting it up first.');
      const testId = randomUUID();
      manager.sendTest(s.id, testId);
      return testId;
    },
    simulate: async (id: string, channel: string) => {
      const s = store.current.uploaders.find((u) => u.id === id);
      if (!s?.ledgerUrl) throw new Error('Finish setting it up first.');
      if (!isSimChannel(String(channel))) throw new Error('That isn\'t a channel.');
      const impulseId = randomUUID();
      manager.simulate(s.id, impulseId, String(channel));
      return impulseId;
    },
    openExternal: async (url: string) => {
      if (!/^https?:\/\//.test(String(url))) throw new Error('Only web addresses can be opened.');
      await shell.openExternal(String(url));
    },
    showDataFolder: async () => { await shell.openPath(dataDir); },
    closeWindow: () => { win?.close(); },
  };

  ipcMain.handle('apturo', async (e, method: string, ...args: unknown[]) => {
    if (!win || e.sender !== win.webContents) throw new Error('Not allowed');
    const fn = Object.hasOwn(handlers, method) ? handlers[method as keyof Bridge] : undefined;
    if (!fn) throw new Error(`Unknown request ${method}`);
    return (fn as (...a: unknown[]) => unknown)(...args);
  });
  probe.on('event', (ev) => win?.webContents.send('probe', ev));
  manager.on('feed', (id, e) => win?.webContents.send('feed', id, e));
  manager.on('log', (id, line) => {
    if (!win) return;
    const name = id === 'app' ? null : store.current.uploaders.find((u) => u.id === id)?.name ?? id.slice(0, 8);
    win.webContents.send('log', { id, line, labelled: name === null ? line : `${line.slice(0, 23)} [${name}] ${line.slice(24)}` });
  });

  // ---- quitting ----------------------------------------------------------

  powerMonitor.on('shutdown', () => { shuttingDown = true; });
  app.on('window-all-closed', () => { /* keep running in the menu bar / tray */ });
  app.on('second-instance', () => showWindow(store.current.uploaders.some((u) => u.ledgerUrl) ? '#/settings' : '#/wizard'));
  app.on('activate', () => showWindow('#/settings'));

  app.on('before-quit', (e) => {
    if (quitting) return;
    e.preventDefault();
    void (async () => {
      if (!noConfirm && !shuttingDown) {
        const running = store.current.uploaders.filter((u) => manager.isRunning(u.id));
        let waiting = 0;
        for (const u of store.current.uploaders) waiting += await manager.waiting(u.id);
        if (waiting > 0 || running.length) {
          const r = await dialog.showMessageBox({
            type: 'warning',
            buttons: ['Quit', 'Cancel'],
            defaultId: 1,
            cancelId: 1,
            message: waiting > 0
              ? `${waiting} ${waiting === 1 ? 'impulse hasn\'t' : 'impulses haven\'t'} reached the ledger yet.`
              : `Quit ${PRODUCT}?`,
            detail: waiting > 0
              ? `They're kept safely on this computer and sent when you start ${PRODUCT} again. Times from the Timy aren't collected while it's closed.`
              : 'Times from the Timy aren\'t collected while it\'s closed. The Timy keeps them in its memory.',
          });
          if (r.response !== 0) return;
        }
      }
      quitting = true;
      manager.log('app', 'Quitting');
      await probe.stop();
      await manager.stopAll();
      app.quit();
    })();
  });

  // ---- go ----------------------------------------------------------------

  if (process.env.APTURO_UPLOADER_TEST === '1') {
    // Lets the automated tests stop a background uploader the hard way, to check it comes back.
    (globalThis as { apturoTest?: unknown }).apturoTest = { pidOf: (id: string) => manager.pidOf(id) };
  }

  applyLoginItem();
  for (const u of store.current.uploaders) manager.start(u);
  updateTray(view());
  updateKeepAwake();
  const setUp = store.current.uploaders.some((u) => u.ledgerUrl);
  const atLogin = process.argv.includes('--hidden') || (process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin);
  if (!setUp) showWindow('#/wizard');
  else if (!atLogin) showWindow('#/settings');
}
