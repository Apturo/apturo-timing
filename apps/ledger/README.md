# Ledger

The impulse ledger: an append-only, sport-agnostic record of every impulse from every registered **uploader** (one per timing device, such as a Timy). NestJS, PostgreSQL and Drizzle.

- Stores only impulses and the uploaders they come from. The device behind an uploader is just a note on it. Nothing knows about events, bibs, penalties or sports; those belong to the apps that read the ledger.
- **Append-only:** database triggers reject changes to `ledger.impulses`. The one exception is the purge, which removes impulses older than `IMPULSE_KEEP_DAYS` that no open event could use (see [the plan](../../docs/retention-plan.md)). Corrections are made by the apps that read it.
- **Exact times:** each impulse keeps the device time exactly as reported (`deviceTime`) plus whole microseconds since midnight (`timeMicros`) and the number of decimals. Nothing is rounded.
- **Safe retries:** the uploader picks each impulse's `id` (a UUID). Posting the same impulse again returns `duplicate` with the original sequence number; reusing an id for a different impulse returns `conflict`.
- **Live:** a Postgres `NOTIFY` on every insert drives a server-sent event stream.

## Running it

```sh
pnpm install
pnpm db:up                      # Postgres 18 in Docker on port 5433
pnpm --filter @apturo-timing/ledger... build
DATABASE_URL=postgres://ledger:ledger@localhost:5433/ledger node apps/ledger/dist/main.js
```

Or in Docker. The image holds the ledger and its console page:

```sh
docker build -f apps/ledger/Dockerfile -t apturo-ledger .
docker run -p 3100:3100 -e DATABASE_URL=postgres://ledger:ledger@host.docker.internal:5433/ledger apturo-ledger
```

The ledger runs on Postgres 17 or later. Its tests run on both 17 and 18.

Migrations run at start-up unless `LEDGER_MIGRATE=false` (then run `pnpm --filter @apturo-timing/ledger db:migrate`).

