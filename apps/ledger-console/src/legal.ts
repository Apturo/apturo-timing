/**
 * The privacy notice and terms of use, in plain words. They describe what
 * this software actually stores and for how long, using the ledger's own
 * settings (GET /v1/info). Whoever runs a ledger can point to their own
 * pages instead with TERMS_URL and PRIVACY_URL.
 */

interface Info {
  mode: 'local' | 'network';
  siteName: string;
  privacy: { contact: string | null; termsUrl: string | null; privacyUrl: string | null; auditKeepDays: number; sessionDays: number; impulseKeepDays?: number };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

let info: Info | null = null;
const loaded = fetch(`${location.origin}/v1/info`).then((r) => r.json()).then((i: Info) => { info = i; }).catch(() => {});

/** A link to the terms or privacy page: this ledger's own, or the one it's set to point to. */
export function legalLink(page: 'terms' | 'privacy', text: string): string {
  const url = page === 'terms' ? info?.privacy.termsUrl : info?.privacy.privacyUrl;
  return url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(text)}</a>` : `<a href="#/${page}">${esc(text)}</a>`;
}

export function legalLinks(): string {
  return `<p class="q legal">${legalLink('privacy', 'Privacy')} · ${legalLink('terms', 'Terms of use')}</p>`;
}

const contactHtml = (c: string | null) => !c ? 'the people who run this site'
  : /^https?:\/\//.test(c) ? `<a href="${esc(c)}" target="_blank" rel="noopener">${esc(c)}</a>`
  : c.includes('@') ? `<a href="mailto:${esc(c)}">${esc(c)}</a>` : esc(c);

export async function showLegal(page: 'privacy' | 'terms'): Promise<void> {
  await loaded;
  const app = document.getElementById('app')!;
  const own = page === 'terms' ? info?.privacy.termsUrl : info?.privacy.privacyUrl;
  if (own) { location.replace(own); return; }
  const site = esc(info?.siteName ?? 'This site');
  const p = info?.privacy ?? { contact: null, auditKeepDays: 400, sessionDays: 30 };
  const keep = info?.privacy.impulseKeepDays ?? 90;
  const contact = contactHtml(p.contact);
  const local = info?.mode === 'local';
  document.title = page === 'privacy' ? 'Privacy' : 'Terms of use';
  const body = page === 'privacy' ? `
    <h1>Privacy</h1>
    <p>${site} records times from timing devices and helps officials turn them into results. This page says what it keeps about you, who can see it, for how long, and how to remove it.${local ? ' This ledger runs on a computer at the course, so everything below stays on that computer.' : ''}</p>
    <h2 class="h2">What's kept</h2>
    <ul>
      <li><b>Your account:</b> your name and email address. Your name is shown on every change you make.</li>
      <li><b>Passkeys:</b> only the public half of each passkey, and the name you gave it. Your fingerprint, face or PIN never leaves your device.</li>
      <li><b>Signed-in browsers:</b> each browser's description (e.g. "Safari on iPhone") and when it was last used, so you can sign them out.</li>
      <li><b>The audit log:</b> sign-ins, invitations and changes to people, uploaders, sites and events: what happened, who did it, when, and from which internet address and browser. It includes the email addresses involved, such as who was invited.</li>
      <li><b>Races:</b> events, start lists (bib numbers, competitors' names, start times and run labels), times from timing devices, times typed in (with the name of who typed them), and the history of every change. Whoever runs an event is responsible for having their competitors' agreement to list their names. Please don't put other personal details, such as dates of birth, in names, run labels or event names.</li>
      <li><b>Keys for AI assistants:</b> each key's name, when it was made and last used, and a scrambled copy of the key that can't be turned back into it. Making and revoking keys goes in the audit log.</li>
      <li><b>Uploaders:</b> their names and notes, and their latest status (when they last checked in, clock difference, software version, how many times are waiting to send).</li>
      <li><b>Apturo Uploader on a phone:</b> the times it records, the phone's name and model, and its status. The camera's pictures are never sent here. They stay on the phone, and the app deletes any more than a day old when it opens (or all of them with Settings → Delete all pictures). The app has no adverts and no tracking.</li>
      <li><b>Rate limits:</b> counts of attempts from each internet address, to slow down abuse. They're kept only until the limit resets (minutes, at most a day).</li>
    </ul>
    <p><b>AI assistants.</b> If you connect an AI assistant such as Claude with one of your keys, what it reads (your events, start lists, competitors' names and times) is sent to that assistant's company and handled under its terms, not these. Only connect one if your race's organisers are happy with that.</p>
    <p>There are no adverts, no tracking and no analytics. The only cookie is the one that keeps you signed in. Email is sent only for invitations, sign-ups and account recovery.</p>
    <h2 class="h2">Who can see it</h2>
    <ul>
      <li>An event, its start lists and its times: only the people on it (its leads and officials).</li>
      <li>Sites, uploaders and organisations are shared: everyone signed in can see them, with the names of uploaders' admins. Which events are live on an uploader is shown with the event's name and its lead's name.</li>
      <li>Your email is seen by people you work with on events and uploaders, and by the site's operators.</li>
      <li>Operators (the people who run this site) can see everything, to keep it working and to help when something goes wrong.</li>
    </ul>
    <h2 class="h2">How long</h2>
    <ul>
      <li>Your account: until you delete it.</li>
      <li>Signed-in browsers: ${p.sessionDays} days after the last sign-in, or until you sign out.</li>
      <li>Invitation and recovery links: removed 30 days after they're used or expire.</li>
      <li>The audit log: ${p.auditKeepDays} days, then removed automatically. It can't be changed before then, so it can be trusted when something needs checking.</li>
      <li>Raw times from timing devices: ${keep} days, then removed automatically, unless an event still in use needs them.</li>
      <li>Races: once an event has had no activity for ${keep} days it's archived. Its start lists, each run's start, finish and elapsed time, and the history of changes are kept, so results can be checked later; splits and the raw times go. Ask ${contact} if an event should be removed. Changing a name on a race sheet keeps the old one in the event's history.</li>
    </ul>
    <h2 class="h2">Removing your data</h2>
    <p>${local ? 'Ask whoever runs this computer.' : 'Delete your account from the <a href="#/account">Account</a> page.'} That removes your email address, passkeys and signed-in browsers straight away. Your name stays on the changes you made to races, because the race history needs to show who did what. Audit-log entries stay until they're ${p.auditKeepDays} days old.</p>
    <p>To see what's kept about you, or with any other question, contact ${contact}.</p>`
  : `
    <h1>Terms of use</h1>
    <p>${site} is free race-timing software. Using it means you agree to these terms. Questions: contact ${contact}.</p>
    <ul>
      <li><b>Keep a backup.</b> Timing can fail: a device, a beam, the network or this site. Run races with a backup (for example, hand stopwatches) and check results before they're published. The software is provided as is, without any warranty, and nobody running it is responsible for lost or wrong times.</li>
      <li><b>Only what's yours to enter.</b> You're responsible for what you enter, and for having permission to enter anyone else's details.</li>
      <li><b>Play fair.</b> Don't try to get into other people's events, disrupt anyone's race, overload the site, or invite people who don't want to be invited.</li>
      <li><b>Accounts can be removed</b> if they break these terms. Operators can see and change everything, to keep the site working.</li>
      <li><b>Changes:</b> these terms can change; the current version is always on this page.</li>
    </ul>
    <p>The software is open source under the MIT licence. The <a href="#/privacy">privacy</a> page says what's kept and for how long.</p>`;
  app.innerHTML = `<div class="legalpage"><p class="crumbs"><a href="#/">Back</a></p>${body}</div>`;
}
