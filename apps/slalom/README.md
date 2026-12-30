# Slalom app

Canoe slalom race control: events, classes, start lists, times, penalties from judges' phones, totals, ranks and results. Everything sport-specific that the ledger deliberately doesn't know.

It's its own app with its own database, and a plain client of the ledger's API: it reads impulses with a read-only key and stores everything else itself. The ledger can be Apturo's online one while this app runs on a laptop at the course, or both can run in the same place. See [the plan](../../docs/slalom-plan.md) and [the screen brief](../../docs/slalom-ui-brief.md).

**Working**, and hosted by Apturo at [slalom.apturo.app](https://slalom.apturo.app) (see [the hosting plan](../../docs/hosting-plan.md#the-slalom-app-beside-it)). It covers a race from entries to final results, and its pages are in [`apps/slalom-web`](../slalom-web/README.md). Still to come: printed checklists, enquiries and protests, sending results back from a race timed on a laptop, team events, and the start clock and display boards.

### Times: the placer

The app follows its ledger's impulses (`GET /v1/impulses/stream` with the read key), from the last one it handled (`ledger_cursors`), so a restart misses nothing and handles nothing twice. It keeps its own copy of the impulses its events use, so results never depend on the ledger keeping them.

Each impulse is handled once, in ledger order, by the **placer**, the only thing that makes automatic placements:

- It joins a **crossing** if one at the same timing point began within 1 s and doesn't have that channel yet (main, backup and manual, whatever the device). The cell takes the highest-priority channel that fired, and a manual time is upgraded to the main or backup one if its impulse arrives a moment later, unless a person changed the cell since.
- A new crossing goes on the boat the **race sheet's placement rule** picks (`nextRow` from `packages/race-sheet`, the same code the ledger console uses): a start on the first boat after the last start, a split or finish on the earliest boat that started before it and has no time there. A marker a person moved wins, once. While no set is live, or the point is paused, times go on no boat but are kept for Recover time.
- Times stay where they landed: reordering boats, DNS/DNF and other changes never move them.
- Times of day sit on the event's **running clock** (from the first impulse and when it was received), so events can run past midnight.

People fix times with single-cell changes, each checked against the version they saw: **False time** (void; the cell stays open for the real time), **×** (empty the cell and keep automatic times out), **move** (drag to another boat; swaps if it has a time), **Recover time** (any crossing at the point, or another channel of one; swaps with another boat, or voids the time that was there), and **key in** (a time of day or a run time; replaces the time there). **Undo** takes back your own last change (every cell it touched), if nobody has changed those cells since. Elapsed times are worked out when read, exactly, and say `hand` when a keyed-in time is in them.

### Penalties and results

**The last entry for a gate is its penalty** (0, 2 or 50), whoever made it: that's the usual way, and how every race starts. A race's lead can turn on **crowd judging** instead (`crowdJudging` on the event): then any number of people mark the same gate, and what most of them marked counts. Either way each person's entry is kept in a row of its own (`penalty_marks`, run × gate × judge) and every change is in the history, so turning crowd judging on or off only changes how the entries are read. Everything else is worked out when read, with the rules in [`packages/slalom-rules`](../../packages/slalom-rules):

- **A gate's penalty** is the last entry. Emptying a gate leaves it unmarked, and **Undo** of an entry brings back the one before it, unless someone has entered the gate since. With crowd judging it's what most people marked; on a tie the lower value counts and the gate is flagged.
- **Pen** adds up the gates (unmarked gates count as 0 until marked); **Total** is Elapsed plus Pen, exact; **rank** is within each class, per run; DNS, DNF and DSQ have none.
- **Outstanding gates:** once a boat has gone past a section (it has finished, or a later section has marked it), that section's unmarked gates are outstanding, and its total is provisional until they're marked.

### Judges' phones

Judges need nothing installed. A race's **judging code** (a link and QR code, made by a lead in Setup › Penalties) opens a page that only enters penalties, `#/judge/<code>`. The judge chooses a section, or the gates they can see, and taps 0, 2 or 50.

- The code gives the phone a **pass** for that race's penalties and nothing else: the judge isn't one of the race's people, and can't open the run sheet, times or setup. A new code, or stopping judging, ends every pass; the penalties stay.
- With crowd judging on, a name is enough. Otherwise judges sign in with Apturo first. On a laptop in local mode a name is always enough.
- Each tap is kept on the phone, with its time, until the app has it, so a late one never replaces a newer entry. The page has to stay open while there's no signal.
- The officials' **Judging** tab shows the gates that need someone (judges disagree, or a boat has gone past unmarked), takes an official's **ruling**, and shows who is judging each section now.
- **Rest clear** on the run sheet gives 0 to every gate of a boat with nothing entered, for penalties read off paper.

### Locking

Once a run's results are settled a lead **locks the run**, and when they all are, **the race**. Nothing in it can change until a lead unlocks it: database triggers refuse the change whoever asks (409), so officials, phones, arriving times, Undo and assistants are all covered. A live run has to be stopped first. Penalties that arrive after the lock aren't counted, and the judge's phone lists them. See [the plan](../../docs/slalom-plan.md#locking-built-26-december-2026).

### Network mode: Sign in with Apturo

In network mode people sign in with their **Apturo account**: their account on the ledger, with the same passkeys. The ledger is the sign-in provider (OpenID Connect), so the app keeps no passwords or passkeys of its own:

- **Connecting the app** is the same step as letting it read impulses. In the ledger's console, under **Connected apps**, make a read-only key, give the app's address, and tick that it may look after uploaders for people. The key is `LEDGER_KEY`, and it's also the app's secret for signing people in, so there's nothing else to set. Apturo's own hosted app uses the ledger's `LEDGER_READ_TOKEN`, with the ledger's `READ_TOKEN_APP_URL` set to the app's address.
- **Signing in:** *Sign in with Apturo* goes to the ledger, which signs the person in with a passkey if they aren't already, and sends them straight back. The app checks the answer (PKCE, a state tied to the browser, a nonce, and the ID token's signature) and keeps its own sign-in (a cookie; only a hash of it is stored) for `SESSION_DAYS`.
- **Who is on a race:** whoever makes a race is its **lead**. A lead makes an **officials' link** (in Setup › Officials) and sends it to the timing shed. Judges have a code of their own (see [Judges' phones](#judges-phones)). Anyone signed in who opens it joins as an **official**. The link is only shown when it's made. A new one replaces it, and the old one stops working. People see only the races they're on. Officials run the race; leads also manage its people and details, and delete runs or the whole race. A race always has a lead. Apturo operators (the ledger's admin role) can open every race, for support.
- **Looking after uploaders and sites:** signing in also asks the ledger for permission to look after the person's uploaders and to change sites (its `uploaders` and `sites` scopes), so they can be added and changed from this app as that person. The app's own key stays read-only. The permission lasts 14 days at most, and the app gives it up when they sign out. It's stored encrypted with a key made from the browser's sign-in cookie, of which the app keeps only a hash, so a copy of the database can't use it. A ledger too old to know the permission still signs people in.
- Each person is told apart by their account, not their name, so two officials called Sam each have their own gate marks and Undo.
- Changes must come from the app's own pages (the `Origin` header), on top of SameSite cookies.

### The event page and the public events list

Every race can have a **public page**, one link (and QR code) for its whole life: its details, then entries, the start list and results as they happen. Its leads write it under **Public page** (`#/events/<id>/page`):

- **Details:** name, first and last day, time zone, venue and map link, about, programme, fees and how to pay, and contact. They're saved together, under the event's version, so a lead's save never quietly overwrites another's: the second save is refused and shows what's there now.
- **Entries:** whether paddlers enter online, and the day entries close (two weeks before by default, at the end of that day where the event is held). **Hide names** is for a junior race, say: the public page then shows how many have entered each class, and only bibs, clubs and classes on the start list and results.
- **Classes:** ready-made ICF and national classes ([`packages/slalom-rules`](../../packages/slalom-rules)) know who can enter them; a class pasted in a start list with a ready-made name gets its rule too. Leads can add their own, with a boat, who it's for, age limits counted by the year or on the day, and a limit on numbers.
- **Publish** puts it on the public events list (`#/events`) at a short address (`#/e/<slug>`, made from the name and year). It needs a date and a venue. Until then it's a draft that only the event's people can preview (`#/preview/<id>`).

Anyone can see the events list and published pages without signing in (`GET /v1/public/events`, `GET /v1/public/events/:slug`).

### Your paddlers (network mode)

People who race register once with their Apturo account, under **Your paddlers** (`#/paddlers`): themselves, and any children they enter. Each has a name, club, date of birth, what they usually race (ticks for K1 women, K1 men, C1 women, C1 men and C2 mixed: most tick one; never both women's and men's, which also decides women's or men's classes), and how their name is shown in public (in full, or first name and initial). The date of birth is only for suggesting classes; organisers never see it, and it never leaves the hosted app. Changes from two devices at once are refused like any other (the second sees the first's).

- **Move to their own account:** a one-time code (a week, used once) moves a child to the account they sign in with, details and entries included.
- **Deleting** a paddler clears their date of birth and details; their name stays on start lists and results already made.
- **Deleted Apturo accounts:** once an hour the app asks the ledger which accounts were deleted since last time (`GET /v1/read/deleted-accounts`, ids only) and deletes what it keeps about those people: their paddlers' dates of birth, their sign-ins and their places on events.

API: `GET|POST /v1/me/paddlers`, `PUT|DELETE /v1/me/paddlers/:id`, `POST /v1/me/paddlers/:id/transfer`, `POST /v1/me/paddlers/claim`.

### Entering

While entries are open, paddlers enter on the event's public page, signed in with their Apturo account: each of **your paddlers** is offered the classes they can enter (by age, counted as each class says, and men's or women's classes), narrowest first. In each boat they usually race, the class that fits them is ticked, even the first time: the class they raced at their last event if it still fits, otherwise the narrowest (moving up an age group once they've outgrown one). A C2 needs a partner: another of your paddlers, or a name. A crew shows on both paddlers, and either can withdraw it. They can withdraw until entries close. On the event's page, **Your paddlers** comes straight after the title: each paddler with their classes, **Change** (withdraw, or enter another class) or **Enter <name>**; once the start list is on the page, their bib and start time (`run` on each of `/yours`' entries, null until then).

