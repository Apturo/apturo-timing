# Security plan: local mode and network mode

Status: phases 1–5 done (local mode, accounts and passkeys, email and invites, event access, hardening). Judges' QR codes wait for penalty entry. Deployment: [deploy.md](deploy.md).

The system runs in one of two modes, chosen when the server starts. Everything lives in this repository; there is no separate identity product.

**One deployment is one club.** There are no organisations inside the system: the server itself is the boundary. A club runs its own server, or Apturo hosts one instance (or one database) per club, for example `wellington.apturo.app`. Each club's data is fully separate. Someone who helps several clubs signs in to each club's site separately.

| | Local mode | Network mode |
| --- | --- | --- |
| Where | A laptop or Pi at the course, on the club's own Wi-Fi or LAN | A server on the internet, the club's own or hosted by Apturo |
| Who gets in | Anyone who can reach it on the LAN | Signed-in users of this site, on the races they're invited to |
| Sign-in | None. You type your name before anything else | Passkeys (no passwords) |
| Who can run a race | Anyone on the LAN | The event's lead and the officials they invite |
| Landing page | Your name, then straight into the running race if there is one | Your running races |
| HTTPS | Not needed | Required (passkeys only work over HTTPS) |
| Timys / uploaders | Per-uploader keys, as now | Per-uploader keys; only an uploader's admins see or make its keys (see network-plan.md) |

Passkeys need a secure page (HTTPS, or `localhost`), and a laptop at the course is usually reached as `http://192.168.x.x`, so passkeys can't work there without certificates. That is one more reason local mode has no sign-in.

## Local mode

- **Name first.** Opening the console shows one box: "Your name". Nothing else is reachable until it's filled in. The name is remembered on that device and shown at top right, where it can be changed. It's recorded against every change and drives per-person undo.
- **Straight to the race.** After the name, if exactly one event is in progress, the console opens it. Otherwise it shows the event list. The event list stays one click away.
- **The server insists on a name too.** Changes without a name are refused, so an old browser tab can't record changes as "operator".
- **Listening on the LAN.** Local mode listens on the network, not just `127.0.0.1`, so other laptops and tablets can connect. The startup message prints the addresses to type in.
- **Optional later:** a short site PIN for clubs whose Wi-Fi is shared with the public. Not in the first cut.

## Network mode

### Accounts and passkeys

- A **user** has a display name and an email address (invites and recovery are sent there). Users sign in with **passkeys** only. A user can add several: phone, laptop, security key.
- Two site roles: **admin** (invites and removes users, manages Timys and their uploader keys, can open every event) and **user** (creates events and runs the ones they lead or are invited to).
- **Sessions** are a random token in an `HttpOnly`, `Secure`, `SameSite=Lax` cookie. Only a hash is stored. Sessions slide for 30 days and can be signed out from a list of devices. Cookies also work for the live event streams, which removes today's `?access_token=` workaround.
- **First start:** with no users yet, the server prints a one-time **setup link** to its log. Whoever opens it creates the first passkey and becomes an admin. The link expires after an hour and works once.
- **Lost all passkeys:** the user asks for a **recovery email** on the sign-in page, and its link lets them add a new passkey to their existing account. An admin can also send one. Links are single-use and expire after 30 minutes.
- Library: SimpleWebAuthn (`@simplewebauthn/server` and `/browser`, MIT).

### Invites and email

- **Invites by email:** an admin, or an event lead, enters an email address and the system emails a link. The person opens it, creates an account with a passkey (or signs in, if they already have one), and is in. Links expire (default 7 days), can be revoked or re-sent, and work once.
- **Email sending:** one small mailer interface with three transports, picked by `MAIL_TRANSPORT`:
  - `log` (the default, for development): each email is written to the log and saved as `.html` and `.txt` files in a folder, so it can be opened and checked.
  - `ses`: Amazon SES through the AWS SDK (`@aws-sdk/client-ses`). Used by the hosted Apturo service. Region and keys come from `AWS_SES_REGION`, `AWS_SES_ACCESS_KEY_ID` and `AWS_SES_SECRET_ACCESS_KEY`; without keys it uses the normal AWS credential chain (for example a server role).
  - `smtp`: Nodemailer with `SMTP_URL`, for clubs hosting their own copy with any provider or their own mail server.
  - `MAIL_FROM` sets the sender. Each email has an HTML and a plain-text part.
  - The ledger refuses to start in network mode with `ses` or `smtp` missing its settings, and a failed send is reported to the person who asked, never hidden.
- The inviter can also copy an invite link, as a fallback when email is slow or blocked.

### Events

