# Plan: one shared ledger for everyone

Status: agreed (2026-12-15, entity model 2026-12-20). **Phase 1 built 2026-12-20** (uploaders with admins and clone, identifier, sites and versioned configurations, the in-progress edit rule, events from configurations, the new two-events rule). **Phase 2 built 2026-12-20** (open sign-up with `SIGNUP`, per-person limits, organisations as tags, operator wording, Your events / All events, account deletion). **Phase 3 built 2026-12-21** (pairing codes, self-registration in local mode, check-in and online status, clock check, fire to identify, ready check, swap uploader). **Phase 4 built 2026-12-21** (event time zone and list grouping by it). **Phase 5 built 2026-12-21** (rate limits in Postgres, privacy and terms pages with clean-up, monitoring, security review fixes). Changes the earlier decision "one deployment is one club".

## The idea

The hosted Apturo ledger becomes **one ledger for everyone**. Any club, anywhere, signs up, registers its uploaders and runs its events on it.

**The main goal is that it's easy to use.** Whoever turns up to run a race should be able to pick the course and go, without setting anything up.

Self-hosting stays the same code: a club's own server is a smaller "everyone", usually with sign-up closed. Local mode at the course works as now, with uploaders registering themselves.

## How timing gear actually lives

- **Gear that lives at a course.** At Mangahao the Timys stay at the course, one on the beams and one on the push buttons. Different people run each race. They want to pick "Mangahao" and find everything already set up: which channels are start, finish and splits, primary › backup › button for each, the column names and order. Nothing to configure.
- **Gear that travels.** Portable boxes go to the side of the river, to Kawau one weekend and the Waikato the next. Different people run different boxes at different races.

## Entities

| Entity | Holds | Who can change it |
| --- | --- | --- |
| **User** | name, email, passkeys | themselves |
| **Organisation** | name, who created it | its creator renames it; operators rename, merge and delete |
| User–organisation | users tag themselves into any number of organisations | the user |
| **Uploader** | name, notes, device (information only), keys, status | its admins |
| User–uploader | `isAdmin`: who looks after an uploader | its admins |
| Uploader–site ("used at") | which uploaders are used at which sites | the uploader's admins |
| **Site** | name, location, time zone, notes | anyone |
| **Site configuration** | uploaders + race-sheet layout, versioned | anyone, except mid-race (see below) |
| **Ledger entry** (impulse) | uploader, channel, time, optional identifier, receive times, flags, raw line | nobody: append-only |
| **Event** | a copy of a configuration, sets, rows, placed times, its people | the people invited to it |

There's **no device entity**. The ledger only knows uploaders; what's behind one (an ALGE Timy3, a push button on an Arduino, a phone camera) is a note on the uploader.

### Uploaders

- **One uploader per device.** A Timy and its uploader are one thing to the ledger, and its channels stay the device's own (`C0`–`C7` for a Timy). Mangahao's two Timys are two uploaders. This keeps channels clean and "which box fired" always obvious.
- **Every uploader posts the same format:** channel, device time, the device's impulse number if it has one, flags, the raw line, and optionally an **identifier** (below). How it talks to its device is configured on the uploader's own computer, not in the ledger.
- **Registering:**
  - **Network mode:** a new uploader shows a pairing code (e.g. `K7P-4QX`). A signed-in user types it in the console, names the uploader and becomes its first admin. The uploader receives its key by itself.
  - **Local mode:** an uploader on the course network registers itself and appears in the console straight away ("New uploader: Start box"). Local mode already trusts the LAN.
- **Anyone can see any uploader:** its name, notes, device, status and the sites it's used at. Anyone can add it to an event; that only reads its times.
- **Only its admins can change it:** rename, edit notes and device, set where it's used, add or remove admins, manage keys, retire it. An uploader always keeps at least one admin.
- **Anyone can clone an uploader.** The clone copies its name, notes, device and "used at" sites; it gets its own key and the person cloning is its admin. It never shares the original's key or impulses. If you want an uploader to be different, clone it.
- **Only admins see keys.** Activity view and raw impulses are visible to anyone using the uploader on an event.