| Setting | Default | |
| --- | --- | --- |
| `DATABASE_URL` | required | Postgres connection string |
| `DATABASE_POOL_MAX` | `10` | Most Postgres connections at once (at least 3: two are held for live updates). Lower it on a small server shared with other apps |
| `PORT` | `3100` | |
| `LEDGER_MODE` | `local` | `local`: at the course; anyone who can reach it on the LAN can use the console after typing their name. `network`: on the internet; people sign in with passkeys (see [docs/security-plan.md](../../docs/security-plan.md)) |
| `PUBLIC_URL` | | Network mode, required: the address people use, e.g. `https://timing.example.org`. Passkeys are tied to its host name. Plain http only for `localhost` |
| `SITE_NAME` | `Race timing` | Shown when people create a passkey |
| `LEDGER_RELEASE` | | Which build this is (e.g. its commit), shown as `release` in `/v1/info` |
| `PROMOTION` | `none` | `apturo`: a quiet line linking to Apturo (who host the free ledger) at the foot of emails and the console's sign-in and events pages. Apturo's hosting turns it on; leave it off for your own |
| `HOST` | `0.0.0.0` in local mode, `127.0.0.1` in network mode | Local mode listens on the LAN so other laptops, tablets and uploaders can reach it; network mode expects an HTTPS proxy in front |
| `TRUST_PROXY` | `loopback` in network mode, `false` in local | Which proxies' `X-Forwarded-For` to believe for the client address (rate limits, audit log): `false`, `true`, a number of hops, or addresses/ranges such as `loopback` or `10.0.0.0/8`. See [docs/deploy.md](../../docs/deploy.md) |
| `RATE_LIMITS` | `on` | `off` turns off rate limits (testing only) |
| `RATE_LIMIT_STORE` | `postgres` | Where rate-limit counts live: `postgres` (shared by every ledger process on the database, kept across restarts) or `memory` (this process only) |
| `AUDIT_KEEP_DAYS` | `400` | How long audit-log entries (emails, sign-in addresses) are kept; at least 30. An hourly clean-up removes older ones, along with ended sessions, spent links, old pairing codes and expired rate-limit counts |
| `IMPULSE_KEEP_DAYS` | `90` | How long impulses are kept, at least 30. Older ones are removed once no open event could use them |
| `PRIVACY_CONTACT` | | An email or web address for privacy questions, shown on the console's privacy and terms pages |
| `TERMS_URL`, `PRIVACY_URL` | | Your own terms of use and privacy pages, linked instead of the built-in ones |
| `METRICS_TOKEN` | | At least 24 characters. Turns on `GET /metrics` (Prometheus text) for scrapers sending it as a bearer token |
| `LEDGER_ADMIN_TOKEN` | | Optional, at least 24 characters. In network mode, a bearer token for scripts (acts as an operator) |
| `LEDGER_READ_TOKEN` | | Optional, at least 24 characters. A read-only bearer token for every uploader's impulses and uploaders, for an app run alongside the ledger by the same people (Apturo sets it for its hosted slalom app). Read keys made under Connected apps do the same for chosen uploaders |
| `READ_TOKEN_APP_URL` | | Network mode, optional: the address of the app using `LEDGER_READ_TOKEN` (e.g. `https://slalom.apturo.app`), to let it sign people in with this ledger. Its client id is `read-token`, its secret the token |
| `SIGNUP` | `invite` | Network mode. `open`: anyone can make an account from the sign-in page (an emailed link confirms the address; hosted Apturo). `invite`: only by invitation |
| `LIMIT_UPLOADERS` | `20` | Network mode, per person (operators aren't limited; `0` = no limit): uploaders you're an admin of |
| `LIMIT_EVENTS_PER_MONTH` | `50` | Events you made in the last 30 days |
| `LIMIT_ORGANISATIONS` | `20` | Organisations you created |
| `LIMIT_INVITES_PER_DAY` | `200` | People you added or invited to events in the last day |
| `MAIL_TRANSPORT` | `log` | How invites and recovery links are emailed. `log`: not sent; written to the log and saved as `.html` and `.txt` in `MAIL_LOG_DIR` (development). `ses`: Amazon SES. `smtp`: any SMTP server |
| `MAIL_FROM` | | Required for `ses` and `smtp`: the sender, e.g. `Club timing <timing@example.org>` (the domain must be verified with SES) |
| `MAIL_LOG_DIR` | system temp folder `/apturo-timing-mail` | Where the `log` transport saves emails |
| `AWS_SES_REGION` | | Required for `ses`, e.g. `us-west-2` |
| `AWS_SES_ACCESS_KEY_ID`, `AWS_SES_SECRET_ACCESS_KEY` | | Optional for `ses`: set both, or neither to use the normal AWS credential chain (e.g. a server role) |
| `SMTP_URL` | | Required for `smtp`, e.g. `smtps://user:password@smtp.example.org:465` |
| `LEDGER_MIGRATE` | `true` | Apply migrations at start-up |
| `LEDGER_CONSOLE_DIR` | `apps/ledger-console/dist` | The built console web page, served at `/`. `none` to turn it off |

To run a network-mode ledger on the internet with HTTPS, see [docs/deploy.md](../../docs/deploy.md). Posting impulses always needs an uploader key, in both modes; uploaders can't post keyed-in times (the `keyed` flag or `meta.raceSheet`), which only the race sheet makes. In network mode, each event is open to its **leads** and **officials** (the person who creates an event leads it) and to operators (operators). **Uploaders:** anyone signed in can register one and becomes its admin; anyone can see and clone any uploader (a clone gets its own key, and you as its admin), but only its admins can change it, see its keys, add admins or make keys. Reading the ledger's raw impulses needs a operator. **Sites** (places where events are held) are visible to everyone signed in, and anyone can add one or change its configurations, except that while an event at the site is in progress only people on that event (and operators) can change them. "official" in the tables below means anyone on the event; local mode and the admin token can do everything. The first time a network-mode ledger starts with no accounts, it prints a one-time **setup link** that creates the first admin (restart for a new one). After that, admins invite people by email from the console's **People** page, and anyone who loses their passkeys can ask for a recovery email on the sign-in page. Sign-in, invites, people and the audit log (`GET /v1/auth/audit?before=<id>`, operators, 200 at a time, newest first) are under `/v1/auth` (see `AuthClient` in `packages/auth`); they answer 404 in local mode. In local mode the startup message lists the addresses other devices can use. `GET /v1/info` (open in both modes) returns `{ mode, siteName, signup, serverTime, activity, privacy: { contact, termsUrl, privacyUrl, auditKeepDays, sessionDays } }`. `activity` says how busy the ledger is, for hosting that stops an idle ledger and starts it on demand ([docs/hosting-plan.md](../../docs/hosting-plan.md)): `{ upSeconds, sinceImpulseSeconds, sincePersonSeconds, liveSets }`. A person means someone using the console or an assistant. Uploaders checking in, live streams, health checks and requests the console marks `X-Apturo-Background: 1` (its own status refreshes) don't count, so a page left open doesn't keep it busy. `POST /v1/wake` asks a sleeping ledger to start. A running ledger answers `{ awake: true }` and does nothing, and where ledgers sleep, the hosting answers it instead. The console and uploaders call it when the ledger doesn't answer. **People you've worked with** (on an event together, or admins of the same uploader) can be added to events and uploaders straight away; anyone else is invited by email and has to accept, so nobody can list strangers' emails or put them on things unasked. Uploaders can post at most 20,000 impulses an hour each when rate limits are on (they keep the rest queued and retry). Every console change must carry a name (`actor`); changes without one get a 400. In local mode the site endpoints take it from an `X-Actor` header (URI-encoded).

**Which impulses an event gets:** those from the uploaders chosen for it, from when it was created. In network mode an event with no uploaders chosen gets none; in local mode it gets every uploader's.

## API

| | | Auth |
| --- | --- | --- |
| `GET /health` | `{ ok: true }` when the database is reachable | none |
| `GET /metrics` | Prometheus text: database and live-update connections up, uploaders online and their queues, live events, impulses received, rate-limited requests, responses by status, clean-up counts, memory. Counts only, no names. 404 unless `METRICS_TOKEN` is set | `METRICS_TOKEN` |
| `POST /v1/uploaders` | Register an uploader `{ name, kind?, device?, description? }`. You become its admin. Returns the uploader and its first key; **the key is shown only once** | signed in |
| `GET /v1/uploaders` | Every uploader with its admins, `lastImpulseAt`, `canManage` and `status` (from its last check-in: `online` if within 90 s, `deviceConnected`, `clockOffsetMs` = the device's clock minus the ledger's, `queued`, `software`, `missed` = device impulses it never received; null if it never checked in); keys (prefix only) only for ones you can manage | signed in |
| `GET /v1/uploaders/:id` | One uploader | signed in |
| `PATCH /v1/uploaders/:id` | `{ name?, device?, description? }` | uploader admin |
| `POST /v1/uploaders/:id/clone` | Your own copy (name + " (copy)", same device, notes and sites), with a new key | signed in |
| `POST /v1/uploaders/:id/admins` | `{ email }` of someone you've worked with (operators: anyone with an account). The same 404 whether or not the email has an account. Network mode only | uploader admin |
| `DELETE /v1/uploaders/:id/admins/:userId` | An uploader always keeps one admin | uploader admin |
| `POST /v1/uploaders/:id/keys` | Issue another key | uploader admin |
| `DELETE /v1/uploaders/:id/keys/:keyId` | Revoke a key | uploader admin |
| `POST /v1/uploaders/pair` | Type in the code an uploader is showing `{ code, name?, device? }`: a new uploader with you as its admin. With `uploaderId`, the device gets a key to that uploader instead (e.g. a replacement computer). Codes are case-insensitive, with or without the dash | signed in; `uploaderId` needs its admin |
| `GET /v1/uploaders/fired?afterSeq=` | Fire to identify: `{ fired: [{ seq, uploaderId, channel, receivedAt }], lastSeq }` for impulses in the last two minutes, never their times. Without `afterSeq`, just `lastSeq` to start from | signed in |
| `POST /v1/pairing` | An uploader with no key asks for one `{ name?, device? }`. Local mode: registered straight away (`status: paired`). Network mode: `{ status: waiting, code, expiresAt, key }`; the key starts working when someone types the code in (15 minutes) | none (20 per 15 min per address) |
| `GET /v1/pairing` | Has the code been typed in yet: `waiting`, `paired` (with the uploader) or `expired` | the key from `POST /v1/pairing` |
| `POST /v1/checkin` | `{ deviceConnected?, clockOffsetMs?, computerOffsetMs?, queued?, software?, missed? }`, about every 30 s. `missed` lists gaps in the device's own impulse numbers from the last 12 hours, `[{ from, to, noticedAt }]` (at most 20). Returns the ledger's `serverTime`, so the uploader can tell how far off its own clock is | uploader key |
| `POST /v1/impulses` | `{ impulses: [...] }`, 1 to 500, stored in order. Returns `created`, `duplicate` or `conflict` for each | uploader key |
| `GET /v1/impulses?afterSeq=&uploaderId=&limit=` | Impulses in sequence order, with `nextAfterSeq` for paging. A read key gets only its uploaders' (403 for another `uploaderId`) | admin, or a read key |
| `GET /v1/impulses/stream?afterSeq=&uploaderId=` | Server-sent events: `impulse.received` (id = seq) and `ping`. Sends everything after `afterSeq` (or `Last-Event-ID`), then live. A read key gets only its uploaders' (the key may also be passed as `?access_token=`) | admin, or a read key |
| `GET /v1/read/uploaders?person=` | The uploaders a read key may read: `[{ id, name, kind, description, device, lastImpulseAt, siteIds, online, checkedInAt, deviceConnected, clockOffsetMs }]` (`siteIds`: the sites it's used at, or in one of their setups; `online`: checked in lately). With `person` (a user's id, the `sub` of their sign-in) each also says `yours`: that person keeps it | a read key, or admin |
| `GET /v1/read/uploaders/:id/channels` | The channels an uploader has sent on lately (its newest 5,000 impulses, tests left out), newest first: `{ channels: [{ channel, lastAt }] }`. The ledger doesn't know what channels a device has, so apps offer these | a read key, or admin |
| `GET /v1/read/sites` | Sites and their setups (current version), so an app can start a race from one: `[{ id, name, location, timeZone, configs: [{ id, name, version, uploaderIds, columns: [{ name, role, channels: [{ uploaderId, channel }] }] }] }]`. A key limited to chosen uploaders sees only setups that use nothing else | a read key, or admin |
| `GET /v1/console/read-keys` | Connected apps: read-only keys (`ldr_…`), what each reads, who made it, last used | operator |
| `POST /v1/console/read-keys` | `{ name, allUploaders, uploaderIds, appUrl?, manageUploaders? }`: a read-only key for every uploader or chosen ones. With `appUrl` (https, or http on localhost) the app may also sign people in (below), and with `manageUploaders` look after their uploaders, and change sites, for them. The whole key is in the answer only; only a hash is stored | operator |
| `DELETE /v1/console/read-keys/:id` | Revoke a read key (and the app's sign-in with it) | operator |

### Sign in with Apturo (OpenID Connect)

Network mode only. A connected app with an address (a read key's `appUrl`, or `READ_TOKEN_APP_URL`) can sign people in with their accounts here: the authorization code flow with PKCE (S256), a confidential client whose id is `ldr_<prefix>` (or `read-token`) and whose secret is the whole key (or the token). People come back to `<app address>/auth/callback`; any other return address is refused on the ledger. The issuer is `<PUBLIC_URL>/v1/oauth`, so everything stays under `/v1`.

| | | |
| --- | --- | --- |
| `GET /v1/oauth/.well-known/openid-configuration`, `GET /v1/oauth/jwks` | Discovery and the ES256 public key | none |
| `GET /v1/oauth/authorize` | The app sends people here. A good request goes on to the console's `#/sign-in-to/<id>`, which signs them in if need be and sends them back with a code (`code`, `state`, `iss`) | none (120 per 5 min per address) |
| `GET /v1/oauth/requests/:id`, `POST /v1/oauth/requests/:id/approve` | For the console's page: which app is asking (10 minutes); send the signed-in person back with a one-time code (2 minutes) | none / signed in, from the console |
| `POST /v1/oauth/token` | A form: `grant_type=authorization_code`, `code`, `redirect_uri`, `code_verifier`, with the app's id and secret (Basic, or in the form). Returns `id_token` (ES256: `sub`, `name`, `email`, `email_verified`, `apturo_role`, `nonce`), and an access token (an hour, or 14 days with the `uploaders` or `sites` scope) | the app |
| `POST /v1/oauth/revoke` | A form: `token`, with the app's id and secret. The app gives up an access token it was given, as someone signs out of it (RFC 7009) | the app |
| `GET /v1/oauth/userinfo` | Who the access token's person is | access token |
| `GET /v1/oauth/apps` | The connected apps people can open: `[{ name, url }]` | signed in |

**Looking after uploaders and sites for someone.** Scopes are `openid`, `profile`, `email`, `uploaders` and `sites`. The last two are only given to apps whose key was made with `manageUploaders` (and to the app using `LEDGER_READ_TOKEN`); for others they're left out of the token's `scope`. With `sites`, the access token works on the site and configuration routes, except making a configuration from an event. With `uploaders`, the access token (`ato_…`, as a bearer token) also works on the uploader routes: list, see, pair, rename, impulses, fire to identify, clear missed, admins, revoke a key, and used at a site. The app can do only what that person could do here themselves as an ordinary user (an operator's say over everyone's uploaders doesn't carry over), and every other route refuses it, including making keys, registering and cloning. (Typing in a pairing code does start the waiting uploader's own key, which stays, like admins added this way, after the app's access ends.) Routes opt in with `@AppMay('uploaders')` or `@AppMay('sites')`. Limits count per person, and the audit log records the person with the app in `via`. The token ends when it's given up or runs out, when the app's key is revoked or `LEDGER_READ_TOKEN` changes, when the person ends a sign-in, deletes a passkey or recovers their account here, and when their account is removed or deleted.

Apps are connected by an operator, so the console approves them without asking. Codes, access tokens and requests are kept as hashes and cleared by Housekeeping. The signing key is made the first time it's needed and kept in the database: an app only trusts ID tokens it got itself from the token endpoint with its secret, so the key leaking wouldn't let anyone sign in to it.

### Race sheet (ledger console)

The console's own tables live in a separate `console` schema and never touch the impulse table. Each event keeps an append-only log of operator actions; the sheet is worked out by replaying that log over the impulses (`packages/race-sheet`, shared with the browser).

| | | Auth |
| --- | --- | --- |
| `GET /v1/console/events?all=` | Events you're on (operators with `all=1`, local mode and the admin token: every event), newest first, with your role (`myRole`), with state (upcoming, in progress, finished), live set, `timeZone` and `lastActivityAt` (its newest action) | signed in |
| `POST /v1/console/events` | `{ name, date?, siteId?, configId?, copyFrom?, timeZone?, actor? }`. The event's time zone is its site's if the site has one, else `timeZone` (the console sends the browser's); it only decides the event's "today" for the event list, never how times are shown. `configId` gives the event its own copy of a site configuration (uploaders and columns) and records the site and version; later changes to the configuration don't reach it. `copyFrom` copies another event's columns, uploaders and settings, never start lists or times (needs access to that event). The creator becomes the lead | signed in |
| `GET /v1/console/events/live-uploaders` | `[{ uploaderId, eventId, eventName, lead }]`: which uploaders are live on which events, so people can see an uploader is in use | signed in |
| `GET /v1/console/events/:id` | The event and its whole action log | official |
| `PATCH /v1/console/events/:id` | `{ name?, date?, timeZone? }` (time zones are IANA names such as `Pacific/Auckland`; unknown ones get 400). Recorded in the audit log | lead |
| `POST /v1/console/events/:id/actions` | `{ action, actor?, seenSeq? }`. `seenSeq` is the optimistic lock: the newest action the sender's screen had. If someone else has since changed the times, boats or cells the action is about, it's refused with 409 `{ message, stale: { changed, by } }` and nothing is recorded (your own changes and impulses arriving meanwhile never count; without `seenSeq` there's no check). `live`, `pointer` and `swap` are stamped with the newest impulse seq. Making a set live, or adding or swapping in an uploader while live, when another event **you're on** is live on that uploader returns 409 with that event; events you're not on are never stopped, and come back in `alsoFeeding` instead. `swap` `{ from, to }` replaces a failed uploader with a spare in the uploader list and every column; the failed one's impulses up to the swap stay the event's (shown as the spare's), later ones don't. A finished event only accepts reopening | official; `status` (finish, reopen) needs a lead |
| `POST /v1/console/events/:id/keyed` | A hand-timed backup time `{ setId, pointId, time, rowId?, typed?, actor?, seenSeq? }`. Stored in the ledger as an impulse from the "Keyed in on the race sheet" uploader, flagged `keyed`, and pinned to the row. With `seenSeq`, a cell someone else changed meanwhile gives the same 409, before anything goes into the ledger | official |
| `GET /v1/console/events/:id/impulses?afterSeq=` | Impulses this event can use: from its uploaders since it was created, plus its own keyed-in times | official |
| `GET /v1/console/events/:id/stream?impulseAfter=&actionAfter=` | Server-sent events `impulse`, `action` and `ping`: backlog, then live. One per open screen | official |
| `GET /v1/console/events/:id/people` | `{ people, invites, others }`: leads and officials, invitations not yet taken up, and (for leads) people they've worked with to pick from (operators: everyone) | official |
| `POST /v1/console/events/:id/people` | `{ userId }` or `{ email }`, with `role` (`official` by default). Someone you've worked with joins at once and is emailed; someone else with an account gets an invitation to accept; anyone without one gets a site invite and joins when they make their account. The answer doesn't say which of the last two happened. A lead who isn't a operator never gets the link back (it's emailed only), and an invite already waiting for that address is left alone. Network mode only | lead |
| `PATCH /v1/console/events/:id/people/:userId` | `{ role }`. An event always keeps a lead | lead |
| `DELETE /v1/console/events/:id/people/:userId` | Take someone off the event; their open screens stop following it | lead |
| `GET /v1/console/invitations` | Your invitations to events, waiting for you to accept. Network mode only | signed in |
| `POST /v1/console/invitations/:id/accept`, `.../decline` | Accept (join the event) or decline | the person invited |
| `DELETE /v1/console/events/:id/invites/:inviteId` | Cancel an email invite to the event | lead |

### Accounts (network mode)

Besides sign-in, invites and recovery (see `AuthClient` in `packages/auth`):

| | | Auth |
| --- | --- | --- |
| `POST /v1/auth/signup` | `{ displayName, email }` when `SIGNUP=open`: emails a link (24 hours, works once) to finish the account with a passkey (`#/signup/<token>`). The answer is the same whether or not the address has an account; an existing account is emailed a way back in instead. An optional `signInRequest` (the id in `#/sign-in-to/<id>`, also on `/recovery`) makes the link end back at the app they were signing in to | none |
| `DELETE /v1/auth/me` | Delete your account: email, passkeys and sessions go; your name stays on changes you made. Needs a sign-in in the last 10 minutes, and refused (409) while you're the only admin of an uploader, the only lead of an event, or the last operator | signed in |

### Keys for AI assistants and the MCP server

See [docs/mcp.md](../../docs/mcp.md). Keys (`apt_<prefix>_<secret>`, only a hash stored) belong to a person and work only at `/mcp`, where each call acts as that person.

| | | Auth |
| --- | --- | --- |
| `GET /v1/console/keys` | Your keys: name, prefix, `readOnly`, made, last used (never the key) | signed in |
| `POST /v1/console/keys` | `{ name, readOnly? }` → `{ key, secret }`; the secret is shown only here. At most 10 per person. Needs a sign-in in the last 10 minutes | signed in |
| `DELETE /v1/console/keys/:id` | Revoke one of your keys | signed in |
| `POST /mcp` | MCP (Streamable HTTP, stateless, JSON answers). Network mode: `Authorization: Bearer apt_…` (401 without); local mode: open, `?name=` for whose changes they are. 120 calls a minute per key or address; requests with another site's `Origin` get 403 | key (network mode) |

### Organisations (network mode)

Tags for finding things (a club's uploaders), never permissions. An uploader lists the organisations its admins are tagged into.

| | | Auth |
| --- | --- | --- |
| `GET /v1/console/organisations` | Every organisation, with member and uploader counts, `mine` and `canRename` | signed in |
| `POST /v1/console/organisations` | `{ name }` (unique, case ignored). You're tagged in | signed in |
| `GET /v1/console/organisations/:id` | `{ organisation, members, uploaderIds }` | signed in |
| `PATCH /v1/console/organisations/:id` | `{ name }` | its creator, operators |
| `PUT` / `DELETE /v1/console/organisations/:id/me` | Tag yourself in or out | signed in |
| `POST /v1/console/organisations/:id/merge` | `{ into }`: everyone is tagged into the other, and this one goes | operators |
| `DELETE /v1/console/organisations/:id` | | operators |

### Sites and configurations

A **site** is a place where events are held (Mangahao, a river's top course). Its **configurations** hold uploaders and race-sheet columns (name, role, channels in priority order, hidden); a new event copies one. Every change makes a new version, and old versions are kept (`console.site_config_versions` is append-only).

| | | Auth |
| --- | --- | --- |
| `GET /v1/console/sites` | Every site, with its configurations' names, uploaders used there and `youRaced` | signed in |
| `POST /v1/console/sites` | `{ name, location?, timeZone?, notes? }`. Names are unique (case ignored) | signed in |
| `GET /v1/console/sites/:id` | `{ site, configs, uploaderIds, busy, canEditConfigs }`. `busy` is the event in progress there, if any | signed in |
| `PATCH /v1/console/sites/:id` | Change its details | signed in |
| `POST /v1/console/sites/:id/configs` | `{ name, uploaderIds, columns }`, or `{ fromEvent, name }` (an event's current uploaders and columns), or `{ copyFrom, name? }` (another configuration, from any site) | may edit configs |
| `PUT /v1/console/sites/:id/configs/:configId` | Save a new version `{ name, uploaderIds, columns }` | may edit configs |
| `GET /v1/console/sites/:id/configs/:configId/versions` | Every version, newest first | signed in |
| `POST /v1/console/sites/:id/configs/:configId/restore` | `{ version }`, saved as a new version | may edit configs |
| `DELETE /v1/console/sites/:id/configs/:configId` | New events can't start from it any more; events already made keep their copy | may edit configs |
| `PUT` / `DELETE /v1/console/sites/:id/uploaders/:uploaderId` | Say an uploader is (or isn't) used at the site | uploader admin |

"May edit configs" means anyone signed in, except while an event at the site is in progress (not finished, and live now or made live in the last 12 hours): then only people on that event and operators.

Keys are sent as `Authorization: Bearer ...`. Browser event streams can't set headers, so the stream also accepts `?access_token=`.

An impulse as posted:

```json
{
  "id": "0b8f6a1e-6c1f-4a8a-9b7e-2d4c1f0a9e11",
  "channel": "C0",
  "deviceTime": "17:05:07.6410",
  "deviceNumber": 41,
  "flags": [],
  "raw": " 0041 C0  17:05:07.6410 00",
  "deviceReceivedAt": "2026-12-14T04:05:07.700Z",
  "identifier": null
}
```

`identifier` is optional (up to 64 characters): who or what crossed, when the device knows, such as a bib read by a camera or a chip number.

Common flags: `manual` (manual impulse on the device), `keyed` (time keyed in by a person), `cleared`, `invalid`, `test` (a test impulse from an uploader's Test button, on channel `TEST`: stored and shown in the Activity view, never put on a race sheet), `simulated` (from an uploader's simulator screen: a person pressed a channel's button; a real time that goes on race sheets like any other). The schemas live in [`packages/ledger-client`](../../packages/ledger-client), which also has a typed client.

## Database

Everything is in the `ledger` schema: `uploaders`, `uploader_admins`, `uploader_keys` (only a SHA-256 hash of each key), and `impulses` (`seq` is the ledger-wide order). Schema changes: edit `src/db/schema.ts`, then `pnpm db:generate`. Trigger SQL is in the hand-written `drizzle/0001_append_only.sql`.

## Tests

`pnpm test` (with `pnpm db:up` running). Each test file creates and drops its own database. Set `TEST_DATABASE_URL` to use another server.