- Any user can create an event and becomes its **lead**.
- The lead **invites the officials** who will run the race: existing users are picked from a list; anyone else is invited by email, which creates their account.
- Event roles to start with: **lead** (everything, including invites, Finish and Reopen) and **official** (runs the race sheet: make live, place times, key in, copy). A read-only **viewer** comes later with public results.
- Admins can open every event, so a race isn't stuck if the lead is away.
- **Penalty judges' tablets** don't need accounts. The lead shows a **QR code** for the event; scanning it gives that tablet a judge-only key for that event, named after the judge or gate. The lead sees the list of joined tablets and can revoke any of them. (Used once penalty entry is built.)
- **Landing page:** after sign-in, your running races first, then upcoming ones, then finished.
- **Who made a change** is taken from the session in network mode; the browser no longer sends a name. The action log records the user id and the display name at the time.
- The one-live-event-per-Timy rule stays as it is.
- Built: an event always keeps a lead; someone taken off an event (or removed from the site) has their open event streams closed; the ledger's raw impulse feed is for operators only. Any club member can still see every Timy's impulses by making an event that uses it: one deployment is one club, so that's by design. Timy keys are shown to operators only.
- Built: a lead (who isn't a operator) never sees an invite link: it goes by email only, so only the owner of the address can use it. If an invite to that address is already waiting, the lead's invite leaves it alone and sends a note instead.

### Protection

- Every request that changes something must come from the console's own origin (`Origin` header checked), on top of `SameSite` cookies.
- **Rate limits** per client address: sign-in 30 per 5 minutes, invite and recovery links 30 per 5 minutes, recovery requests 5 per 15 minutes (and 3 recovery emails per account per hour), invites 50 per hour per admin, and 20 wrong Timy keys or admin tokens per minute. Too many gives 429 with `Retry-After`. Counted in Postgres since the shared-ledger phase 5, so every process shares them and restarts keep them (`RATE_LIMIT_STORE=memory` for one process only). `RATE_LIMITS=off` turns them off for testing.
- **Security headers** on every response: a strict Content-Security-Policy (scripts and styles only from the site itself, no framing), `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, cross-origin isolation headers, HSTS over https, and `Cache-Control: no-store` on the API.
- **Client addresses** come from `X-Forwarded-For` only from trusted proxies (`TRUST_PROXY`, default loopback in network mode, i.e. Caddy on the same machine).
- An append-only **audit log** (`auth.audit`; the database refuses updates and deletes) of setup links, accounts made, sign-ins and failed sign-ins, sign-outs, passkeys added and removed, renames, role changes, removals, invites, recovery, people added to or taken off events, and Timy and key changes, with who, the client address and browser. Admins read it at People › Audit log.
- **Passkeys need user verification** (fingerprint, face or PIN), not just a tap. Adding another passkey needs a sign-in in the last 10 minutes; the console asks for one.
- **Ids** the browser chooses (sets, rows, columns, channels) are letters, digits, `-` and `_` only, and the console escapes everything it puts in the page.
- **Keyed-in times** come only from the race sheet: uploaders can't post the `keyed` flag or race-sheet data.
- **Event streams** re-check every 15 seconds that the viewer is still signed in and on the event, and end if not.
- The admin token is accepted in the URL (`?access_token=`) only for event streams, which can't send headers; everywhere else it must be in the `Authorization` header.
- HTTPS deployment behind Caddy: [deploy.md](deploy.md).

### Security review (2026-12-15)

A review of phases 1–5 found and fixed: event leads could get invite links (and so make an account for someone else's address, or take over a pending admin invite); ids from the browser could carry HTML into the page; any uploader could post keyed-in times into any event; passkeys didn't need user verification; event streams outlived sign-out; a stolen session could add a passkey; and the admin token was accepted in any URL. Judged sound: token and key entropy and hashing, one-time links, passkey origin and host checks, cookies, the Origin check, constant-time comparisons, recovery not revealing who has an account, and per-route event access.

## Where the code goes

- `packages/mail`: the mailer interface and its `log`, `ses` and `smtp` transports, plus a simple HTML-and-text email layout.
- `packages/auth`: database schema (`auth` Postgres schema: users, passkeys, sessions, one-time links, challenges; later event members and audit), a framework-free `AuthService` (passkey ceremonies, sessions, links), browser-safe API schemas and client, and a software authenticator for tests. Each app adds a thin HTTP layer (the ledger's NestJS controller and guards are in `apps/ledger/src/auth`).
- `apps/ledger`: `LEDGER_MODE=local|network` replaces `LEDGER_AUTH=site|token`; network mode needs `PUBLIC_URL`. In local mode the guards let everything through except the source-key check. `LEDGER_ADMIN_TOKEN` stays as an optional token for scripts.
- `apps/ledger-console`: name screen, sign-in and passkey screens, invite acceptance, users page for admins, event "People" dialog, landing page.

## If many clubs ever share one server

Not planned. If it's ever needed, organisations would be added then: an organisation column on events, Timys and site roles. To keep that change contained, the code treats "this site" as one scope (site roles, site-wide Timys) rather than assuming it in many places.

## Phases

1. **Local mode** (now): mode setting, name screen, open the running race, server requires a name, LAN listening and startup addresses.
2. **Accounts and passkeys:** `packages/auth` schema and migrations, setup link, passkey registration and sign-in, sessions, sign-out, device list, guards. Tests drive passkeys with a virtual authenticator.
3. **Email and invites:** email sending, users page, invite and recovery emails, admin and user roles, removing people.
4. **Event access:** event leads and officials, inviting to an event, landing page, actor from the session, permission checks on every console endpoint and stream. (Judge QR codes come with penalty entry.)
5. **Hardening and deployment** (done): origin checks, rate limits, headers, audit log, HTTPS deployment guide, a security review and its fixes.

Copying a local ledger's data up to a hosted one (roadmap phase 6) isn't part of this plan.

## Decided (2026-12-15)

- Two modes: local (no sign-in, name required) and network (passkeys).
- No organisations: one deployment is one club.
- Any user can create events and becomes the lead; the lead invites the officials.
- Penalty judges' tablets join an event by QR code with a judge-only key; no accounts.
- Invites and recovery links are sent by email by the system, with copy-link as a fallback. The hosted Apturo service sends through Amazon SES from Apturo's own domain; self-hosted copies can use SES or any SMTP server.

## Open questions

None at the moment.