### Identifier

Each impulse can carry an optional **identifier**: a short string saying *who* crossed, when the device knows. Timys never send one. A phone camera that reads bib numbers, or an RFID or chip timing mat, would. Anything extra (a confidence score, a photo reference) goes in the existing `meta`.

Later, the race sheet can use it to put a time straight onto the right bib's row, and other sports can use it for chip timing. It's the first step towards a race run by cameras.

### Organisations

Organisations are **tags for finding things**, not permissions.

- Anyone can create an organisation (e.g. a club or national body) or tag themselves into an existing one, and leave it again.
- **Only the person who created an organisation can rename it.** Operators can rename, merge duplicates and delete, for misspellings and rogue names.
- Through the tags you can see a **site's**, an **organisation's** or a **person's** uploaders: an organisation's uploaders are those whose admins are tagged with it.
- An organisation grants no access to anything. Because anyone can tag themselves in, it's only ever used for searching and grouping.

## Sites and configurations

A **site** is a place where events are held: Mangahao, or a particular course at a river, such as "<river> top course". It has a name, a location, a time zone and notes. Sites are mostly information: they show which uploaders are used there.

Each site has one or more **configurations**, which is where the **race-sheet layout** lives. A configuration lists its uploaders and, for each race-sheet column:

- **name** (e.g. Start),
- **role** (start, split, finish or ignored; drives elapsed time and the markers),
- **channels in priority order**, across uploaders (e.g. Start = Beam Timy C0 › Beam Timy C1 › Button Timy C0),
- **order and visibility**.

For example, Mangahao › Wired shed:

| Column | Role | Channels |
| --- | --- | --- |
| Start | start | Beam Timy C0 › Beam Timy C1 › Button Timy C0 |
| Split 1 | split | Beam Timy C3 |
| Split 2 | split | Beam Timy C4 |
| Finish | finish | Beam Timy C5 › Beam Timy C6 › Button Timy C1 |

Because one configuration can use several uploaders, the layout belongs to the site, not to an uploader.

- **Gear that lives at a course:** Mangahao's "Wired shed" configuration names its uploaders. Whoever turns up picks Mangahao and gets them, already set up.
- **Gear that travels:** the portable boxes appear in a configuration at each site they go to. Setting one up at a new site starts from a copy of one elsewhere ("Copy Mangahao › Portable boxes", then swap in your own uploaders), so it's a minute's work, once per site.

### Events get a copy