The server refuses anything else, whatever the page sends: closed entries, a class the paddler can't enter, a full class (one entry at a time per event, so limits hold), someone else's paddler.

The **entered list** on the public page shows names as each paddler chose (in full, or first name and initial), club and partner, class by class; with **hide names** only the numbers.

**Organisers** (`#/events/<id>/entries`, for the event's people; changes by its leads) see everyone in one table (bib, name, class, start, club, who entered them; in start order once there's a start list), withdrawn entries below, never a date of birth. Three short cards above say where entries, the start list and the timing laptop are up to. Leads **Add an entry** for someone with no account (a name and class; marked **late** after entries close; limits don't stop them), and each row's **More** menu moves an entry to another class, withdraws it or brings it back (each under the entry's version), or adds it to the start list.

**Emails** (network mode) go to the account that entered: when someone is entered (one email for the classes entered together), and when the organisers withdraw, move or bring back that entry. Entries organisers typed in have no account, so no email. Sending never makes the change fail; a failure is logged.

API: `GET /v1/public/events/:slug/yours`, `POST /v1/public/events/:slug/entries`, `DELETE /v1/public/events/:slug/entries/:id`; `GET|POST /v1/events/:id/entries`, `PATCH /v1/events/:id/entries/:entry`.

### The start list from the entries

Once entries are in, a lead makes the first start list from them (**Make the start list…** on Entries, `#/events/<id>/start-list`), as a new set on the run sheet: the classes in start order (ticked and moved up or down), each class drawn or in the order people entered, the first bib and bibs to skip, the first start, the interval and an extra gap between classes. A live preview shows every start and warns when one paddler's starts are too close together (10 minutes by default: Ben Carter in K1M and C1M). The draw has a seed, so what's made is what was previewed. Registered paddlers go on it as copies (name, club, how their name is shown; never a date of birth); a C2 crew is one start-list paddler named for both. It's made once per event; change anything on the run sheet afterwards.

A **late entry** goes on with **Add to start list**: after the last start of its class, with the next free bib, so nobody else's bib or start time moves. Its start time is the class's last plus the usual interval (the commonest gap within a class); the organiser is told when that isn't before the next class starts.

**Put it on the event page** shows it there, live from the run sheet: bib, start time, class, name as each paddler chose it, club (no names when the event hides them). The first time, everyone who entered with an account is emailed their paddlers' bibs, classes and start times.

API: `POST /v1/events/:id/start-list/preview`, `POST /v1/events/:id/start-list`, `POST /v1/events/:id/start-list/publish` (`{ published }`), `POST /v1/events/:id/entries/:entry/place`.

### Timing on a laptop: downloading a race

Entries happen on the hosted app, but club races are often timed by the slalom app on a laptop at the course. On the hosted race's Entries page, a lead opens **Timing on a laptop** and makes a **download link** (shown once; making a new one stops the old one, and only its hash is kept). On the laptop, **Download a race** (on the races list) takes the link and makes the race: details, classes with their rules, the entries (name, club, class, how each name is shown, and who entered them) and the start list once it's made. **Never dates of birth, email addresses or accounts.**

**Get latest entries** (on the laptop's Entries page) downloads again: new entries are added, entries withdrawn online are marked withdrawn, and the start list comes over if it was made since. Nothing on the run sheet moves; a late entry goes on with Add to start list as usual. From then on the laptop is the race. The hosted event page says it's timed on a laptop, and the start list is published (and emailed) from the hosted app, never from the laptop.

The laptop only fetches addresses shaped like a download link (`https://…/v1/download/sd_…`, or `http://` on this computer), with a 15 s limit and no redirects.

API: `POST /v1/events/:id/download-link` (hosted, leads), `GET /v1/download/:token` (anyone with the link), `POST /v1/downloads` (`{ link }`), `POST /v1/events/:id/download-again`.

### Privacy and limits

Many paddlers are children, so the app's **privacy page** (`#/privacy`, linked at the foot of every page in network mode, from the Enter screen and from Your paddlers) says in plain words what's kept, who sees it and how to remove it: dates of birth only for suggesting classes and never shown to organisers, in emails or in laptop downloads; public entered lists and start lists, hidden names and first-name-and-initial; deleting a paddler or an Apturo account. `PRIVACY_CONTACT` (an email address or a web page) says who to ask; `PRIVACY_URL` points to your own page instead. Accounts themselves are covered by the ledger's privacy page, which this one links to.

API responses carry `X-Robots-Tag: noindex, nofollow`, so search engines don't index entered lists or start lists.

**Rate limits** (counts in `slalom.rate_limits`, shared by every process): public event pages 600 per 5 minutes per address (a whole club may share one at the course), entering and withdrawing 60 per 15 minutes per address, changing your paddlers 60 an hour per person, transfer codes 10 tries per 15 minutes per person, and download links 60 per 15 minutes per address. `RATE_LIMITS=off` is for tests only.

### How changes work

Every value people can change is a **cell with its own version**: a run's bib, class, start time, run label, status, note and place in the start order each have one, and a competitor's name and club are their paddler's (so they change on all their runs). A change names the cell, the new value and the version you saw:

- **It matches:** saved, with a row in `cell_history` (who, old, new, when), which is never changed.
- **Someone changed it since:** 409 with the cell's current value, who set it and when ("Bob set Aroha Ngata's bib to 15 a moment ago"). Nothing more is offered: look, then change it again if you still want to.
- **The same value as now:** a success (a resend, or two people making the same fix).

Two people changing different cells, even on the same run, never wait for or conflict with each other. Changes to many runs at once (Bibs…, Start times…, Delay from here, removing a run) send the newest history number your screen had (`seen`), and are refused if anyone else changed one of those cells after it.

## Running it

```sh
pnpm db:up                    # Postgres for development (port 5433)
createdb -h localhost -p 5433 -U ledger slalom   # once (password: ledger)
pnpm --filter @apturo-timing/slalom build
DATABASE_URL=postgres://ledger:ledger@localhost:5433/slalom \
LEDGER_URL=http://localhost:3100 \
node apps/slalom/dist/main.js
```

| Variable | Default | |
| --- | --- | --- |
| `DATABASE_URL` | | Required. The slalom app's own database (schema `slalom`) |
| `LEDGER_URL` | | Required. The ledger it reads impulses from, e.g. `https://ledger.apturo.app` or `http://localhost:3100` |
| `LEDGER_KEY` | | A read-only key made under **Connected apps** in the ledger's console, or the ledger's `LEDGER_READ_TOKEN`. A ledger in local mode needs none. Network mode needs one: the app signs people in with it too |
| `SLALOM_MODE` | `local` | `local`: anyone on the network can use it, after typing their name. `network`: people sign in with Apturo (see below) |
| `SLALOM_PUBLIC_URL` | | Network mode, required: the app's own address, e.g. `https://slalom.example.org` (http only for localhost). It's the address given for the app under Connected apps in the ledger |
| `SESSION_DAYS` | `14` | Network mode: how long a sign-in lasts on a browser |
| `TRUST_PROXY` | `loopback` in network mode | Which proxies to believe about the client's address |
| `MAIL_TRANSPORT` | `log` | Network mode: how emails to paddlers are sent: `log` (development: written to the log and saved in `MAIL_LOG_DIR`), `ses` (Amazon SES) or `smtp` |
| `MAIL_FROM` | | Required for `ses` and `smtp`: the sender, e.g. `Club slalom <slalom@example.org>` |
| `MAIL_LOG_DIR` | a temporary folder | Where `log` saves emails |
| `AWS_SES_REGION` | | Required for `ses`. `AWS_SES_ACCESS_KEY_ID` and `AWS_SES_SECRET_ACCESS_KEY` are optional (otherwise the normal AWS credential chain, e.g. a server role) |
| `SMTP_URL` | | Required for `smtp`, e.g. `smtps://user:password@smtp.example.org:465` |
| `PROMOTION` | `none` | `apturo`: a quiet link to Apturo at the foot of emails (Apturo's hosting) |
| `PORT` | `3200` | |
| `HOST` | `0.0.0.0` in local mode, `127.0.0.1` in network mode | |
| `SLALOM_MIGRATE` | `true` | Apply database migrations when starting |
| `SLALOM_RELEASE` | | Which build is running, shown in `/v1/info` |
| `DATABASE_POOL_MAX` | `10` | |

### Docker

```sh
docker build -f apps/slalom/Dockerfile -t apturo-slalom .      # from the repository root
docker run -p 3200:3200 -e DATABASE_URL=postgres://… -e LEDGER_URL=https://… apturo-slalom
```

The image has the run sheet page in it (`SLALOM_WEB_DIR=/app/web`). Apturo's hosting serves the page from S3 instead (`SLALOM_WEB_DIR=none`), so it can say "Starting" while the app sleeps.

## API

| | |
| --- | --- |
| `GET /health` | `{ ok: true }` when the database answers |
| `GET /v1/info` | `{ app, mode, release, serverTime, ledger: { url, reachable, canRead, mode, release, problem }, activity }`. `problem` says in plain words what's wrong with the ledger link (can't reach it, needs a key, key revoked); a ledger that doesn't answer is asked to wake (Apturo's sleeps when idle). `activity` is the same as the ledger's (`upSeconds`, `sinceImpulseSeconds` for impulses this app's events use, `sincePersonSeconds`, `liveSets`), for hosting that stops the app when it's idle. Requests with `x-apturo-background: 1`, live streams and `/v1/info` don't count as a person |
| `POST /v1/wake` | `{ awake: true }`. Hosting that stops the app when it's idle answers this address itself, and starts it |
| `GET /v1/events` | Events, newest first, each with its venue, runs, boats and how its entries are |
| `POST /v1/events` | `{ name, date?, timeZone?, copyFrom?, fromConfig?: { siteId, configId } }`. `copyFrom` copies another event's timing points, classes and sets (with courses), never runs. `fromConfig` takes the timing points from a site's setup in the ledger (each column but ignored ones, channels in the same order), and the site's time zone; the event remembers the site and the setup's version. Not both. Also its venue, `classes` (names), `raceType` (makes its runs, instead of any copied) or `runs` (a number), `gates`, `entriesCloseDay` and `hideNames`, all made together or not at all; never published |
| `GET`, `POST /v1/race-drafts`, `PUT`, `DELETE /v1/race-drafts/:id` | Your unfinished New races: the answers so far, for you only. Creating the race with its `draftId` deletes it, so pressing Create twice makes one race |
| `POST /v1/events/:id/points/from-config` | `{ siteId, configId }`: the same, for a race that has no timing points yet (409 otherwise) |
| `POST /v1/sets/:id/copy` | Fill an empty set with another's competitors: `{ setId, order?: 'start' \| 'reverse', bibs?, firstBib? }`; 409 if it has boats |
| `POST /mcp` | The MCP server for AI assistants (`src/mcp/`): a person's key in network mode, none on a laptop. See [slalom-assistants.md](../../docs/slalom-assistants.md) |
| `GET`, `POST /v1/me/assistant-keys`, `DELETE …/:id` | Your keys for AI assistants (network mode). The whole key is shown once; only a hash is kept |
| `POST /v1/sets/:id/promote`, `POST /v1/sets/:id/promote/undo` | Fill an empty semi-final or final with who goes through (`promotionList` in `packages/slalom-rules`): how many from each class, who's taken out, start times and order. `expect` refuses it if the results have changed since. Undo takes them out again until the round has a time, penalty or status |
| `GET /v1/public/events/:slug/live/changes` | The live board, for anyone, as server-sent events: `board` with the live run (everything at first, then only the classes that changed, at most twice a second), `gone` if the event is taken off the web. Worked out once per change, however many are watching (`liveBoard` in `packages/slalom-rules`) |
| `GET /v1/public/events/:slug/results` | A published event's results as they happen, for anyone (`raceResults` in `packages/slalom-rules`): the overall result by race type and each run; names left out if the event hides them, empty for a race timed on a laptop |
| `GET /v1/events/:id` | Everything for the run sheet: `{ event, points, classes, sets (with gates and sections), runs (each set in start order), historySeq }` |
| `PATCH /v1/events/:id` | `{ field: name \| date \| timeZone \| crowdJudging, value, version }`. `crowdJudging` (true or false) has its own version, `crowdVersion` |
| `DELETE /v1/events/:id` | Delete a race for good with everything in it: runs, times, penalties, entries, its event page, its history and the names typed onto its start lists (registered paddlers stay). Leads; not while a run is live |
| `POST /v1/events/:id/live` | `{ setId \| null, version }`: make a set live, or stop |
| `POST /v1/events/:id/points`, `PATCH /v1/points/:id`, `DELETE /v1/points/:id?version=` | Timing points: `{ name, role: start \| split \| finish, channels: [{ uploaderId, channel }] }`, channels in priority order. A new one goes in course order (a split before the first finish). A channel belongs to one timing point of a race (409 otherwise). Removing one is refused while a boat has a time there |
| `GET /v1/events/:id/points/fired` | When each of the race's timing point channels last fired in the last three hours (`[{ uploaderId, channel, lastAt }]`, tests left out), for Setup's check that every channel works |
| `POST /v1/events/:id/classes`, `PATCH /v1/classes/:id`, `DELETE /v1/classes/:id?version=` | Classes (K1W, C1M…). A class with runs in it can't be removed |
| `POST /v1/events/:id/sets` | `{ name, course?: { gates: n \| [{ number, kind }], sections: [{ first, last }] }, copyFrom?: { setId, order: start \| reverse, bibs: keep \| fresh, firstBib } }`. Sections split the course in order and cover every gate |
| `PATCH /v1/sets/:id`, `PUT /v1/sets/:id/course`, `DELETE /v1/sets/:id?version=` | A set's name and place; its course (`{ gates, sections, version }`); delete it for good with its start list, times and penalties (leads; not while it's live). If it was made from the entries, its start list comes off the event page and a new one can be made |
| `POST /v1/sets/:id/runs` | Add runs at the end: `{ text }` pasted from Excel (a header row gives Bib, Name, Club, Class, Start, Run) or `{ rows: [{ bib?, name, club?, cls?, sched?, label? }] }`, with `firstBib?` and `missing?` for rows without bibs. New classes are added; the same name and club in an event is one paddler; lines already in the set are skipped |
| `PATCH /v1/runs/:id` | `{ field: bib \| name \| club \| class \| sched \| label \| status \| note, value, version }` |
| `POST /v1/runs/:id/move` | `{ to, version }`: a new place in the start order (0 = first) |
| `DELETE /v1/runs/:id?seen=` | Remove a run |
| `POST /v1/sets/:id/bibs` | Bibs…: `{ fromRunId, first, missing?, seen }` |
| `POST /v1/sets/:id/start-times` | Start times…: `{ fromRunId, first: "10:00", interval: "1:00", seen }` |
| `POST /v1/sets/:id/delay` | Delay from here: `{ fromRunId, by: "2:00" (or "-1:00"), seen }`. Like Start times…, it leaves boats that have started alone |
| `POST /v1/sets/:id/markers/:pointId` | `{ runId?, paused?, version }`: the next time at this point goes on that run (once), or pause/resume the point |
| `POST /v1/times/void` | False time: `{ runId, pointId, version }` |
| `POST /v1/times/clear` | ×: `{ runId, pointId, version }` |
| `POST /v1/times/move` | `{ from: { runId, pointId, version }, to: { … } }`: move, or swap if `to` has a time |
| `GET /v1/runs/:id/times/:pointId/crossings` | Recover time: every crossing at the point in the run's set (and any that arrived while stopped), with its channels, where it is now, and whether it falls between the neighbouring boats' times |
| `POST /v1/times/recover` | `{ runId, pointId, version, crossingId, seq? }` |
| `POST /v1/times/key-in` | `{ runId, pointId, version, time: "10:14:05.31" }` or `{ …, runTime: "1:35.31" }` |
| `POST /v1/events/:id/undo` | Take back your own last change in the event |
| `POST /v1/marks` | `{ runId, gate, value: 0 \| 2 \| 50 \| null, version, device?: shed \| phone }`: a gate's penalty. The last entry counts, and null empties the gate. With crowd judging it's your own mark: null takes it back, and `version` is your mark's (0 if you haven't marked it) |
| `POST /v1/runs/:id/rest-clear` | Rest clear: 0 for every gate of the run with nothing entered |
| `POST /v1/rulings` | An official's ruling on a gate where crowd judges disagree |
| `GET /v1/events/:id/judging`, `POST` / `DELETE …/judging/link` | The race's judging code and the phones judging; make a new code or stop it (leads) |
| `GET /v1/judging/links/:token`, `POST /v1/judging/join` | A judge's phone: what the code is for, and getting a pass with it |
| `GET /v1/judging/race`, `POST /v1/judging/marks` | With the pass (`x-judge-pass`): the boats and gates to judge, and the phone's penalties |
| `POST /v1/sets/:id/lock`, `POST /v1/events/:id/lock`, and `…/unlock` | Lock or unlock a run or the race. Leads |
| `GET /v1/info/uploaders` | The ledger's uploaders this app can read, for choosing a timing point's channels, with the sites each is used at; signed in, each also says whether it's `yours` (you keep it in the ledger) |
| `GET /v1/info/uploaders/:id/channels` | The channels an uploader has sent on lately (from the ledger) |
| `GET /v1/info/sites` | The ledger's sites and their saved setups, for making a race from one |
| `GET /v1/info/fired?after=` | Fire to identify: which uploaders and channels fired after seq `after` in the last two minutes (`{ fired: [{ seq, uploaderId, channel, receivedAt }], lastSeq }`), never their times, test impulses left out. Without `after`, just `lastSeq` to start from. Kept in memory |
| `GET /v1/me` | `{ mode, person: { id, name, email, operator } \| null }` |
| `GET /v1/uploaders`, `POST /v1/uploaders/pair`, `GET /v1/uploaders/fired`, `GET` / `PATCH /v1/uploaders/:id`, `GET /v1/uploaders/:id/impulses`, `POST /v1/uploaders/:id/missed/clear`, `POST /v1/uploaders/:id/admins`, `DELETE /v1/uploaders/:id/admins/:userId`, `DELETE /v1/uploaders/:id/keys/:keyId`, `PUT` / `DELETE /v1/console/sites/:site/uploaders/:id` | The ledger's own uploader routes, with its answers: asked as the person signed in (network mode), or as anyone on the network (local mode with a local ledger; changes need a typed name). Otherwise the list, one uploader and `fired` still answer from the app's read-only key, with `x-uploaders-look-only: sign-in`, `not-given` or `online-ledger` saying why nothing can be changed. Changes then get 403, with `signInAgain: true` when this sign-in has no permission (they signed in before the app asked for it, or it ended) |
| `GET` / `POST /v1/console/sites`, `GET` / `PATCH /v1/console/sites/:id`, `POST /v1/console/sites/:id/configs`, `PUT` / `DELETE /v1/console/sites/:id/configs/:configId`, `GET .../versions`, `POST .../restore` | The ledger's own site routes, asked the same way, except that a setup can't be made from a ledger event. Without permission, the list and one site still answer from the app's read-only key |
| `GET /auth/sign-in?next=`, `GET /auth/callback`, `POST /auth/sign-out` | Network mode: Sign in with Apturo (`next` is a path in this app) |
| `GET /v1/events/:id/people` | Network mode: `{ people: [{ personId, name, role, addedAt, addedBy }], link: { madeBy, madeAt } \| null, myRole, operator }` |
| `POST /v1/events/:id/link`, `DELETE /v1/events/:id/link` | A new officials' link `{ url }` (replacing the old one), or stop it. Leads |
| `PATCH /v1/events/:id/people/:personId`, `DELETE …` | `{ role: lead \| official }`, or take someone off (leads; anyone can take themselves off). A race keeps at least one lead |
| `POST /v1/join` | `{ token }` from an officials' link: join its race as an official. Returns `{ eventId, eventName }` |
| `GET /v1/events/:id/changes` | Server-sent events: `changed` with the newest `historySeq` whenever the event changes (every change made through the API, announced once saved, and every time the placer puts in), so screens fetch it again |

`GET /v1/events/:id` also returns `marks`, `gates` (each marked gate's penalty and votes), `results` (Pen, Total, rank, outstanding gates), `times` (every time cell, with its version, colour (`kind`) and how it got there), `markers` (where the next time at each point will land in each set) and `elapsed`. A time cell that has never had a time has version 0.

Local mode: changes need your name (the `x-actor` header, URL-encoded). Network mode: everything but `/health`, `/v1/info` and `/v1/me` needs a sign-in, every route about a race needs you on it, and changes must come from the app's own pages. `GET /v1/events` lists only the races you're on, each with `myRole`.

## Tests

`pnpm --filter @apturo-timing/slalom test` starts a test ledger and a slalom app, each with a throwaway database on the development Postgres (`pnpm db:up`, or `TEST_DATABASE_URL`).
