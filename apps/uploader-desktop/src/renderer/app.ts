/**
 * The Apturo Uploader window: set-up wizard, live view, settings and log. Plain
 * TypeScript with no framework. Everything goes through `window.apturo`,
 * the small bridge the preload script provides.
 */
import { APTURO_PROMO, type AppView, DEFAULT_SIM_BUTTONS, isSimChannel, type SimButton, testDelayReason, type Bridge, type FeedEntry, type LedgerCheck, type LedgerKind, type ProbeEvent, type SerialPortChoice, type UploaderView } from '../shared/types.js';

declare global {
  interface Window { apturo: Bridge }
}

const api = window.apturo;
const main = document.getElementById('main')!;
const nav = document.getElementById('nav')!;
let state: AppView | null = null;

const esc = (s: unknown): string =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const secs = (ms: number) => `${(Math.abs(ms) / 1000).toFixed(1)} s`;
const errText = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const hostOf = (url: string) => url.replace(/^https?:\/\//, '');

/** The quiet link to Apturo. Opens in the browser (the window never navigates away). */
function promo(spot: string): string {
  const [lead, rest] = APTURO_PROMO.line.split(/,\s*/, 2);
  return `<p class="promo"><a href="${APTURO_PROMO.link(spot)}" target="_blank" rel="noopener">${APTURO_PROMO.mark(14)}<span>${lead!.replace('Apturo', '<b>Apturo</b>')}, ${rest}</span></a></p>`;
}

function toast(msg: string): void {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = msg;
  document.body.append(t);
  setTimeout(() => t.remove(), 3500);
}

/** A question in the window (never a system alert). Resolves true for the main button. */
function ask(title: string, body: string, yes: string, danger = false): Promise<boolean> {
  const dlg = document.getElementById('ask') as HTMLDialogElement;
  const form = document.getElementById('askForm') as HTMLFormElement;
  form.innerHTML = `<h3>${esc(title)}</h3><p>${esc(body)}</p>
    <div class="actions"><span class="spacer"></span>
      <button class="big" value="no">Cancel</button>
      <button class="big ${danger ? 'primary danger' : 'primary'}" value="yes">${esc(yes)}</button></div>`;
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise((resolve) => dlg.addEventListener('close', () => resolve(dlg.returnValue === 'yes'), { once: true }));
}

/** Ask for some text in the window. */
function askText(title: string, value: string, yes: string): Promise<string | null> {
  const dlg = document.getElementById('ask') as HTMLDialogElement;
  const form = document.getElementById('askForm') as HTMLFormElement;
  form.innerHTML = `<h3>${esc(title)}</h3><input type="text" name="v" value="${esc(value)}" maxlength="100">
    <div class="actions"><span class="spacer"></span>
      <button class="big" value="no" formnovalidate>Cancel</button><button class="big primary" value="yes">${esc(yes)}</button></div>`;
  dlg.returnValue = '';
  dlg.showModal();
  const input = form.querySelector('input')!;
  input.select();
  return new Promise((resolve) => dlg.addEventListener('close', () => resolve(dlg.returnValue === 'yes' ? input.value : null), { once: true }));
}

const ICON = {
  usb: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2v14M8 6l4-4 4 4M7 11v3a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2v-3"/><circle cx="12" cy="19" r="2.5"/></svg>',
  net: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="7" rx="2"/><rect x="3" y="14" width="18" height="7" rx="2"/><path d="M7 6.5h.01M7 17.5h.01"/></svg>',
  cloud: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M7 18a5 5 0 1 1 1.2-9.86A6 6 0 0 1 19.5 10 4 4 0 0 1 18 18z"/></svg>',
  lan: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="4" width="12" height="9" rx="1.5"/><path d="M6 17h4M8 13v4"/><rect x="16" y="8" width="6" height="12" rx="1.5"/></svg>',
};

// ---- routes -----------------------------------------------------------------

type Route =
  | { page: 'wizard'; id: string | null }
  | { page: 'timy'; id: string }
  | { page: 'ledger'; id: string }
  | { page: 'settings' }
  | { page: 'live'; id: string | null }
  | { page: 'simulator'; id: string | null }
  | { page: 'log'; id: string | null };

function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/');
  if (parts[0] === 'wizard') return { page: 'wizard', id: parts[1] || null };
  if (parts[0] === 'timy' && parts[1]) return { page: 'timy', id: parts[1] };
  if (parts[0] === 'ledger' && parts[1]) return { page: 'ledger', id: parts[1] };
  if (parts[0] === 'log') return { page: 'log', id: parts[1] || null };
  if (parts[0] === 'live') return { page: 'live', id: parts[1] || null };
  if (parts[0] === 'simulator') return { page: 'simulator', id: parts[1] || null };
  return { page: 'settings' };
}

let route: Route = parseRoute(location.hash);
let leave: (() => void) | null = null;

async function go(): Promise<void> {
  leave?.();
  leave = null;
  route = parseRoute(location.hash);
  state = await api.state();
  renderNav();
  if (route.page === 'wizard' || route.page === 'timy' || route.page === 'ledger') await startWizard(route);
  else if (route.page === 'log') renderLog(route.id);
  else if (route.page === 'live') await renderLive(route.id);
  else if (route.page === 'simulator') await renderSim(route.id);
  else renderSettings();
}

function renderNav(): void {
  const setUp = !!state?.uploaders.some((u) => u.settings.ledgerUrl);
  const p = route.page;
  nav.innerHTML = setUp || p !== 'wizard'
    ? `${setUp ? `<a href="#/live" class="${p === 'live' ? 'on' : ''}">Live</a>` : ''}<a href="#/settings" class="${p === 'settings' ? 'on' : ''}">Settings</a><a href="#/log" class="${p === 'log' ? 'on' : ''}">Log</a>`
    : '';
}

// ---- wizard -----------------------------------------------------------------

type Step = 'timy' | 'name' | 'ledger' | 'connect' | 'done';

interface Wizard {
  mode: 'new' | 'timy' | 'ledger';
  id: string;
  step: Step;
  conn: 'usb' | 'network' | null;
  ports: SerialPortChoice[] | null;
  port: string | null;
  baud: number;
  tcp: string;
  probe: {
    phase: 'idle' | 'connecting' | 'connected' | 'failed';
    message: string;
    tick: { timy: string; offsetMs: number | null } | null;
    heard: boolean;
    impulses: { channel: string; time: string; number: number }[];
    startedAt: number;
    silent: boolean;
  };
  timyAddress: string | null;
  ledgerKind: LedgerKind | null;
  ledgerAddress: string;
  check: LedgerCheck | null;
  checking: boolean;
}

let wiz: Wizard | null = null;
let probeTimer: ReturnType<typeof setTimeout> | null = null;

async function startWizard(r: Extract<Route, { page: 'wizard' | 'timy' | 'ledger' }>): Promise<void> {
  let id = r.id;
  if (r.page === 'wizard' && !id) {
    const draft = await api.createDraft();
    id = draft.id;
    history.replaceState(null, '', `#/wizard/${id}`);
    state = await api.state();
  }
  const u = state!.uploaders.find((x) => x.settings.id === id);
  if (!u) { location.hash = '#/settings'; return; }
  const mode = r.page === 'wizard' ? 'new' : r.page;
  const timy = u.settings.timy;
  wiz = {
    mode,
    id: id!,
    step: mode === 'ledger' ? 'ledger' : 'timy',
    conn: timy.startsWith('tcp://') ? 'network' : timy.startsWith('serial://') ? 'usb' : null,
    ports: null,
    port: timy.startsWith('serial://') ? decodeURIComponent(new URL(timy).pathname).replace(/^\/(COM\d+)$/i, '$1') : null,
    baud: timy.startsWith('serial://') ? Number(new URL(timy).searchParams.get('baud') ?? 9600) : 9600,
    tcp: timy.startsWith('tcp://') ? timy.slice(6) : '',
    probe: freshProbe(),
    timyAddress: null,
    ledgerKind: u.settings.ledgerKind,
    ledgerAddress: u.settings.ledgerKind === 'network' ? hostOf(u.settings.ledgerUrl ?? '') : '',
    check: null,
    checking: false,
  };
  leave = () => { void api.probeStop(); if (probeTimer) clearTimeout(probeTimer); wiz = null; };
  if (wiz.conn === 'usb') void loadPorts();
  renderWizard();
}

