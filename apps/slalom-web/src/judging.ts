/** The judges' part of Setup › Penalties: the race's judging code, for phones that only enter penalties. */
import type { Judging } from '@apturo-timing/slalom-client';
import qrcode from 'qrcode-generator';
import { esc, shell } from './shell.js';

let at = '', data: Judging | null = null, failed = '';
let redraw: () => void = () => undefined;

async function load(id: string, f: () => Promise<Judging> = () => shell.bgApi().judging(id)): Promise<boolean> {
  try {
    const d = await f();
    if (at !== id) return true;
    data = d;
    failed = '';
  } catch (e) {
    if (shell.signedOut(e) || at !== id) return false;
    failed = shell.errText(e);
    if (data) shell.note(failed, true);
    redraw();
    return false;
  }
  redraw();
  return true;
}

/** Who is judging, asked again now (the Judging tab does, while it's open); null until it's known. */
export async function lookAgain(id: string, render: () => void): Promise<void> {
  redraw = render;
  if (at !== id) { at = id; data = null; failed = ''; }
  await load(id);
}
export const judgingNow = (id: string): Judging | null => (at === id ? data : null);

const linkUrl = (token: string) => `${location.origin}/#/judge/${token}`;
/** Phones can't open "localhost": it means the phone itself. */
const onlyHere = () => /^(localhost|127\.|\[::1\])/.test(location.hostname);

export function judgingPanel(id: string, lead: boolean, crowd: boolean, render: () => void): string {
  redraw = render;
  if (at !== id) { at = id; data = null; failed = ''; void load(id); }
  const who = shell.mode() === 'local' || crowd ? 'They only type their name.' : 'They sign in with Apturo first.';
  const names = data?.judges ?? [];
  const body = !data ? `<p class="q">${failed ? esc(failed) : 'Loading…'}</p>`
    : data.link ? `<div class="flex flex-wrap items-center gap-2"><button type="button" class="on" data-judging="show">Show the judging code</button><button type="button" data-judging="copy">Copy link</button>${lead ? '<button type="button" data-judging="new">New code</button><button type="button" data-judging="stop">Stop judging</button>' : ''}</div>
      <p class="q">${names.length ? `${names.length} ${names.length === 1 ? 'judge has' : 'judges have'} joined: ${names.slice(0, 20).map((j) => esc(j.name)).join(', ')}${names.length > 20 ? ` and ${names.length - 20} more` : ''}.` : 'Nobody has joined yet.'}</p>`
      : lead ? '<div><button type="button" class="on" data-judging="make">Make a judging code</button></div>' : '<p class="q">There\'s no judging code yet. Only the race\'s leads can make one.</p>';
  return `<section class="panel flex flex-col gap-3"><div><h3 class="font-semibold">Judges' phones</h3>
    <p class="text-muted">Judges scan a code, choose their section or gates, and enter penalties from the bank. ${who} ${shell.mode() === 'network' ? 'They can\'t open the run sheet or change anything else.' : 'Their page has only the penalties.'}</p></div>${body}</section>`;
}

function show(): void {
  if (!data?.link) return;
  const url = linkUrl(data.link.token), qr = qrcode(0, 'M');
  qr.addData(url);
  qr.make();
  shell.dialog('Scan to judge', `${onlyHere() ? `<p><b>Phones can't open this code.</b> This page is open as ${esc(location.hostname)}, which only works on this computer. Open the app at this computer's address on the Wi-Fi (such as http://192.168.1.20${location.port ? `:${esc(location.port)}` : ''}), then show the code.</p>` : ''}
    <div class="qr">${qr.createSvgTag({ cellSize: 8, margin: 4, scalable: true })}</div><p class="q text-center break-all">${esc(url)}</p>`, '', async () => true);
}

document.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-judging]');
  if (!b) return;
  const id = at, what = b.dataset.judging;
  const make = () => load(id, () => shell.api().newJudgingLink(id));
  if (what === 'show') show();
  else if (what === 'copy' && data?.link) void navigator.clipboard?.writeText(linkUrl(data.link.token)).then(() => shell.note('Link copied.'), () => shell.note('Couldn\'t copy it. Show the code instead: the link is under it.', true));
  else if (what === 'make') void make().then((ok) => { if (ok) show(); });
  else if (what === 'new') shell.dialog('Make a new judging code?', '<p>The old code stops working, and every judge has to scan the new one. Penalties already entered stay.</p>', 'Make a new code', make);
  else if (what === 'stop') shell.dialog('Stop judging?', '<p>The code and every judge\'s phone stop working. Penalties already entered stay.</p>', 'Stop judging', () => load(id, async () => { await shell.api().stopJudging(id); return { link: null, judges: [] }; }));
});