- **New event:** choose the site, then the configuration (skipped if the site has only one), check the name and date (filled in for you), paste the start list. The event gets its **own copy** of the configuration and is ready to go live.
- **The site's configuration can't be changed from an event.** Nothing on the race screen touches the site. The event's people can still adjust the event's own copy (rename a column, hide a channel, swap a failed uploader for a spare), mid-race too, with undo; that affects only this event.
- **Anyone can see any site** and create a race there; a site holds many races. **Only the people invited to a race can change that race.**
- **Site configurations are changed only on the site's page, and anyone signed in can change them.** So a club's regular timing people and the visiting club running this weekend can both keep Mangahao up to date.
- **Except while a race is on there:** while an event at the site is in progress (a set has gone live and the event isn't finished), only people on that event can change the site's configurations. Everyone else sees "Mangahao has a race on (Club champs, run by Sam). Its configurations can be changed again when it finishes."
- Changes never reach an event that already exists; they only apply to events created afterwards.
- **History:** every change to a configuration is kept, with who made it, and an older version can be restored. Each event records which site, configuration and version it was copied from.
- Anyone can **make a configuration from an event** (e.g. after adding a backup beam on the day). That's on the site's page, not the race screen, and follows the same in-progress rule.
- **No site** is fine too, for a one-off: the event picks uploaders one by one, as now.

Sites replace "copy setup from a previous event", which stays as a fallback.

### Two events on one uploader

Today, making a set live while another event is live on the same uploader asks you to stop the other one. With shared uploaders, a stranger mustn't be able to stop your race:

- **Making a set live never stops an event you're not on.** If another event you're on is live on that uploader, you're asked to stop it, as now (usually a forgotten test event).
- If an event you're not on is also live on it, both get the times, and you're told "Also feeding <event>, run by <name>" so a mix-up is easy to spot. Each event's race sheet is separate, so neither affects the other.

## Easy to use

- **Pick the course and go.** New event = choose site (and configuration if it has several), check the name and date, paste the start list.
- **Ready check.** Opening an event shows a short checklist before racing: each uploader online, its clock close to the others (see below), each beam has fired (with **fire to identify**: break a beam and its column lights up), and which set will go live. Green means go; anything amber says what to do.
- **Pairing codes instead of keys** in network mode; uploaders register themselves in local mode.
- **Status everywhere uploaders appear:** online or offline, last heard from, last impulse, which event it's live on. Uploaders check in about every 30 seconds, even when nothing fires.
- **Swap an uploader.** If one fails mid-race, "Swap" moves its columns to a spare in one step.
- **Sensible defaults, no dialogs to confirm, undo for everything,** as in the race sheet already.
- **Sign-in with a passkey,** nothing to remember. Officials join an event from an email link (and later, judges from a QR code).

### Clock check

A Timy's uploader receives its clock tick every second. It compares that with its own computer's clock (kept right over the internet) and reports the difference when it checks in. The console then shows, for example, "Start and Finish clocks agree within 0.01 s" or "Finish is 2.3 s behind Start: sync the clocks". This is only a rough check (a few milliseconds), but it catches the big mistake for portable boxes: forgetting to sync.

## Accounts

- **Sign up** on the sign-in page: name and email, then an emailed link to create the passkey. The email check stops people signing up with someone else's address.
- Invites (site and event) keep working.
- A setting `SIGNUP=open|invite`: **fully open** on hosted Apturo, invite-only by default when self-hosted.
- **Limits per person** to keep abuse and mistakes bounded, e.g. 20 uploaders, 50 events a month, 20 organisations, 200 invites a day (settings; raise on request).
- **Deleting your account:** allowed if no uploader would be left without an admin and no event without a lead. Your name stays on changes you made (they're part of the race record); your email and passkeys go. Organisations you created stay, renamable by operators.

## Events stay private

Events are private to their leads and officials: the list shows only events you're on, and every event page and live feed checks that. That stays. Sites, uploaders and organisations are shared.

## Operators instead of site admins

On a shared ledger, "site admin" means Apturo staff, not club officials.

- Shown as **operator** in the UI (the stored role can stay `admin`).
- **Operators see everything by default:** every event, site, uploader, organisation and person. That keeps support simple.
- Operators' changes to other people's events, sites, uploaders and organisations go in the audit log, and the event list separates "Your events" from "All events" so operators don't drown in other clubs' races.
- The People page becomes an operator tool: find a person, remove, restore, send recovery.
- The audit log gains per-person, per-uploader, per-site and per-organisation views.

## Event time zone

Only the event list's Running now / Upcoming / Finished grouping and the event date need a time zone. An event takes it from its site, or the browser of whoever creates it. Race-sheet times are unchanged: they're shown exactly as the device reports them, and the day is worked out from when each impulse arrived.

## Running one ledger for everyone

- **One region to start.** Uploaders queue and retry, so distance only adds a little delay to live screens.
- **Rate limits** move from memory to Postgres once there's more than one ledger process. Live updates already go through Postgres notifications.
- **Growth:** a busy race day is a few thousand impulses; indexes by uploader and sequence are enough for a long time.
- **Terms and privacy:** what's stored (names, emails, sign-in addresses, race times), for how long, and how to delete it. Needed before opening sign-up.
- **Results stay private.** Public results come later.

## Walkthrough: a new Mangahao race while others are racing

Two other events are live right now, one in Australia and one on the Waikato, each with their own uploaders. You want to set up Saturday's race at Mangahao.

1. **New event.** You choose **Mangahao** from the site list (search, or "sites you've raced at" first). It has two configurations; you pick **Wired shed**. Name and date are filled in ("Mangahao club race", Saturday). The event gets its own copy of Wired shed: Start, Split 1, Split 2 and Finish, fed by the Beam Timy and Button Timy uploaders. **You don't pick uploaders at all**; they come with the configuration. The Australian and Waikato uploaders aren't in it, so they never come into it.
2. **Start list.** Paste bibs and start times from Excel.
3. **Ready check** (on the event page, before racing):
   - **Beam Timy:** online, last heard 4 s ago, clock agrees with Button Timy within 0.01 s. ✓
   - **Button Timy:** online. ✓
   - **Beams:** walk the course and break each beam; each column lights up as it fires. ✓
   - If something's wrong, it says what: "Button Timy: offline since Tuesday. Check its power and network, or carry on without it."
4. **Make live.** Your uploaders aren't live on any other event, so the first set simply goes live. Impulses from Australia and the Waikato go to their own events; only impulses from your configuration's uploaders reach your sheet.

**When you do need to choose an uploader** (a one-off race, or the Beam Timy has gone for repair and you're using a portable box instead): open **Uploaders** on the event › **Add**. The list puts the likely ones first, each with its status:

| Uploader | Status | |
| --- | --- | --- |
| **Beam Timy** | Mangahao › Wired shed · offline since Sunday | used at this site |
| **Portable start** | online · last impulse 2 min ago · **live on Waikato slalom (Sam)** | you're its admin |
| **Portable finish** | online · idle | you're its admin |
| Search all uploaders, or by organisation… | | |

Three things tell you which uploaders are yours and free:
- **Where they come from:** used at this site, then ones you're an admin of, then your organisations', then ones that fired recently. Strangers' uploaders only appear if you search.
- **Status:** "live on Waikato slalom (Sam)" tells you that box is at another race right now, so it isn't the one in front of you.
- **Fire to identify:** press **Identify**, break a beam (or press a button), and the uploader that fired is highlighted. This is the sure check: it can't be fooled by names.

If you picked an uploader that's live on someone else's event anyway, your event gets its times too, but nothing happens to theirs: you can't stop their race, and you're shown "Also feeding Waikato slalom, run by Sam" so the mistake is obvious.

## How this changes what's built

| Now | Becomes |
| --- | --- |
| One deployment = one club; Apturo hosting = one instance per club | One hosted ledger for everyone; self-hosting unchanged |
| **Source** (one per Timy), created by site admins | **Uploader** (still one per device), registered by anyone by pairing code (network) or by itself (local); admins per uploader; anyone can clone |
| Impulse: source, channel, time, flags, raw, meta | Same, renamed to uploader, plus an optional **identifier** |
| No organisations | **Organisations as tags** (creator renames; operators tidy); no permissions |
| New event copies a previous event's setup | New event copies a **site configuration** (previous event still possible) |
| Site roles admin and user | Operator (Apturo staff) and user |
| Making a set live asks to stop the other live event on that Timy | Only for events you're on; never stops someone else's |
| Invite-only accounts | Open sign-up with email check (hosted); invite-only default when self-hosted |

The ledger's API moves from `/v1/sources` to `/v1/uploaders` (with the old path kept for a while so existing uploaders keep working).

## Phases

1. **Uploaders and sites:** rename sources to uploaders; uploader admins and clone; optional identifier on impulses; `sites`, uploader "used at" sites, `site_configurations` with version history; new event copies a configuration and records its version; anyone edits configurations on the site page, copies them between sites or makes one from an event, except people not on an event in progress at the site; uploader search (site, yours, recent first); keys for admins only; the new two-events rule. Existing sources become uploaders with their creator (or the current site admins) as admins, and existing events' setups can be saved as site configurations.
2. **Sign-up, organisations and operators:** open sign-up by email link, `SIGNUP` setting, per-person limits, organisations as tags, operator wording, "Your events / All events" for operators, account deletion.
3. **Registration and status:** pairing codes (network), self-registration (local), uploader check-in, online status and clock check, fire to identify, ready check, swap uploader. *Built:* the uploader gets its key from `POST /v1/pairing` (the key only works once someone types the code in; codes last 15 minutes) and keeps it in its queue folder; an admin can also give a replacement computer a key to an existing uploader by code. Check-ins every 30 s carry the device connection, the Timy-minus-computer and computer-minus-ledger clock differences, and the queue length; online = checked in within 90 s; clocks "agree" within 0.05 s. Identify polls `GET /v1/uploaders/fired` (uploader and channel, never times). Swap is its own action: the failed uploader's impulses up to the swap stay the event's and count as the spare's, so times already placed stay put.
4. **Event time zone** and list grouping by it. *Built:* `events.time_zone` (existing events took their site's); from the site, else the creator's browser; leads can change it with the name and date (`PATCH /v1/console/events/:id`). Groups (`packages/race-sheet/src/event-list.ts`): running (live, or raced and today there or busy in the last 12 h), upcoming (not raced, today or later there), earlier not finished, finished. Site time zones must be ones the system knows.
5. **Shared-ledger operations:** rate limits in Postgres, terms and privacy page, monitoring, a security review of the shared setup (especially: can anyone reach another club's events, or disrupt another club's race). *Built:* `ledger.rate_limits` (`RATE_LIMIT_STORE`); hourly clean-up and `AUDIT_KEEP_DAYS` (the audit trigger allows only that); `#/privacy` and `#/terms` from `/v1/info`; `GET /metrics` (`METRICS_TOKEN`). The review found no way to read or change another club's event or stop its race, and these were fixed: leads could list every account's email (pickers now show only people you've worked with); leads and uploader admins could add strangers without asking (now an invitation to accept, and the same answer whether or not an email has an account); a live event with no uploaders could lock a site's configurations, and one race locked out another's people (now any race on with uploaders, and people on any of them can edit); one account could flood the shared impulse table (20,000 impulses per uploader per hour; `manual` is reserved for the race sheet). Known and accepted: the names of live events and their leads are visible to everyone signed in (so people can see a box is in use); `/v1/uploaders/fired` shows when any uploader last fired, for Identify.

Phase 1 comes first because it's what makes Mangahao "pick and go". Phases 1 and 2 are needed before a second club uses the hosted ledger; 3 is what makes it easy; 4 and 5 before opening sign-up widely.

## Decided

2026-12-15:
- Site = a place where events are held (Mangahao, a river's top course). Sites have configurations; a new event gets its own copy.
- Anyone can see any site; a site has many races; only the people invited to a race can change it (including its copy of the configuration, mid-race too, with undo).
- The site's configuration can't be changed from an event.
- Anyone signed in can change a site's configurations, except while an event at the site is in progress, when only people on that event can.
- Sign-up is fully open on hosted Apturo.
- Operators (Apturo staff) see everything by default.
- Public results come later.

2026-12-20:
- The ledger knows **uploaders**, not devices; the device is a note on the uploader. **One uploader per device.**
- Uploaders register with the ledger: by a user in network mode, by themselves in local mode.
- Anyone can see and clone an uploader; only its admins can change it.
- Impulses can carry an optional **identifier** (e.g. a bib read by a camera).
- The race-sheet layout lives in **site configurations**, not on uploaders.
- **Organisations are tags** with no permissions. Anyone can create one or tag themselves in; only its creator can rename it.