const freshProbe = (): Wizard['probe'] => ({ phase: 'idle', message: '', tick: null, heard: false, impulses: [], startedAt: 0, silent: false });

function stepsBar(w: Wizard): string {
  const all: [Step[], string][] = [[['timy', 'name'], '1 Timy'], [['ledger'], '2 Ledger'], [['connect'], '3 Connect'], [['done'], '4 Done']];
  const shown = w.mode === 'timy' ? all.slice(0, 1) : w.mode === 'ledger' ? all.slice(1) : all;
  const idx = all.findIndex(([steps]) => steps.includes(w.step));
  return `<div class="steps">${shown.map(([steps, label]) => {
    const i = all.findIndex(([s]) => s === steps);
    return `<span class="${i === idx ? 'on' : i < idx ? 'done' : ''}">${label}</span>`;
  }).join('')}</div>`;
}

function renderWizard(): void {
  const w = wiz;
  if (!w) return;
  const name = state?.uploaders.find((u) => u.settings.id === w.id)?.settings.name ?? '';
  let html = stepsBar(w);
  if (w.step === 'timy') html += timyStep(w);
  else if (w.step === 'name') html += nameStep(name);
  else if (w.step === 'ledger') html += ledgerStep(w);
  else if (w.step === 'connect') html += connectStep(w);
  else html += doneStep(w);
  main.innerHTML = `<div id="wizard">${html}</div>`;
  bindWizard();
  updateLive();
}

function timyStep(w: Wizard): string {
  const choose = `
    <h1>Connect your Timy</h1>
    <p class="lead">How is the Timy connected to this computer?</p>
    <div class="choices">
      <button class="choice ${w.conn === 'usb' ? 'on' : ''}" data-act="conn" data-v="usb">
        <span class="ic">${ICON.usb}</span><span><b>USB cable</b><small>The Timy's USB cable, or a USB-to-serial adapter on its RS232 cable</small></span></button>
      <button class="choice ${w.conn === 'network' ? 'on' : ''}" data-act="conn" data-v="network">
        <span class="ic">${ICON.net}</span><span><b>Network adapter</b><small>A serial-to-Ethernet or Wi-Fi adapter on the network</small></span></button>
    </div>`;
  let detail = '';
  if (w.conn === 'usb') {
    const ports = w.ports;
    detail = `<label class="field">Which port?</label>
      ${ports === null ? '<p class="muted">Looking for ports…</p>' : portsHtml(w, ports)}
      <div class="actions"><button class="btn" data-act="ports">Look again</button>
        <details><summary>Speed: ${w.baud}</summary><p class="small muted">Most Timys use 9600. Change it only if the Timy is set differently.</p>
          <select data-act="baud">${[1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200].map((b) => `<option ${b === w.baud ? 'selected' : ''}>${b}</option>`).join('')}</select></details></div>`;
  } else if (w.conn === 'network') {
    detail = `<label class="field" for="tcp">The adapter's address and port</label>
      <input type="text" id="tcp" value="${esc(w.tcp)}" placeholder="192.168.1.50:4001" autocomplete="off" spellcheck="false">
      <p class="small muted">It's on the adapter's label or its set-up page.</p>`;
  }
  const canCheck = (w.conn === 'usb' && !!w.port) || (w.conn === 'network' && /^.+:\d+$/.test(w.tcp.trim()));
  const probeOn = w.probe.phase !== 'idle';
  return `${choose}${detail}
    <div id="probe"></div>
    <div class="actions">
      ${w.mode !== 'new' ? '<button class="big" data-act="cancel">Cancel</button>' : ''}
      <span class="spacer"></span>
      <button class="link" data-act="skipcheck" id="skipcheck" hidden>Continue without checking</button>
      <button class="big ${probeOn ? '' : 'primary'}" data-act="check" ${canCheck ? '' : 'disabled'}>${probeOn ? 'Check again' : 'Check the Timy'}</button>
      <button class="big primary" data-act="timynext" id="timynext" hidden>Next</button>
    </div>`;
}

function portsHtml(w: Wizard, ports: SerialPortChoice[]): string {
  const row = (p: SerialPortChoice) => `
    <button class="row ${w.port === p.path ? 'on' : ''}" data-act="port" data-v="${esc(p.path)}"><b>${esc(p.label)}</b> <span class="muted small">${esc(p.detail)}</span></button>`;
  const likely = ports.filter((p) => p.likely);
  const other = ports.filter((p) => !p.likely);
  return (likely.length
    ? `<div class="list">${likely.map(row).join('')}</div>`
    : '<div class="status warn"><div class="head">No USB serial ports found</div><ul><li>Plug in the cable, then press Look again.</li><li>Some USB-to-serial adapters need a driver from their maker.</li></ul></div>')
    + (other.length ? `<p class="small muted">Other ports on this computer (probably not the Timy):</p><div class="list">${other.map(row).join('')}</div>` : '');
}

function probeHtml(w: Wizard): string {
  const p = w.probe;
  if (p.phase === 'idle') return '';
  const clock = p.tick
    ? p.tick.offsetMs === null
      ? `<p>Timy clock ${esc(p.tick.timy.slice(0, 8))}</p>`
      : `<p>Timy clock ${esc(p.tick.timy.slice(0, 8))} · this computer ${new Date(Date.now()).toLocaleTimeString([], { hour12: false })} · ${secs(p.tick.offsetMs)} apart</p>
         ${Math.abs(p.tick.offsetMs) > 1000 ? '<p class="small">That\'s fine for uploading. If you use two Timys, sync their clocks with the cable before the race.</p>' : ''}`
    : '';
  let head: string;
  let cls: string;
  let body = '';
  if (p.phase === 'failed') {
    cls = 'bad';
    head = `<span class="cross">✕</span> Can't connect to the Timy`;
    body = `<p class="small">${esc(p.message)}</p><ul>${(w.conn === 'usb'
      ? ['Check the cable is plugged in at both ends.', 'Check the Timy is switched on.', 'Another program (an old timing program, say) may be using the port: close it.']
      : ['Check the adapter has power and is on the same network as this computer.', 'Check the address and port number.']).map((h) => `<li>${esc(h)}</li>`).join('')}</ul>`;
  } else if (p.phase === 'connecting') {
    cls = '';
    head = `<span class="spin"></span> Connecting to the Timy…`;
  } else if (p.heard) {
    cls = 'ok';
    head = `<span class="tick">✓</span> Timy found`;
    body = clock;
  } else if (p.silent) {
    cls = 'warn';
    head = 'Connected, but the Timy isn\'t sending anything';
    body = `<ul><li>Check the Timy is switched on and set to send to a PC.</li>${w.conn === 'usb' ? '<li>Check the speed (most Timys use 9600).</li>' : '<li>Check the adapter\'s serial settings (most Timys use 9600).</li>'}<li>Or fire a channel now to check.</li></ul>`;
  } else {
    cls = '';
    head = `<span class="spin"></span> Connected. Listening to the Timy…`;
  }
  const fire = p.phase === 'connected'
    ? `<div class="status ${p.impulses.length ? 'ok' : ''}">
        <div class="head">${p.impulses.length ? '<span class="tick">✓</span> Impulses arriving' : '<span class="spin"></span> Now fire a channel'}</div>
        <p>${p.impulses.length ? 'Each one is kept and uploaded with the rest.' : 'Press a button on the Timy or break a beam.'}</p>
        ${p.impulses.length ? `<div class="impulses">${p.impulses.slice(-5).reverse().map((i) => `${esc(i.channel)} &nbsp;${esc(i.time)} &nbsp;<span class="muted">#${i.number}</span>`).join('<br>')}</div>` : ''}
      </div>`
    : '';
  return `<div class="status ${cls}"><div class="head">${head}</div>${body}</div>${fire}`;
}

