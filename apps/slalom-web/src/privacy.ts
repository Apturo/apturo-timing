/**
 * The slalom app's privacy page (`#/privacy`), in plain words: what it keeps about paddlers
 * (many of them children), who sees it, and how to remove it. It uses the app's own settings
 * from /v1/info; whoever runs the app can point to their own page instead with PRIVACY_URL.
 */
import { app, esc } from './shell.js';

interface Privacy { contact: string | null; privacyUrl: string | null; sessionDays: number; ledgerPrivacyUrl: string | null }
interface Info { mode: 'local' | 'network'; privacy?: Privacy }

let info: Promise<Info | null> | null = null;
const load = () => (info ??= fetch('/v1/info').then((r) => r.json() as Promise<Info>).catch(() => null));

/** A link to the privacy page: the app's own, or the one it's set to point to. */
export async function privacyHref(): Promise<string> { return (await load())?.privacy?.privacyUrl ?? '#/privacy'; }
export const privacyLink = (text = 'Privacy') => `<a href="#/privacy" data-privacy>${esc(text)}</a>`;
/** Point privacy links at the app's own page or the one it's set to (call after drawing). */
export function fixPrivacyLinks(root: ParentNode = document): void {
  void privacyHref().then((href) => {
    if (href === '#/privacy') return;
    for (const a of root.querySelectorAll<HTMLAnchorElement>('a[data-privacy]')) { a.href = href; a.target = '_blank'; a.rel = 'noopener'; }
  });
}

const contactHtml = (c: string | null) => !c ? 'the people who run this app'
  : /^https?:\/\//.test(c) ? `<a href="${esc(c)}" target="_blank" rel="noopener">${esc(c)}</a>`
  : c.includes('@') ? `<a href="mailto:${esc(c)}">${esc(c)}</a>` : esc(c);

export async function privacyPage(page: (body: string) => string): Promise<void> {
  const i = await load();
  if (i?.privacy?.privacyUrl) { location.replace(i.privacy.privacyUrl); return; }
  const p: Privacy = i?.privacy ?? { contact: null, privacyUrl: null, sessionDays: 14, ledgerPrivacyUrl: null };
  const local = i?.mode === 'local';
  const contact = contactHtml(p.contact);
  document.title = 'Privacy';
  app().innerHTML = page(`<article class="prose flex flex-col gap-3">
    <h1 class="font-display text-3xl font-semibold">Privacy</h1>
    <p>This app runs canoe slalom races: entries, start lists, timing, penalties and results. This page says what it keeps about paddlers and the people who enter them, who can see it, for how long, and how to remove it.${local ? ' This copy runs on a computer at the course, so everything below stays on that computer, and nobody has an account on it.' : ''}</p>
    ${p.ledgerPrivacyUrl ? `<p>You sign in with an Apturo account. Your account (name, email address, passkeys) is kept by Apturo's ledger, and <a href="${esc(p.ledgerPrivacyUrl)}" target="_blank" rel="noopener">its privacy page</a> covers it.</p>` : ''}

    <h2 class="font-display text-xl font-semibold">What's kept</h2>
    <ul class="list-disc pl-6">
      <li><b>Your paddlers:</b> you, and children you enter. For each: name, date of birth, men's or women's, club, and how their name is shown. The date of birth is used only to suggest which classes they can enter.</li>
      <li><b>Entries:</b> which paddler entered which class of which event, when, who entered them (the account's name), and withdrawals.</li>
      <li><b>Races:</b> start lists (bib, name, club, class, start time), times, penalties (each judge's marks with their name), results, and the history of every change with who made it.</li>
      <li><b>Emails:</b> the email address on your Apturo account is used only to tell you about your own entries: when you enter, when the organisers change or withdraw an entry, and when the start list is out. No newsletters, nothing else.</li>
      <li><b>Signed-in browsers:</b> a scrambled copy of each sign-in, which lasts ${p.sessionDays} days.</li>
      ${local ? '' : '<li><b>Keys for AI assistants:</b> each key\'s name, when it was made and last used, and a scrambled copy that can\'t be turned back into the key.</li>'}
      <li><b>Rate limits:</b> counts of attempts from each internet address or account, to slow down abuse, kept only until the limit resets (minutes).</li>
    </ul>

    <h2 class="font-display text-xl font-semibold">Who can see it</h2>
    <ul class="list-disc pl-6">
      <li><b>Gate judges</b>, on their phones, see the bib, name and class of the boats in the run being raced, and penalties. If the race hides names from the public, crowd judges don't see them either.</li>
      <li><b>Anyone</b>, without signing in, sees a published event's page: its details and classes, the entered list (name, club and class) and, once the organisers put it up, the start list (bib, start time, class, name and club). As the race happens it shows the results: bib, name, club and class with each run's time, penalties and place. Search engines are asked not to index them.</li>
      <li><b>When an event hides names</b> (a junior race, say), its page shows only how many have entered each class, and its start list and results show bib, club and class.</li>
      <li><b>Names can be shortened everywhere:</b> choose "first name and initial" for a paddler, and every event shows them that way.</li>
      <li><b>The event's organisers</b> see its entries (name, club, class and who entered them). <b>They never see dates of birth or email addresses.</b></li>
      <li><b>A laptop at the course:</b> organisers can download a race to time it on a laptop. That brings its details, classes, entries and start list, never dates of birth, email addresses or accounts. That copy is on the organisers' laptop and is their responsibility.</li>
      <li><b>AI assistants:</b> an organiser can connect one, such as Claude, to their races. What it reads there (start lists and results, with names and clubs) goes to that assistant's company, under its own terms. It never gets dates of birth or email addresses.</li>
      <li><b>Only you</b> see your paddlers' dates of birth.</li>
      ${local ? '' : '<li><b>The people who run this app</b> can see everything, to keep it running and to help when something goes wrong.</li>'}
    </ul>

    <h2 class="font-display text-xl font-semibold">Children</h2>
    <p>Many paddlers are children. A parent or guardian adds a child as one of their paddlers and enters them; a child doesn't need an account. Organisers of junior races can hide names, and any paddler can be shown by first name and initial. When a child is old enough for their own account, a transfer code on Your paddlers moves them, with their entries, to it.</p>

    <h2 class="font-display text-xl font-semibold">How long, and removing it</h2>
    <ul class="list-disc pl-6">
      <li><b>Delete a paddler</b> on Your paddlers: their date of birth and details are deleted at once. Their name stays on start lists and results already made, as on a printed results sheet.</li>
      <li><b>Delete your Apturo account</b>${p.ledgerPrivacyUrl ? ' (on the ledger\'s Account page)' : ''}: within an hour this app deletes all your paddlers' dates of birth and details and forgets your account. Names on races already made stay.</li>
      <li><b>Races</b> (entries, start lists, times, penalties and results) are kept as the record of the race. A race's lead can delete it, with everything in it.</li>
    </ul>

    <p>There are no adverts, no tracking and no analytics. The only cookie is the one that keeps you signed in.</p>
    <p>Questions about your information, or to have something removed: ${contact}.</p>
  </article>`);
}
