# Ledger console

The ledger's own web page and the **first release**: a race sheet for matching start and finish impulses to bibs and copying elapsed times into Excel, and a beam activity view for testing.

It is built from the clickable mock-up in [`mockups/race-sheet.html`](../../mockups/race-sheet.html) and behaves the same way, but everything is stored in the ledger and shared live between screens.

## What works

- **Events**: list (newest first, searchable, upcoming / in progress / finished / live), create, copy setup from an earlier event, finish (read-only) and reopen.
- **Uploaders** (top right): one per timing device. In network mode, add one by typing in the **pairing code** its uploader shows (or open the link it prints); in local mode they appear by themselves when they start. Registering with a key (shown once) is still there for scripts and older setups. Each shows its **status**, refreshed every 5 s without reloading: online (checked in within 90 s) or offline since when, whether it can reach its device, its clock against real time, its last impulse and which event it's live on. **Identify**: break a beam, press a button, or press **Send a test impulse** in Apturo Uploader, and the uploader it belongs to comes to the top. Search, and clone anyone's. Its admins see its **impulses** as they arrive (newest first, the latest 100: the Timy's number, channel, Timy time and when the ledger got it; test impulses greyed), change its details, admins and keys, the sites it's used at, and can connect a new or replacement computer to it with a pairing code.
- **Sites** (top right): places where events are held, with **configurations** (uploaders and columns, channels in priority order; type a channel and press Enter, or start from the Shed preset). Edit a configuration, see its history and restore an old version, copy it to another site, or make one from an event. While an event at the site is in progress, only people on that event can change its configurations.
- **New events** start from a site configuration (their own copy, so changing the site later doesn't touch them), an earlier event, or a fresh setup.
- **Uploaders per event**: the likely ones first (used at the event's site, yours, your organisations', online or recently active), each with its status, a search for the rest, a warning when one is live on another event, and **Identify** (break a beam: the uploader it belongs to is highlighted and ticked). In local mode an event with none chosen gets every uploader's impulses; in network mode it gets none. Making a set live while another of **your** events is live on the same uploader offers to stop the other; other people's events are never stopped, you're just told.
- **Ready check** (shown until a set first goes live; the Ready check button brings it back): each uploader online and reaching its Timy, their clocks agreeing (within 0.05 s, or how far apart and "sync the clocks"), every channel in every column fired in the last three hours (each lights up as it fires, so walking the course is the beam test), any device impulses an uploader never received ("missed impulses #1–#12", to recover from the Timy), and which set goes live. Green means go; amber items say what to do.
- **Swap…**: if an uploader fails mid-race, swap in a spare in one step. Its columns use the spare's channels from then on, the failed one's earlier times stay where they are, and Undo swaps back.
- **Sets of runs** with tabs, Make live and a red Stop (if boats seem to be on the course when a set goes live, an amber note says so: their split and finish times may land on its first rows, to void there), start lists pasted from Excel (bib, and optionally the competitor's name, start time and run label; with a header row the columns are taken from it, first name and surname can be separate, and other columns such as Club or Class are ignored), append or replace-rows-without-times, duplicates skipped.
- **Race sheet**: start, split and finish columns with channel priority lists (primary › backup › button), crossings within 1 s, cell colours for backup, button and keyed-in times, markers for the next time, click a cell to move the marker (skipped boats show DNS), void, drag to move or swap, Recover time with every channel's time (the times around that boat; Show all lists the rest), key in a backup time (time of day or run time), unpin, order warnings, DNS/DNF, names (a Name column once a set has any; correctable even on locked rows), run labels and reruns, move or remove rows, lock on copy, Copy and Copy all (tab-separated, with a header row, and names when the set has them), auto-hide copied rows, rename, reorder, hide and re-role columns, Shed preset and One column per channel.
- **Undo** reverses your own last change (Ctrl or Cmd+Z), including changes your AI assistant made with your key (or, in local mode, under your name via MCP). Making a set live, stopping, finishing and reopening can't be undone, because they decide which set impulses went to.
- **Apturo's link** (only where turned on: Apturo's hosting, through `site.json` beside the console or the ledger's `PROMOTION=apturo`): one quiet line linking to Apturo at the foot of the sign-in, account-link and events pages, and a small card on the "Starting" screen while a sleeping ledger wakes. Never on an event's pages.
- **Beam activity**: a tile per channel and a log of every impulse, with gaps, the column it maps to and the set it went to; optional beep. **Test impulses** (channel `TEST`, flag `test`, from an uploader's Test button) show here with a dashed tile, and in the ready check ("its route to this event works"), but never on a race sheet: no column, placement, Recover time or results ever see them.
- **Several screens at once**: every change is sent to the ledger and comes back to every open screen over one event stream. Each change records the name typed in "Your name".

## Running it

The page can also be served on its own, from any static host, as Apturo's hosted ledger does: the ledger runs with `LEDGER_CONSOLE_DIR=none`, and the page's files sit in front of the same address. Then, if the ledger is asleep (hosted ledgers stop when nobody's using them), the page shows **Starting the ledger** and wakes it. A race sheet left open when it goes to sleep says **the ledger is asleep** with a **Wake it** button, and reconnects when it's back. It doesn't wake the ledger by itself, so an open page can't keep it running. Refreshes the page makes on its own (statuses on the Uploaders page and the ready check) are marked so they don't count as someone using the ledger.

The ledger serves the built page at `/`, so one program on the course laptop gives both:

```sh
pnpm build
DATABASE_URL=postgres://ledger:ledger@localhost:5433/ledger node apps/ledger/dist/main.js
open http://localhost:3100
```

For development with instant reloads, run the ledger as above and `pnpm --filter @apturo-timing/ledger-console dev` (Vite on port 5173, passing `/v1` to the ledger).

**Your name first.** The page asks for your name before anything else; it's remembered on that device, shown at top right with a Change button, and recorded against every change. In local mode, if exactly one race is running, the page then opens it; otherwise it shows the event list.

**Network mode.** People sign in with a passkey instead of typing a name. The first operator opens the setup link the ledger prints at start-up. **Account** (top right) lists your passkeys (add, rename, remove; the last one can't be removed) and the browsers you're signed in on (sign any of them out), and lets you change your name. **Keys for AI assistants** makes, lists and revokes keys for Claude and other MCP clients (shown once, with set-up lines; read-only option; see [docs/mcp.md](../../docs/mcp.md)). Adding a passkey or a key asks you to confirm with an existing one first if you signed in more than 10 minutes ago.

- **Sign up** (when the ledger has `SIGNUP=open`): the sign-in page asks for a name and email and sends a link to finish the account with a passkey.
- **Organisations** (top right): tags for finding things, such as a club's uploaders. Create one or tag yourself in; uploaders show their admins' organisations and yours come up first when choosing uploaders. Only an organisation's creator renames it; operators rename, merge and delete. They give nobody access to anything.
- **Delete your account** (Account page): needs a recent sign-in, and isn't possible while you're the only admin of an uploader or the only lead of an event.
- **People** (operators, top right): invite someone by email as a user or an operator; the link is shown too, to copy and send another way if the email doesn't arrive or couldn't be sent. Pending invites can be resent or cancelled. Change anyone's role (the site always keeps one admin), send a recovery link, remove someone (signed out everywhere and can't sign in; their name stays on their changes) and restore them. **Audit log** (linked from People): sign-ins, invites, role changes, event people, uploaders, keys and sites, newest first, with the address they came from.
- **Events in network mode**: the list shows the events you're on (operators can switch between **Your events** and **All events**), grouped as Running now, Upcoming, Earlier (not finished) and Finished, with your role. Each event's "today" is in its own time zone (its site's, or the creator's browser's), so a race in another country lands in the right group; the zone is shown when it isn't yours. Running now also keeps an event that was busy in the last 12 hours, for overnight races. Leads can **Edit** an event's name, date and time zone (next to its name). **Invitations** to events from people you haven't worked with appear at the top of the list to accept or decline; the people picker on an event only lists people you've worked with. **Privacy** and **Terms of use** pages (`#/privacy`, `#/terms`) are linked from the sign-in screen, sign-up and Account. A new event's date defaults to today at the chosen site. Whoever creates an event leads it. **People** on the event page lists its leads and officials; leads add someone on the site (they're emailed) or anyone by email (they get an invite and join the event when they make their account; only operators see the link, others' invites go by email only), change roles and take people off. Only leads (and operators) see Finish and Reopen. Someone taken off an event is sent back to the list.
- **Invite links** open a page to enter your name and create a passkey. The account uses the address the invite was sent to.
- **Lost your passkeys?** on the sign-in page emails a link (30 minutes, works once) that adds a new passkey to your account and signs you in. The page says the same thing whether or not the address has an account.

Scripts can still use the admin token: open the page once as `http://host:3100/?token=<admin token>`; the token is kept for that browser tab only.

To try it without hardware, run the [Timy simulator](../../tools/simulators) and the [uploader](../uploader) (see the uploader README).

## Not done yet

- Penalty judges joining an event by QR code: comes with penalty entry.
- Clock: the page shows this computer's clock, and running times assume the Timy is synced to it.
- Column presets are fixed (Shed preset); saving your own presets isn't built. A new event can copy another event's columns instead.
- Channel lists typed in the channel dialog use the column's (or the event's first) Timy; columns mixing two Timys need the portable-box setup, which hasn't been designed into this dialog yet.
- No browser tests yet; the logic is tested in `packages/race-sheet` and the API in `apps/ledger/test/console.e2e.test.ts`.

The ledger serves the page with a strict Content-Security-Policy: no inline `<script>` or `<style>`, and no `on…=` handler attributes (inline `style=` attributes are fine). Everything put into the page's HTML goes through `esc()`.