function nameStep(name: string): string {
  return `<h1>What shall we call it?</h1>
    <p class="lead">The name people see in the console, like "Start box" or "Shed Timy".</p>
    <input type="text" id="name" value="${esc(name)}" maxlength="100" autocomplete="off">
    <div class="actions"><button class="big" data-act="back-timy">Back</button><span class="spacer"></span>
      <button class="big primary" data-act="namenext">Next</button></div>`;
}

function ledgerStep(w: Wizard): string {
  const apturo = hostOf(state!.settings.apturoUrl);
  return `<h1>Choose your ledger</h1>
    <p class="lead">Where should this Timy's times go?</p>
    <div class="choices">
      <button class="choice ${w.ledgerKind === 'apturo' ? 'on' : ''}" data-act="kind" data-v="apturo">
        <span class="ic">${ICON.cloud}</span><span><b>Apturo <span class="tag">Recommended</span></b><small>Apturo's ledger on the internet (${esc(apturo)}). Officials can follow the race from anywhere.</small></span></button>
      <button class="choice ${w.ledgerKind === 'network' ? 'on' : ''}" data-act="kind" data-v="network">
        <span class="ic">${ICON.lan}</span><span><b>Another computer on the local network</b><small>A ledger running at the course, for races without internet.</small></span></button>
    </div>
    ${w.ledgerKind === 'network' ? `<label class="field" for="laddr">The ledger's address</label>
      <div class="actions mt0"><input type="text" id="laddr" value="${esc(w.ledgerAddress)}" placeholder="192.168.1.10:3100" autocomplete="off" spellcheck="false">
      <button class="big" data-act="lcheck">Check</button></div>` : ''}
    <div id="lcheck"></div>
    <div class="actions">
      ${w.mode === 'new' ? '<button class="big" data-act="back-name">Back</button>' : '<button class="big" data-act="cancel">Cancel</button>'}
      <span class="spacer"></span>
      <button class="big primary" data-act="ledgernext" ${w.check?.ok ? '' : 'disabled'}>Next</button></div>`;
}

function checkHtml(w: Wizard): string {
  if (w.checking) {
    return `<div class="status"><div class="head"><span class="spin"></span> ${w.ledgerKind === 'apturo' ? 'Checking the internet connection to Apturo…' : 'Checking the ledger…'}</div>
      ${w.ledgerKind === 'apturo' ? '<ul><li>If nobody has used it for a while, it takes about a minute to start.</li></ul>' : ''}</div>`;
  }
  const c = w.check;
  if (!c) return '';
  if (!c.ok) {
    return `<div class="status bad"><div class="head"><span class="cross">✕</span> ${esc(c.message)}</div>
      ${c.hints.length ? `<ul>${c.hints.map((h) => `<li>${esc(h)}</li>`).join('')}</ul>` : ''}
      <div class="actions mt12"><button class="btn" data-act="lcheck">Try again</button></div></div>`;
  }
  const clockOff = c.clockOffsetMs !== null && Math.abs(c.clockOffsetMs) > 1000;
  return `<div class="status ${clockOff ? 'warn' : 'ok'}"><div class="head"><span class="tick">✓</span> Connected to ${esc(c.siteName)}</div>
    <p class="small muted">${esc(hostOf(c.url))} · ${c.mode === 'local' ? 'open to anyone on the network' : 'sign-in needed'} · answered in ${c.roundTripMs} ms</p>
    ${clockOff ? `<p>This computer's clock is ${secs(c.clockOffsetMs!)} ${c.clockOffsetMs! > 0 ? 'ahead of' : 'behind'} the ledger's. Turn on <b>Set time automatically</b> in this computer's date and time settings.</p>` : ''}</div>`;
}

function connectStep(w: Wizard): string {
  return `<h1>Connect it</h1>
    <p class="lead">Linking this uploader to the ledger.</p>
    <div id="pair"></div>
    <div class="actions"><button class="big" data-act="back-ledger">Back</button><span class="spacer"></span>
      <button class="big primary" data-act="connectnext" id="connectnext" disabled>Next</button></div>`;
}

function pairHtml(w: Wizard): string {
  const u = state?.uploaders.find((x) => x.settings.id === w.id);
  const s = u?.stats;
  const url = u?.settings.ledgerUrl ?? '';
  if (s?.pairingCode) {
    const apturo = u?.settings.ledgerKind === 'apturo';
    return `<div class="status"><div class="head"><span class="spin"></span> Waiting for someone to type in this code</div>
      <div class="code">${esc(s.pairingCode)}</div>
      <p>Sign in to ${esc(apturo ? 'the Apturo ledger' : hostOf(url))}, open <b>Uploaders</b> and type it in, or paste it. Whoever does becomes this uploader's admin. The button below fills it in for you.</p>
      <div class="actions"><button class="big primary" data-act="openpair">${apturo ? 'Open Apturo Ledger' : 'Open the console'}</button>
        <button class="big" data-act="copypair">Copy code</button></div>
      <p class="small muted">Times from the Timy are kept safely on this computer meanwhile.</p></div>`;
  }
  if (s?.lastCheckIn && s.uploaderName) {
    return `<div class="status ok"><div class="head"><span class="tick">✓</span> Connected as “${esc(s.uploaderName)}”</div>
      <p>The console shows it as online.</p></div>`;
  }
  if (s?.keyRefused) {
    return `<div class="status bad"><div class="head"><span class="cross">✕</span> The ledger refused this uploader's key</div>
      <div class="actions"><button class="btn" data-act="pairagain">Pair again</button></div></div>`;
  }
  return `<div class="status"><div class="head"><span class="spin"></span> ${s?.lastError ? 'Still trying to reach the ledger…' : 'Registering with the ledger…'}</div>
    ${s?.lastError ? `<p class="small">${esc(s.lastError)}</p>` : ''}</div>`;
}

function doneStep(w: Wizard): string {
  const u = state!.uploaders.find((x) => x.settings.id === w.id)!;
  const st = state!.settings;
  return `<h1><span class="tick">✓</span> All set</h1>
    <p class="lead">Apturo Uploader is sending “${esc(u.settings.name)}” to the ledger. It keeps running in the ${state!.platform === 'darwin' ? 'menu bar' : 'notification area, by the clock'} when you close this window.</p>
    <dl class="facts">
      <dt>Timy</dt><dd>${esc(describeTimy(u.settings.timy))}</dd>
      <dt>Ledger</dt><dd>${esc(hostOf(u.settings.ledgerUrl ?? ''))}</dd>
      <dt>In the console</dt><dd>${esc(u.stats?.uploaderName ?? u.settings.name)}</dd>
    </dl>
    ${w.mode === 'new' ? `
    <label class="check"><input type="checkbox" data-app="startAtLogin" ${st.startAtLogin ? 'checked' : ''}> <span>Start when this computer starts</span></label>
    <label class="check"><input type="checkbox" data-app="keepAwake" ${st.keepAwake ? 'checked' : ''}> <span>Keep this computer awake while uploading</span></label>` : ''}
    <div class="actions"><button class="big" data-act="openconsole">Open the console</button><span class="spacer"></span>
      <button class="big primary" data-act="finish">Finish</button></div>
    ${promo('all-set')}`;
}

function describeTimy(timy: string): string {
  if (timy.startsWith('tcp://')) return `Network adapter ${timy.slice(6)}`;
  if (timy.startsWith('serial://')) {
    const u = new URL(timy);
    return `USB ${decodeURIComponent(u.pathname).replace(/^\/(COM\d+)$/i, '$1').replace(/^\/dev\//, '')} (${u.searchParams.get('baud') ?? 9600})`;
  }
  return timy || 'Not chosen';
}

let shownResult = '';
/**
 * When a step's result appears or changes (found, connected, failed), bring it into view:
 * it's often below the fold on a small screen. Not on every redraw, so it doesn't fight scrolling.
 */
