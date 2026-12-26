/**
 * AI assistants (`#/assistants`): keys that let Claude, or another assistant that speaks MCP, work
 * with your races as you. On a laptop at the course there are no accounts, so no key either.
 */
import type { AssistantKey } from '@apturo-timing/slalom-client';
import { $, app, esc, shell } from './shell.js';

const copyBox = (id: string, text: string, label: string) => `<div class="keyline"><code id="${id}">${esc(text)}</code><button type="button" data-copy="${id}" aria-label="Copy ${esc(label)}">Copy</button></div>`;
function wireCopy(root: ParentNode): void {
  for (const b of root.querySelectorAll<HTMLButtonElement>('[data-copy]')) {
    b.onclick = () => void navigator.clipboard.writeText($(b.dataset.copy!).textContent ?? '').then(
      () => { b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy'; }, 2000); },
      () => shell.note('Couldn\'t copy. Select the text and copy it yourself.', true));
  }
}
const day = (iso: string) => new Date(iso).toLocaleDateString('en-NZ', { day: 'numeric', month: 'long', year: 'numeric' });

const CAN = `<section class="panel flex flex-col gap-3 p-5"><h2 class="font-display text-xl font-semibold">What you can ask</h2>
  <ul class="list-disc pl-6">
    <li>"Who goes through to the final if we take the top 10 in each class?" and then "Fill the final, first start 14:00, a minute apart."</li>
    <li>"Put this list on the start list for Run 1", with a spreadsheet attached.</li>
    <li>"How did the Hutt paddlers do on Sunday?"</li>
  </ul>
  <p class="text-muted">It can make races, change start lists and read results, on the races you're on. It can't enter times or penalties, start or stop timing, publish a race or delete one. Its changes show under your name.</p></section>`;

export async function assistantsPage(): Promise<void> {
  document.title = 'AI assistants';
  const head = '<div class="flex max-w-3xl flex-col gap-5"><h1 class="font-display text-3xl font-semibold">AI assistants</h1>';
  if (shell.mode() === 'local') {
    const url = `${location.origin}/mcp?name=${encodeURIComponent(shell.me())}`;
    app().innerHTML = shell.page(`${head}<p>Connect Claude, or another AI assistant, to the races on this computer. It has to run on this network, as Claude Code does.</p>
      <section class="panel flex flex-col gap-3 p-5"><h2 class="font-display text-xl font-semibold">Connect Claude Code</h2><p class="text-muted">Run this in a terminal:</p>${copyBox('ccLine', `claude mcp add --transport http apturo-slalom "${url}"`, 'the command')}</section>${CAN}</div>`);
    wireCopy(app());
    return;
  }
  let keys: AssistantKey[];
  try { keys = await shell.api().assistantKeys(); } catch (e) { if (!shell.signedOut(e)) shell.note(shell.errText(e), true); return; }
  if (location.hash !== '#/assistants') return;
  app().innerHTML = shell.page(`${head}<p>Connect Claude, or another AI assistant, and ask it to set up your races in plain words. A key lets it work as you.</p>
    <section class="panel flex flex-col gap-4 p-5"><h2 class="font-display text-xl font-semibold">Your keys</h2>
      ${keys.length ? `<ul class="keylist">${keys.map((k) => `<li><span class="min-w-0"><b>${esc(k.name)}</b><small>${k.readOnly ? 'Can only look. ' : ''}Made ${day(k.createdAt)}, ${k.lastUsedAt ? `last used ${day(k.lastUsedAt)}` : 'not used yet'}</small></span><button type="button" data-remove="${k.id}" aria-label="Remove ${esc(k.name)}">Remove</button></li>`).join('')}</ul>` : ''}
      <form id="keyF" class="flex flex-col gap-3">
        <label class="f">Name for the key<input name="name" required maxlength="40" autocomplete="off" placeholder="Claude on my laptop"></label>
        <label class="flex items-center gap-2"><input type="checkbox" name="readOnly"> It can look, but not change anything</label>
        <div><button type="submit" class="on">Make a key</button></div></form></section>${CAN}</div>`);
  $<HTMLFormElement>('keyF').onsubmit = (e) => {
    e.preventDefault();
    const f = e.target as HTMLFormElement, b = f.querySelector<HTMLButtonElement>('button[type=submit]')!;
    b.disabled = true;
    void shell.api().addAssistantKey((f.elements.namedItem('name') as HTMLInputElement).value, (f.elements.namedItem('readOnly') as HTMLInputElement).checked)
      .then(async (r) => { await assistantsPage(); showKey(r.secret); })
      .catch((x: unknown) => { b.disabled = false; if (!shell.signedOut(x)) shell.note(shell.errText(x), true); });
  };
  for (const b of app().querySelectorAll<HTMLButtonElement>('[data-remove]')) {
    const k = keys.find((x) => x.id === b.dataset.remove)!;
    b.onclick = () => shell.dialog(`Remove ${k.name}?`, '<p>The assistant using it stops working at once. Changes it has already made stay.</p>', 'Remove key', async () => {
      try { await shell.api().removeAssistantKey(k.id); } catch (e) { shell.note(shell.errText(e), true); return false; }
      void assistantsPage();
      return true;
    });
  }
}

function showKey(secret: string): void {
  const url = `${location.origin}/mcp`;
  shell.dialog('Your new key', `<p><b>The key is shown only this once.</b> Connect your assistant now. If you lose the key, remove it and make another.</p>
    ${copyBox('nkKey', secret, 'the key')}
    <h3 class="font-semibold">Claude Code</h3><p class="text-muted">Run this in a terminal:</p>${copyBox('nkCC', `claude mcp add --transport http apturo-slalom ${url} --header "Authorization: Bearer ${secret}"`, 'the command')}
    <h3 class="font-semibold">Claude on the web or the desktop app</h3><p class="text-muted">On a personal plan: Settings, Connectors, Add custom connector. Use this address with no sign-in, and add a request header called <code>Authorization</code> with the value <code>Bearer</code>, a space, then the key.</p>${copyBox('nkUrl', url, 'the address')}
    <p class="text-muted">If the assistant can't connect, open this app first. It sleeps when nobody has used it for a while, and takes about a minute to start.</p>`, '', async () => true);
  wireCopy($('dlgF'));
  // Shown once: closing the dialog takes the key off the page too.
  $<HTMLDialogElement>('dlg').addEventListener('close', () => { if ($('nkKey')) $('dlgF').replaceChildren(); }, { once: true });
}