function revealResult(): void {
  const st = main.querySelector<HTMLElement>('#probe .status, #lcheck .status, #pair .status');
  if (!st) return;
  const key = `${wiz?.step}|${st.className}`;
  if (key === shownResult) return;
  shownResult = key;
  st.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

/** Parts of the wizard that change while you watch, redrawn without touching inputs. */
function updateLive(): void {
  const w = wiz;
  if (!w) return;
  queueMicrotask(revealResult);
  if (w.step === 'timy') {
    const el = document.getElementById('probe');
    if (el) el.innerHTML = probeHtml(w);
    const ready = w.probe.phase === 'connected' && (w.probe.impulses.length > 0 || w.probe.heard);
    const next = document.getElementById('timynext');
    if (next) next.hidden = !ready;
    const skip = document.getElementById('skipcheck');
    if (skip) {
      skip.hidden = !(w.probe.phase === 'connected' && !w.probe.impulses.length);
      skip.textContent = w.probe.heard ? 'Skip: I\'ll test the beams later' : 'Continue without checking';
    }
  } else if (w.step === 'ledger') {
    const el = document.getElementById('lcheck');
    if (el) el.innerHTML = checkHtml(w);
    const next = main.querySelector<HTMLButtonElement>('[data-act=ledgernext]');
    if (next) next.disabled = !w.check?.ok;
  } else if (w.step === 'connect') {
    const el = document.getElementById('pair');
    if (el) el.innerHTML = pairHtml(w);
    const u = state?.uploaders.find((x) => x.settings.id === w.id);
    const next = document.getElementById('connectnext') as HTMLButtonElement | null;
    if (next) next.disabled = !(u?.stats?.lastCheckIn && u.stats.uploaderName && !u.stats.pairingCode);
  }
}

async function loadPorts(): Promise<void> {
  if (!wiz) return;
  wiz.ports = null;
  renderWizard();
  const ports = await api.listPorts();
  if (!wiz) return;
  wiz.ports = ports;
  // Pick the port only when it's very likely the right one.
  const likely = ports.filter((p) => p.likely);
  if (!wiz.port || !ports.some((p) => p.path === wiz!.port)) wiz.port = likely.length === 1 ? likely[0]!.path : null;
  renderWizard();
}

function timyAddress(w: Wizard): string | null {
  if (w.conn === 'usb' && w.port) return `serial://${w.port.startsWith('/') ? '' : '/'}${encodeURI(w.port)}?baud=${w.baud}`;
  if (w.conn === 'network') {
    const m = /^(?:tcp:\/\/)?([A-Za-z0-9.-]+|\[[0-9a-fA-F:]+\]):(\d{1,5})$/.exec(w.tcp.trim());
    if (m) return `tcp://${m[1]}:${m[2]}`;
  }
  return null;
}

async function checkTimy(): Promise<void> {
  const w = wiz;
  if (!w) return;
  const addr = timyAddress(w);
  if (!addr) { toast('Type the address like 192.168.1.50:4001'); return; }
  w.timyAddress = addr;
  w.probe = { ...freshProbe(), phase: 'connecting', startedAt: Date.now() };
  renderWizard();
  try {
    await api.probeStart(w.id, addr);
  } catch (e) {
    w.probe.phase = 'failed';
    w.probe.message = errText(e);
    updateLive();
    return;
  }
  if (probeTimer) clearTimeout(probeTimer);
  probeTimer = setTimeout(() => {
    if (!wiz || wiz.probe.startedAt !== w.probe.startedAt) return;
    if (wiz.probe.phase === 'connecting') {
      wiz.probe.phase = 'failed';
      wiz.probe.message ||= 'No answer.';
    } else if (wiz.probe.phase === 'connected' && !wiz.probe.heard) {
      wiz.probe.silent = true;
    }
    updateLive();
  }, 10_000);
}

function onProbe(e: ProbeEvent): void {
  const w = wiz;
  if (!w || w.step !== 'timy' || w.probe.phase === 'idle') return;
  const p = w.probe;
  if (e.type === 'connected') { p.phase = 'connected'; p.message = ''; }
  else if (e.type === 'failed') {
    p.message = e.message;
    // Keep trying in the background; after 10 s, say it failed.
    if (Date.now() - p.startedAt >= 10_000) p.phase = 'failed';
  } else if (e.type === 'disconnected') { p.phase = 'connecting'; p.heard = false; }
  else if (e.type === 'tick') { p.tick = { timy: e.timy, offsetMs: e.offsetMs ?? p.tick?.offsetMs ?? null }; p.heard = true; p.silent = false; }
  else if (e.type === 'impulse') { p.impulses.push({ channel: e.channel, time: e.time, number: e.number }); p.heard = true; p.silent = false; }
  updateLive();
}

async function runLedgerCheck(): Promise<void> {
  const w = wiz;
  if (!w || !w.ledgerKind) return;
  if (w.ledgerKind === 'network') {
    w.ledgerAddress = (document.getElementById('laddr') as HTMLInputElement | null)?.value.trim() ?? w.ledgerAddress;
    if (!w.ledgerAddress) { toast('Type the ledger\'s address'); return; }
  }
  w.checking = true;
  w.check = null;
  updateLive();
  const r = await api.checkLedger(w.ledgerKind, w.ledgerAddress);
  if (wiz !== w) return;
  w.checking = false;
  w.check = r;
  updateLive();
}

function bindWizard(): void {
  const w = wiz!;
  // One listener for the whole step: the status boxes (#probe, #lcheck, #pair) are redrawn
  // every second or so, and buttons inside them (Open Apturo Ledger, Copy code…) are new each time.
  const root = document.getElementById('wizard')!;
  root.addEventListener('click', (ev) => {
    const el = (ev.target as HTMLElement).closest<HTMLElement>('[data-act]');
    if (!el || el.tagName === 'SELECT' || !root.contains(el)) return;
    ev.preventDefault();
    void wizardAction(el.dataset.act!, el.dataset.v);
  });
  main.querySelectorAll<HTMLSelectElement>('select[data-act]').forEach((el) => {
    el.addEventListener('change', () => { w.baud = Number(el.value); w.probe = freshProbe(); void api.probeStop(); renderWizard(); });
  });
  const tcp = document.getElementById('tcp') as HTMLInputElement | null;
  tcp?.addEventListener('input', () => {
    w.tcp = tcp.value;
    const btn = main.querySelector<HTMLButtonElement>('[data-act=check]');
    if (btn) btn.disabled = !/^.+:\d+$/.test(w.tcp.trim());
  });
  tcp?.addEventListener('keydown', (e) => { if (e.key === 'Enter') void checkTimy(); });
  const laddr = document.getElementById('laddr') as HTMLInputElement | null;
  laddr?.addEventListener('keydown', (e) => { if (e.key === 'Enter') void runLedgerCheck(); });
  laddr?.addEventListener('input', () => { w.ledgerAddress = laddr.value; });
  const name = document.getElementById('name') as HTMLInputElement | null;
  name?.addEventListener('keydown', (e) => { if (e.key === 'Enter') void wizardAction('namenext'); });
  main.querySelectorAll<HTMLInputElement>('input[data-app]').forEach((el) => {
    el.addEventListener('change', () => void api.setApp({ [el.dataset.app!]: el.checked }));
  });
  (tcp ?? laddr ?? name)?.focus();
}

async function wizardAction(act: string, v?: string): Promise<void> {
  const w = wiz;
  if (!w) return;
  try {
    switch (act) {
      case 'conn':
        if (w.conn === v) return;
        w.conn = v as 'usb' | 'network';
        w.probe = freshProbe();
        await api.probeStop();
        if (w.conn === 'usb') { await loadPorts(); return; }
        break;
      case 'ports': await loadPorts(); return;
      case 'port': w.port = v ?? null; w.probe = freshProbe(); await api.probeStop(); break;
      case 'check': await checkTimy(); return;
      case 'skipcheck':
      case 'timynext': {
        if (!w.timyAddress) return;
        await api.probeStop();
        await api.update(w.id, { timy: w.timyAddress });
        if (w.mode === 'timy') { toast('Timy changed'); location.hash = '#/settings'; return; }
        w.step = 'name';
        break;
      }
      case 'back-timy': w.step = 'timy'; w.probe = freshProbe(); break;
      case 'namenext': {
        const name = (document.getElementById('name') as HTMLInputElement).value.trim();
        if (!name) { toast('Give it a name'); return; }
        await api.update(w.id, { name });
        w.step = 'ledger';
        state = await api.state();
        break;
      }
      case 'back-name': w.step = 'name'; break;
      case 'kind':
        w.ledgerKind = v as LedgerKind;
        w.check = null;
        renderWizard();
        if (w.ledgerKind === 'apturo') await runLedgerCheck();
        return;
      case 'lcheck': await runLedgerCheck(); return;
      case 'ledgernext': {
        if (!w.check?.ok || !w.ledgerKind) return;
        const u = state!.uploaders.find((x) => x.settings.id === w.id)!;
        if (w.mode === 'ledger' && u.settings.ledgerUrl && u.settings.ledgerUrl !== w.check.url && (u.stats?.queued ?? 0) > 0) {
          const ok = await ask('Send waiting impulses to the new ledger?',
            `${plural(u.stats!.queued, 'impulse')} haven't reached ${hostOf(u.settings.ledgerUrl)} yet. They'll go to ${hostOf(w.check.url)} instead.`, 'Change ledger');
          if (!ok) return;
        }
        await api.connect(w.id, w.ledgerKind, w.check.url);
        state = await api.state();
        w.step = 'connect';
        break;
      }
      case 'back-ledger': w.step = 'ledger'; break;
      case 'openpair': {
        const u = state!.uploaders.find((x) => x.settings.id === w.id);
        if (u?.stats?.pairingCode && u.settings.ledgerUrl) await api.openExternal(`${u.settings.ledgerUrl}/#/pair/${u.stats.pairingCode}`);
        return;
      }
      case 'pairagain': await api.forgetKey(w.id); return;
      case 'connectnext': w.step = 'done'; break;
      case 'copypair': {
        // Copied as shown (e.g. EU6-9RG): the console accepts it with or without the dash.
        const code = state!.uploaders.find((x) => x.settings.id === w.id)?.stats?.pairingCode;
        if (code) void navigator.clipboard.writeText(code).then(() => toast(`Copied ${code}`), () => toast("Couldn't copy: type the code in instead"));
        return;
      }
      case 'openconsole': {
        const u = state!.uploaders.find((x) => x.settings.id === w.id);
        if (u?.settings.ledgerUrl) await api.openExternal(u.settings.ledgerUrl);
        return;
      }
      case 'finish': location.hash = '#/settings'; return;
      case 'cancel': location.hash = '#/settings'; return;
    }
  } catch (e) {
    toast(errText(e));
    return;
  }
  renderWizard();
}

// ---- settings ---------------------------------------------------------------

const cardSig = (u: UploaderView) => JSON.stringify([u.settings, u.run, !!u.stats?.pairingCode, u.stats?.keyRefused]);
let cardSigs = new Map<string, string>();

function renderSettings(): void {
  const st = state!;
  const live = st.uploaders.filter((u) => u.settings.ledgerUrl);
  const drafts = st.uploaders.filter((u) => !u.settings.ledgerUrl);
  if (!live.length && !drafts.length) { location.hash = '#/wizard'; return; }
  main.innerHTML = `
    <h1>Settings</h1>
    <p class="lead">${live.length ? `${plural(live.length, 'Timy', 'Timys')} uploading from this computer.` : 'Nothing is uploading yet.'}</p>
    <div id="cards">${[...live, ...drafts].map((u) => `<div class="card" data-card="${esc(u.settings.id)}">${cardHtml(u)}</div>`).join('')}</div>
    <div class="actions mt6"><button class="big" data-act="add">+ Add another Timy</button></div>

    <h2>This computer</h2>
    <div class="card">
      <label class="check"><input type="checkbox" data-app="startAtLogin" ${st.settings.startAtLogin ? 'checked' : ''}>
        <span>Start when this computer starts</span></label>
      <label class="check"><input type="checkbox" data-app="keepAwake" ${st.settings.keepAwake ? 'checked' : ''}>
        <span>Keep this computer awake while uploading<br><span class="small muted">A closed laptop lid still puts it to sleep on battery.</span></span></label>
      <dl class="facts">
        <dt>Data folder</dt><dd>${esc(st.dataDir)} <button class="link small" data-act="folder">Show</button></dd>
        <dt>Free space</dt><dd>${st.freeBytes === null ? 'unknown' : `${(st.freeBytes / 1e9).toFixed(1)} GB`}</dd>
        <dt>Version</dt><dd>${esc(st.version)}</dd>
      </dl>
      <details><summary>Apturo's address</summary>
        <div class="actions mt8"><input type="text" id="apturoUrl" value="${esc(st.settings.apturoUrl)}" spellcheck="false">
        <button class="btn" data-act="apturourl">Save</button></div></details>
    </div>
    ${promo('settings')}`;
  cardSigs = new Map(st.uploaders.map((u) => [u.settings.id, cardSig(u)]));
  bindSettings(main);
}

function cardHtml(u: UploaderView): string {
  const s = u.settings;
  if (!s.ledgerUrl) {
    return `<div class="title"><span class="dot"></span><b>${esc(s.name)}</b><span class="muted">Not finished setting up</span></div>
      <div class="buttons"><button class="btn primary" data-act="resume" data-id="${esc(s.id)}">Finish setting up</button>
        <button class="btn danger" data-act="remove" data-id="${esc(s.id)}">Remove</button></div>`;
  }
  return `<div class="title"><span class="dot ${u.health}" data-live="dot"></span><b>${esc(s.name)}</b>
      <span class="muted small" data-live="summary">${esc(u.summary)}</span></div>
    <ul class="problems" data-live="problems">${problemsHtml(u)}</ul>
    <dl class="facts">
      <dt>Timy</dt><dd>${esc(describeTimy(s.timy))}</dd>
      <dt>Ledger</dt><dd>${esc(hostOf(s.ledgerUrl))}${s.ledgerKind === 'apturo' ? ' (Apturo)' : ''}</dd>
      <dt>Figures</dt><dd data-live="facts">${factsHtml(u)}</dd>
    </dl>
    <div class="buttons">
      ${s.paused
        ? `<button class="btn primary" data-act="resume-up" data-id="${esc(s.id)}">Resume</button>`
        : `<button class="btn" data-act="pause" data-id="${esc(s.id)}">Pause</button>`}
      ${u.stats?.pairingCode ? `<button class="btn primary" data-act="openpair" data-id="${esc(s.id)}">Type in code ${esc(u.stats.pairingCode)}</button>` : ''}
      <button class="btn" data-act="console" data-id="${esc(s.id)}">Open the console</button>
      <button class="btn" data-act="timy" data-id="${esc(s.id)}">Change Timy</button>
      <button class="btn" data-act="ledger" data-id="${esc(s.id)}">Change ledger</button>
      <button class="btn" data-act="live" data-id="${esc(s.id)}">Live view and test</button>
      <button class="btn" data-act="simulator" data-id="${esc(s.id)}">Simulator</button>
      <button class="btn" data-act="log" data-id="${esc(s.id)}">Log</button>
    </div>
    <details><summary>More</summary>
      <div class="buttons">
        <button class="btn" data-act="rename" data-id="${esc(s.id)}">Rename</button>
        <button class="btn" data-act="pairagain" data-id="${esc(s.id)}">Pair again</button>
        <button class="btn danger" data-act="remove" data-id="${esc(s.id)}">Remove</button>
      </div>
      <label class="field">Commands to send to the Timy after connecting <span class="muted small">(comma separated)</span></label>
      <input type="text" data-adv="timyInit" value="${esc(s.timyInit)}" placeholder="None" spellcheck="false">
      <label class="check"><input type="checkbox" data-adv="syncClock" ${s.syncClock ? 'checked' : ''}>
        <span>Set the Timy's clock from this computer when connecting<br><span class="small muted">Never during a race: it changes the times of everything after it.</span></span></label>
      <div class="buttons"><button class="btn" data-act="advsave" data-id="${esc(s.id)}">Save</button></div>
    </details>`;
}

function problemsHtml(u: UploaderView): string {
  return u.problems.map((p, i) => {
    const red = ['key', 'timy', 'rejected', 'disk', 'restarting'].includes(u.codes[i] ?? '');
    return `<li class="${red ? 'red' : ''}">${esc(p)}</li>`;
  }).join('');
}

function factsHtml(u: UploaderView): string {
  const s = u.stats;
  if (!s) return u.settings.paused ? 'Paused' : 'Starting…';
  const bits = [`${s.queued} waiting`, `${s.delivered} delivered`];
  if (s.uploaderName) bits.push(`in the console as “${esc(s.uploaderName)}”`);
  if (s.clockOffsetMs !== null) bits.push(`Timy clock ${secs(s.clockOffsetMs)} ${s.clockOffsetMs >= 0 ? 'ahead of' : 'behind'} this computer`);
  if (s.lastCheckIn) bits.push(`checked in ${new Date(s.lastCheckIn).toLocaleTimeString([], { hour12: false })}`);
  return bits.join(' · ');
}

function updateSettings(): void {
  const st = state!;
  const cards = document.getElementById('cards');
  if (!cards) return;
  const ids = st.uploaders.map((u) => u.settings.id);
  if (ids.length !== cardSigs.size || ids.some((id) => !cardSigs.has(id))) { renderSettings(); return; }
  for (const u of st.uploaders) {
    const el = cards.querySelector<HTMLElement>(`[data-card="${CSS.escape(u.settings.id)}"]`);
    if (!el) continue;
    const sig = cardSig(u);
    if (sig !== cardSigs.get(u.settings.id)) {
      // Something that changes the buttons: redraw the card, keeping Advanced open if it was.
      const open = el.querySelector('details')?.open ?? false;
      el.innerHTML = cardHtml(u);
      if (open) el.querySelector('details')?.setAttribute('open', '');
      bindSettings(el);
      cardSigs.set(u.settings.id, sig);
      continue;
    }
    const dot = el.querySelector('[data-live=dot]');
    if (dot) dot.className = `dot ${u.health}`;
    const summary = el.querySelector('[data-live=summary]');
    if (summary) summary.textContent = u.summary;
    const problems = el.querySelector('[data-live=problems]');
    if (problems) problems.innerHTML = problemsHtml(u);
    const facts = el.querySelector('[data-live=facts]');
    if (facts) facts.innerHTML = factsHtml(u);
  }
}

function bindSettings(root: HTMLElement): void {
  root.querySelectorAll<HTMLElement>('button[data-act]').forEach((el) => {
    el.addEventListener('click', (ev) => { ev.preventDefault(); void settingsAction(el.dataset.act!, el.dataset.id, el); });
  });
  root.querySelectorAll<HTMLInputElement>('input[data-app]').forEach((el) => {
    el.addEventListener('change', () => void api.setApp({ [el.dataset.app!]: el.checked }).then(() => toast('Saved')));
  });
}

async function settingsAction(act: string, id: string | undefined, el: HTMLElement): Promise<void> {
  const u = state!.uploaders.find((x) => x.settings.id === id);
  try {
    switch (act) {
      case 'add': location.hash = '#/wizard'; return;
      case 'resume': location.hash = `#/wizard/${id}`; return;
      case 'timy': location.hash = `#/timy/${id}`; return;
      case 'ledger': location.hash = `#/ledger/${id}`; return;
      case 'log': location.hash = `#/log/${id}`; return;
      case 'live': location.hash = `#/live/${id}`; return;
      case 'simulator': location.hash = `#/simulator/${id}`; return;
      case 'pause': {
        const ok = await ask(`Pause ${u!.settings.name}?`, 'Times from this Timy won\'t be collected until you resume. The Timy keeps them in its memory.', 'Pause');
        if (ok) await api.setPaused(id!, true);
        break;
      }
      case 'resume-up': await api.setPaused(id!, false); break;
      case 'rename': {
        const name = await askText('Rename', u!.settings.name, 'Rename');
        if (name?.trim()) { await api.update(id!, { name: name.trim() }); toast('Renamed here. The console keeps its own name for it.'); }
        break;
      }
      case 'console': if (u?.settings.ledgerUrl) await api.openExternal(u.settings.ledgerUrl); return;
      case 'openpair':
        if (u?.stats?.pairingCode && u.settings.ledgerUrl) await api.openExternal(`${u.settings.ledgerUrl}/#/pair/${u.stats.pairingCode}`);
        return;
      case 'pairagain': {
        const ok = await ask('Pair again?', 'This uploader forgets its key and gets a new pairing code, as when it was first set up. Use it if it was removed in the console.', 'Pair again');
        if (ok) await api.forgetKey(id!);
        break;
      }
      case 'remove': {
        const waiting = u?.stats?.queued ?? 0;
        const ok = await ask(`Remove ${u!.settings.name}?`,
          waiting > 0
            ? `${plural(waiting, 'impulse')} haven't reached the ledger. They'll be kept in the data folder's "removed" folder, but won't be sent.`
            : 'It stops uploading from this computer. The ledger keeps everything it has already received.',
          'Remove', true);
        if (ok) await api.remove(id!);
        break;
      }
      case 'advsave': {
        const card = el.closest('.card')!;
        const timyInit = card.querySelector<HTMLInputElement>('[data-adv=timyInit]')!.value.trim();
        const syncClock = card.querySelector<HTMLInputElement>('[data-adv=syncClock]')!.checked;
        if (syncClock && !u!.settings.syncClock) {
          const ok = await ask('Set the Timy\'s clock?', 'Each time it connects, the Timy\'s clock is set from this computer\'s. Never do this during a race.', 'Turn on');
          if (!ok) return;
        }
        await api.update(id!, { timyInit, syncClock });
        toast('Saved');
        break;
      }
      case 'folder': await api.showDataFolder(); return;
      case 'apturourl': {
        const v = (document.getElementById('apturoUrl') as HTMLInputElement).value.trim();
        await api.setApp({ apturoUrl: v });
        toast('Saved');
        break;
      }
    }
  } catch (e) {
    toast(errText(e));
  }
  state = await api.state();
  updateSettings();
}

// ---- live -------------------------------------------------------------------

/** How long a test may take before the page explains why it hasn't arrived. */
const TEST_SLOW_MS = 8000;
let liveId: string | null = null;
let liveTest: { id: string; at: number; timer: ReturnType<typeof setTimeout> | null } | null = null;
/** The latest of each impulse shown, so a test that's back before we know its id still counts. */
const feedSeen = new Map<string, FeedEntry>();
const clock = (iso: string) => {
  const d = new Date(iso);
  return `${d.toLocaleTimeString([], { hour12: false })}.${String(d.getMilliseconds()).padStart(3, '0')}`;
};

function feedRow(e: FeedEntry): string {
  const ledger = {
    waiting: '<span class="amber">waiting to send</span>',
    created: `<span class="ok">✓ in the ledger</span> <span class="muted">#${esc(e.seq)}</span>`,
    duplicate: `<span class="ok">✓ already there</span> <span class="muted">#${esc(e.seq)}</span>`,
    conflict: '<span class="red">refused: the ledger has a different impulse with this id</span>',
    rejected: '<span class="red">refused as invalid (kept in rejected.jsonl)</span>',
  }[e.status];
  const flags = e.flags.filter((f) => f !== 'test');
  return `<td>${clock(e.heardAt)}</td><td><b>${e.test ? 'Test' : esc(e.channel)}</b></td>
    <td class="mono">${esc(e.deviceTime)}</td><td>${e.deviceNumber ?? (e.test ? '<span class="muted">from this computer</span>' : '')}</td>
    <td>${ledger}${flags.length ? ` <span class="muted small">${esc(flags.join(', '))}</span>` : ''}</td>`;
}

async function renderLive(id: string | null): Promise<void> {
  const live = state!.uploaders.filter((u) => u.settings.ledgerUrl);
  if (!live.length) { location.hash = '#/wizard'; return; }
  const u = live.find((x) => x.settings.id === id) ?? live[0]!;
  liveId = u.settings.id;
  main.innerHTML = `<h1>Live</h1>
    ${live.length > 1 ? `<div class="actions mt0 mb12"><select id="livepick">${live.map((x) => `<option value="${esc(x.settings.id)}" ${x === u ? 'selected' : ''}>${esc(x.settings.name)}</option>`).join('')}</select></div>` : ''}
    <div class="card" id="livestrip"></div>
    <div class="card">
      <div class="actions mt0"><button class="big primary" id="sendtest">Send a test impulse</button><span id="testmsg"></span></div>
      <p class="small muted">It goes from this computer to the ledger the same way as a time from the Timy, on its own channel, TEST. In the console it shows in the Activity view and under Uploaders when you press Identify. It never goes on a race sheet, so it's safe to send during a race.</p>
    </div>
    <h2>Impulses</h2>
    <table class="feed"><thead><tr><th>Received</th><th>Channel</th><th>Timy time</th><th>No.</th><th>Ledger</th></tr></thead><tbody id="feedrows"></tbody></table>
    <p class="small muted" id="feedempty">Nothing yet. Fire a channel on the Timy (break a beam or press a button), or send a test.</p>`;
  updateLiveStrip();
  document.getElementById('livepick')?.addEventListener('change', (ev) => { location.hash = `#/live/${(ev.target as HTMLSelectElement).value}`; });
  document.getElementById('sendtest')!.addEventListener('click', () => void sendTest());
  const entries = await api.feed(u.settings.id);
  for (const e of entries) showFeed(e);
  leave = () => { liveId = null; feedSeen.clear(); if (liveTest?.timer) clearTimeout(liveTest.timer); liveTest = null; };
}

function updateLiveStrip(): void {
  const el = document.getElementById('livestrip');
  const u = state?.uploaders.find((x) => x.settings.id === liveId);
  if (!el || !u) return;
  const s = u.stats;
  const timy = !s ? (u.settings.paused ? 'paused' : 'starting…')
    : s.timyConnected ? `connected${s.lastTick ? ` · its clock <b class="mono">${esc(s.lastTick.slice(0, 8))}</b>` : ''}` : '<span class="red">not connected</span>';
  const contact = s?.lastLedgerContact ? `answered ${Math.max(0, Math.round((Date.now() - Date.parse(s.lastLedgerContact)) / 1000))} s ago` : 'not reached yet';
  el.innerHTML = `<div class="title"><span class="dot ${u.health}"></span><b>${esc(u.settings.name)}</b><span class="muted small">${esc(u.summary)}</span></div>
    <dl class="facts"><dt>Timy</dt><dd>${timy}</dd>
      <dt>Ledger</dt><dd>${esc(hostOf(u.settings.ledgerUrl!))} · ${contact}</dd>
      <dt>Waiting to send</dt><dd>${s ? s.queued : '–'}</dd></dl>`;
  const btn = document.getElementById('sendtest') as HTMLButtonElement | null;
  if (btn) {
    btn.disabled = u.run !== 'running';
    btn.title = u.settings.paused ? 'Resume it first (Settings)' : u.run === 'running' ? '' : 'Starting…';
  }
}

function showFeed(e: FeedEntry): void {
  const body = document.getElementById('feedrows') as HTMLTableSectionElement | null;
  if (!body) return;
  const feedSeenBefore = feedSeen.has(e.id);
  feedSeen.set(e.id, e);
  document.getElementById('feedempty')?.remove();
  let tr = body.querySelector<HTMLTableRowElement>(`tr[data-id="${CSS.escape(e.id)}"]`);
  if (!tr) {
    tr = document.createElement('tr');
    tr.dataset.id = e.id;
    if (e.test) tr.className = 'test';
    body.prepend(tr);
    tr.classList.add('new');
    setTimeout(() => tr!.classList.remove('new'), 1200);
    while (body.rows.length > 300) body.lastElementChild!.remove();
  }
  tr.innerHTML = feedRow(e);
  if (liveTest && e.id === liveTest.id) testProgress(e);
  // The simulator: show the time sent under the button that sent it.
  if (route.page === 'simulator' && e.flags.includes('simulated') && !feedSeenBefore) {
    simLast.set(e.channel, e.deviceTime);
    const b = document.querySelector<HTMLElement>(`button.sim[data-ch="${CSS.escape(e.channel)}"] [data-sent]`);
    if (b) b.textContent = e.deviceTime;
  }
}

function testMsg(html: string): void {
  const m = document.getElementById('testmsg');
  if (m) m.innerHTML = html;
}

function testProgress(e: FeedEntry): void {
  if (!liveTest) return;
  if (e.status === 'waiting') { testMsg('<span class="spin inline"></span> On its way to the ledger…'); return; }
  if (liveTest.timer) clearTimeout(liveTest.timer);
  const ms = Date.parse(e.deliveredAt!) - liveTest.at;
  const took = ms < 100 ? 'under 0.1' : (ms / 1000).toFixed(1);
  testMsg(e.status === 'created' || e.status === 'duplicate'
    ? `<span class="ok"><b>✓ It reached the ledger</b> in ${took} s.</span> Look for channel TEST in the console's Activity view.`
    : '<span class="red">The ledger refused it. See the log.</span>');
  liveTest = null;
}

async function sendTest(): Promise<void> {
  if (!liveId) return;
  const btn = document.getElementById('sendtest') as HTMLButtonElement;
  btn.disabled = true;
  setTimeout(() => updateLiveStrip(), 1500);
  try {
    if (liveTest?.timer) clearTimeout(liveTest.timer);
    const at = Date.now();
    const id = await api.sendTest(liveId);
    testMsg('<span class="spin inline"></span> Sending…');
    liveTest = {
      id, at,
      timer: setTimeout(() => {
        const u = state?.uploaders.find((x) => x.settings.id === liveId);
        const why = testDelayReason(u);
        testMsg(`<span class="amber"><b>Not there yet.</b></span> ${esc(why)} It's kept here and sent as soon as the ledger answers.`);
      }, TEST_SLOW_MS),
    };
    const already = feedSeen.get(id);
    if (already) testProgress(already);
  } catch (e) {
    testMsg(`<span class="red">${esc(errText(e))}</span>`);
  }
}

// ---- simulator --------------------------------------------------------------

/** The buttons being changed (Edit buttons), or null while firing. */
let simEdit: SimButton[] | null = null;
/** The newest simulated time on each channel, shown under its button (kept across redraws). */
const simLast = new Map<string, string>();

async function renderSim(id: string | null): Promise<void> {
  const live = state!.uploaders.filter((u) => u.settings.ledgerUrl);
  if (!live.length) { location.hash = '#/wizard'; return; }
  const u = live.find((x) => x.settings.id === id) ?? live[0]!;
  liveId = u.settings.id;
  simEdit = null;
  main.innerHTML = `<h1>Simulator</h1>
    <p class="lead">Each button sends a real time on its channel, as if ${esc(u.settings.name)} had fired it. Use it to try out a race sheet without a Timy.</p>
    ${live.length > 1 ? `<div class="actions mt0 mb12"><select id="simpick">${live.map((x) => `<option value="${esc(x.settings.id)}" ${x === u ? 'selected' : ''}>${esc(x.settings.name)}</option>`).join('')}</select></div>` : ''}
    <div class="status warn"><b>These are real times.</b> If one of this uploader's channels is in a race that's live, a press lands on its race sheet like a beam or a push button would. In the console they're marked “simulated”.</div>
    <div id="simbody"></div>
    <h2>Sent</h2>
    <table class="feed"><thead><tr><th>Received</th><th>Channel</th><th>Time</th><th>No.</th><th>Ledger</th></tr></thead><tbody id="feedrows"></tbody></table>
    <p class="small muted" id="feedempty">Nothing yet. Press a button above.</p>`;
  drawSim();
  document.getElementById('simpick')?.addEventListener('change', (ev) => { location.hash = `#/simulator/${(ev.target as HTMLSelectElement).value}`; });
  const onKey = (ev: KeyboardEvent) => {
    if (simEdit || ev.metaKey || ev.ctrlKey || ev.altKey || (ev.target as HTMLElement).closest('input, select, textarea')) return;
    const n = Number(ev.key);
    if (!Number.isInteger(n) || n < 1) return;
    const b = document.querySelector<HTMLButtonElement>(`button.sim[data-i="${n - 1}"]`);
    if (b) { ev.preventDefault(); b.click(); }
  };
  document.addEventListener('keydown', onKey);
  const entries = await api.feed(u.settings.id);
  for (const e of entries) showFeed(e);
  leave = () => { liveId = null; simEdit = null; simLast.clear(); feedSeen.clear(); document.removeEventListener('keydown', onKey); };
}

function simUploader(): UploaderView | undefined {
  return state?.uploaders.find((x) => x.settings.id === liveId);
}

function drawSim(): void {
  const el = document.getElementById('simbody');
  const u = simUploader();
  if (!el || !u) return;
  if (simEdit) {
    el.innerHTML = `<div class="card">
      <div class="simedit">${simEdit.map((b, i) => `<div class="simrow" data-i="${i}">
        <span class="muted small">${i + 1}</span>
        <input type="text" class="chan" data-f="channel" value="${esc(b.channel)}" placeholder="C0" spellcheck="false" maxlength="16" aria-label="Channel">
        <input type="text" data-f="label" value="${esc(b.label)}" placeholder="Label (optional), e.g. Start" maxlength="30" aria-label="Label">
        <button class="btn" data-sim="up" data-i="${i}" ${i === 0 ? 'disabled' : ''} title="Earlier">↑</button>
        <button class="btn danger" data-sim="del" data-i="${i}">Remove</button></div>`).join('')}</div>
      <div class="buttons"><button class="btn" data-sim="add" ${simEdit.length >= 16 ? 'disabled' : ''}>+ Add a button</button><button class="btn" data-sim="defaults">C0 to C3</button>
        <span class="spacer"></span><button class="btn" data-sim="cancel">Cancel</button><button class="btn primary" data-sim="save">Save</button></div>
      <p class="small muted">A channel is what the Timy calls it: C0, C1… The label is only for this screen.</p></div>`;
  } else {
    const off = u.run !== 'running';
    el.innerHTML = `<div class="simgrid">${u.settings.simButtons.map((b, i) => `<button class="sim" data-i="${i}" data-ch="${esc(b.channel)}" ${off ? 'disabled' : ''}>
        <b>${esc(b.label || b.channel)}</b><span>${b.label ? `${esc(b.channel)} · ` : ''}key ${i < 9 ? i + 1 : '–'}</span><em class="mono" data-sent>${esc(simLast.get(b.channel) ?? '')}</em></button>`).join('')}</div>
      ${u.settings.simButtons.length ? '' : '<p class="muted">No buttons. Add some with Edit buttons.</p>'}
      <div class="actions mt8">${off ? `<span class="amber">${u.settings.paused ? 'Paused: resume it in Settings first.' : 'Starting…'}</span>` : '<span class="muted small">Click a button, or press its number key.</span>'}
        <span class="spacer"></span><button class="btn" data-sim="edit">Edit buttons</button></div>`;
  }
  el.querySelectorAll<HTMLButtonElement>('button[data-sim]').forEach((b) => b.addEventListener('click', () => void simAction(b.dataset.sim!, Number(b.dataset.i))));
  el.querySelectorAll<HTMLButtonElement>('button.sim').forEach((b) => b.addEventListener('click', () => void simFire(b)));
}

/** What's typed in the edit rows, so a redraw (add, remove, move) keeps it. */
function readSimEdit(): void {
  if (!simEdit) return;
  document.querySelectorAll<HTMLElement>('.simrow').forEach((row) => {
    const b = simEdit![Number(row.dataset.i)];
    if (!b) return;
    b.channel = row.querySelector<HTMLInputElement>('[data-f=channel]')!.value.trim();
    b.label = row.querySelector<HTMLInputElement>('[data-f=label]')!.value.trim();
  });
}

async function simAction(act: string, i: number): Promise<void> {
  const u = simUploader();
  if (!u) return;
  readSimEdit();
  if (act === 'edit') simEdit = structuredClone(u.settings.simButtons);
  else if (act === 'cancel') simEdit = null;
  else if (act === 'add' && simEdit) {
    const used = new Set(simEdit.map((b) => b.channel));
    let n = 0;
    while (used.has(`C${n}`)) n++;
    simEdit.push({ channel: `C${n}`, label: '' });
  } else if (act === 'del' && simEdit) simEdit.splice(i, 1);
  else if (act === 'up' && simEdit && i > 0) simEdit.splice(i - 1, 0, ...simEdit.splice(i, 1));
  else if (act === 'defaults') simEdit = structuredClone(DEFAULT_SIM_BUTTONS);
  else if (act === 'save' && simEdit) {
    const bad = simEdit.find((b) => !isSimChannel(b.channel));
    if (bad) { toast(bad.channel ? `“${bad.channel}” can't be a channel: use letters and digits, such as C0.` : 'Each button needs a channel, such as C0.'); return; }
    try {
      await api.update(u.settings.id, { simButtons: simEdit });
      state = await api.state();
      simEdit = null;
      toast('Saved');
    } catch (e) { toast(errText(e)); return; }
  }
  drawSim();
}

async function simFire(btn: HTMLButtonElement): Promise<void> {
  if (!liveId) return;
  btn.classList.remove('fired');
  void btn.offsetWidth; // restart the flash
  btn.classList.add('fired');
  try {
    await api.simulate(liveId, btn.dataset.ch!);
  } catch (e) {
    toast(errText(e));
  }
}

/** The simulator's buttons follow the uploader (paused, starting) without losing an edit in progress. */
function updateSim(): void {
  if (simEdit) return;
  const u = simUploader();
  const off = u?.run !== 'running';
  const btns = document.querySelectorAll<HTMLButtonElement>('button.sim');
  if (btns.length && [...btns].every((b) => b.disabled === off)) return;
  drawSim();
}

// ---- log --------------------------------------------------------------------

function renderLog(id: string | null): void {
  const st = state!;
  main.innerHTML = `<h1>Log</h1>
    <div class="actions mt0 mb12">
      <select id="logpick"><option value="">Everything</option>${st.uploaders.map((u) => `<option value="${esc(u.settings.id)}" ${u.settings.id === id ? 'selected' : ''}>${esc(u.settings.name)}</option>`).join('')}</select>
      <span class="spacer"></span><button class="btn" id="logcopy">Copy</button></div>
    <pre class="log" id="logtext"></pre>`;
  const pre = document.getElementById('logtext')!;
  let lines: string[] = [];
  let loaded = false;
  const early: string[] = [];
  // New lines arrive as they're written; the ones before come from the main process once.
  const off = api.onLog((l) => {
    if (id && l.id !== id) return;
    const text = id ? l.line : l.labelled;
    if (!loaded) { early.push(text); return; }
    const atEnd = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 20;
    lines.push(text);
    if (lines.length > 3000) lines.splice(0, lines.length - 3000);
    if (lines.length === 1) pre.textContent = '';
    pre.append((pre.textContent ? '\n' : '') + text);
    if (atEnd) pre.scrollTop = pre.scrollHeight;
  });
  void api.log(id).then((got) => {
    lines = got;
    for (const t of early) if (!lines.includes(t)) lines.push(t);
    loaded = true;
    pre.textContent = lines.join('\n') || 'Nothing yet.';
    pre.scrollTop = pre.scrollHeight;
  });
  leave = off;
  document.getElementById('logpick')!.addEventListener('change', (e) => {
    const v = (e.target as HTMLSelectElement).value;
    location.hash = v ? `#/log/${v}` : '#/log';
  });
  document.getElementById('logcopy')!.addEventListener('click', () => {
    void navigator.clipboard.writeText(lines.join('\n')).then(() => toast('Copied'));
  });
}

// ---- go ---------------------------------------------------------------------

api.onState((v) => {
  state = v;
  if (wiz) updateLive();
  else if (route.page === 'settings') updateSettings();
  else if (route.page === 'live') updateLiveStrip();
  else if (route.page === 'simulator') updateSim();
});
api.onFeed((id, e) => { if (id === liveId) showFeed(e); });
api.onProbe(onProbe);
window.addEventListener('hashchange', () => void go());
void go();
