# Running a ledger on the internet

How to run the ledger in **network mode** (passkey sign-in) on a server of your own, behind [Caddy](https://caddyserver.com) for HTTPS. For a ledger at the course on a LAN, local mode needs none of this: see the [ledger README](../apps/ledger/README.md).

The example uses one Linux server (Debian or Ubuntu) with the ledger, Postgres and Caddy on it, and the address `timing.example.org`. Replace it with yours.

## What you need

- A server with a public IP address, and a DNS name pointing at it (an `A` and/or `AAAA` record for `timing.example.org`).
- Ports 80 and 443 open to the internet (Caddy uses 80 to get its certificate). Nothing else needs to be open: the ledger listens on 127.0.0.1 only.
- Node.js 24 or newer, and pnpm (`corepack enable`).
- PostgreSQL 16 or newer.
- A way to send email: Amazon SES or any SMTP server (see [Email](#email)).

## 1. Postgres

```sh
sudo apt install postgresql
sudo -u postgres createuser --pwprompt ledger
sudo -u postgres createdb --owner ledger ledger
```

Keep Postgres listening on localhost only (the default).

## 2. The ledger

There's also a Docker image (see [the ledger's README](../apps/ledger/README.md#running-it)). This guide runs it directly.

Run it as its own user, from a checkout of the repo:

```sh
sudo useradd --system --create-home --home-dir /opt/apturo-timing apturo
sudo -u apturo git clone <repo URL> /opt/apturo-timing/app
cd /opt/apturo-timing/app
sudo -u apturo pnpm install --frozen-lockfile
sudo -u apturo pnpm build
```

Settings go in `/etc/apturo-timing/ledger.env`, readable only by root and the service:

```sh
LEDGER_MODE=network
PUBLIC_URL=https://timing.example.org
SITE_NAME=Riverside Canoe Club timing
DATABASE_URL=postgres://ledger:<password>@localhost:5432/ledger
PORT=3100
# HOST defaults to 127.0.0.1 in network mode: only Caddy can reach it.
# TRUST_PROXY defaults to loopback in network mode: the client address comes from Caddy's X-Forwarded-For.

MAIL_TRANSPORT=ses
MAIL_FROM=Riverside timing <timing@example.org>
AWS_SES_REGION=ap-southeast-2
# AWS_SES_ACCESS_KEY_ID=...
# AWS_SES_SECRET_ACCESS_KEY=...

# Who can make an account: invite (default) or open (anyone, from the sign-in page).
# SIGNUP=invite

# Optional, for scripts (acts as an operator). At least 24 random characters.
# LEDGER_ADMIN_TOKEN=

# Optional: a read-only token for an app you run beside the ledger, such as the slalom app
# (every uploader's impulses, nothing else). Or make read keys for chosen uploaders under
# Connected apps in the console. At least 24 random characters.
# LEDGER_READ_TOKEN=
# Its address, if it signs people in with this ledger ("Sign in with Apturo"). Read keys made
# under Connected apps can have an address instead.
# READ_TOKEN_APP_URL=https://slalom.example.org

# Privacy: who to contact, and how long the audit log (emails, sign-in addresses) is kept.
PRIVACY_CONTACT=privacy@example.org
# AUDIT_KEEP_DAYS=400
# How long raw impulses are kept (at least 30). Events unused this long are archived first.
# IMPULSE_KEEP_DAYS=90
# Or link your own pages instead of the built-in ones:
# TERMS_URL=https://example.org/timing-terms
# PRIVACY_URL=https://example.org/timing-privacy

# Optional, turns on /metrics for Prometheus. At least 24 random characters.
# METRICS_TOKEN=
```

```sh
sudo chown root:apturo /etc/apturo-timing/ledger.env
sudo chmod 640 /etc/apturo-timing/ledger.env
```

A systemd service, `/etc/systemd/system/apturo-ledger.service`:

```ini
[Unit]
Description=Apturo timing ledger
After=network-online.target postgresql.service
Wants=network-online.target

[Service]
User=apturo
WorkingDirectory=/opt/apturo-timing/app
EnvironmentFile=/etc/apturo-timing/ledger.env
ExecStart=/usr/bin/node apps/ledger/dist/main.js
Restart=on-failure
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now apturo-ledger
journalctl -u apturo-ledger -f
```

Migrations run at start-up. The first start with no accounts prints a one-time **setup link** in the log; open it to make the first admin's account and passkey. (It lasts an hour; restart the service for a new one.)

## 3. Caddy

Install Caddy from its [Debian/Ubuntu packages](https://caddyserver.com/docs/install#debian-ubuntu-raspbian), then `/etc/caddy/Caddyfile`:

```caddy
timing.example.org {
	encode zstd gzip
	reverse_proxy 127.0.0.1:3100 {
		# Event streams (server-sent events) must not be buffered.
		flush_interval -1
	}
}
```

```sh
sudo systemctl reload caddy
```

Caddy gets and renews the certificate itself and redirects http to https. The ledger sets its own security headers (Content-Security-Policy, HSTS over https, no framing, no sniffing), so nothing else is needed in the Caddyfile.

If something other than Caddy on the same machine sits in front (a load balancer, Cloudflare), set `TRUST_PROXY` to the number of proxies in front of the ledger (e.g. `2`) or their addresses, so sign-in rate limits and the audit log see the real client address. Never trust a proxy you don't run: anyone could then pretend to be any address.

## Email

Invites and recovery links are sent by email.

**Amazon SES** (`MAIL_TRANSPORT=ses`):

1. In the SES console, in the region you set as `AWS_SES_REGION`, verify the domain you send from (`example.org`) and add the DKIM records it gives you.
2. Ask AWS to move the account out of the SES sandbox, or invites only reach verified addresses.
3. Give the ledger permission to send, and nothing else:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [{ "Effect": "Allow", "Action": "ses:SendEmail", "Resource": "*" }]
   }
   ```

   On EC2, attach it to the server's role and leave `AWS_SES_ACCESS_KEY_ID` unset. Elsewhere, make an IAM user with only this policy and set both keys.

**SMTP** (`MAIL_TRANSPORT=smtp`): set `SMTP_URL`, e.g. `smtps://user:password@smtp.example.org:465`, and `MAIL_FROM`.

Check it works by inviting yourself from the People page. If sending fails, the console says so and shows the link to pass on another way.

## Backups

Everything is in Postgres: impulses, race sheets, accounts, the audit log. A nightly dump, kept off the server:

```sh
# /etc/cron.d/apturo-ledger-backup
15 3 * * * postgres pg_dump -Fc ledger > /var/backups/ledger-$(date +\%a).dump
```

This keeps a week of dumps (one per weekday); copy them somewhere else too. To restore into an empty database: `pg_restore -d ledger /var/backups/ledger-Mon.dump`. Test a restore now and then.

## Updating

```sh
cd /opt/apturo-timing/app
sudo -u apturo git pull
sudo -u apturo pnpm install --frozen-lockfile
sudo -u apturo pnpm build
sudo systemctl restart apturo-ledger
```

Migrations apply on start. Take a backup first. Avoid updating during a race: open event streams reconnect, but there's no point risking it.

## Uploaders

Each Timy's uploader needs the ledger's address (`https://timing.example.org`). Started without a key, it prints a **pairing code** and a link; whoever types the code into the console's Uploaders page (signed in) becomes the uploader's admin, and the uploader keeps its key in its queue folder. Codes last 15 minutes, and asking for them is limited to 20 per 15 minutes per address. Registering by hand (Uploaders › Register with a key, or `POST /v1/uploaders`) still works; that key is shown once. Revoke a key when a box is lost or retired.

Uploaders check in about every 30 seconds (`POST /v1/checkin`), which is what the console's online/offline status and clock check use.

## Monitoring

- **Up or down:** point an uptime checker at `https://timing.example.org/health`. It answers `{"ok":true}` with 200 when the ledger and its database are working, and 503 when the database can't be reached.
- **Metrics:** with `METRICS_TOKEN` set, `GET /metrics` gives Prometheus text (send the token as `Authorization: Bearer …`). Caddy passes it through like any other path. Counts only, no names or emails. Each ledger process keeps its own counters, so scrape every process.
- **Worth alerting on:**
  - `ledger_db_up == 0`, or `ledger_listen_connected == 0` for more than a minute (live screens stop updating).
  - `ledger_uploader_queue_max` growing during a race (an uploader can't deliver).
  - `ledger_uploaders_device_disconnected > 0` while an event is live (a Timy cable or adapter).
  - A jump in `ledger_rate_limited_total` or in `ledger_http_responses_total{status="5xx"}`.
- **Logs** go to the journal (`journalctl -u apturo-ledger`).

## Privacy

The console has a **privacy** page (`#/privacy`) and **terms of use** (`#/terms`), linked from the sign-in screen, sign-up and Account. They describe what the software keeps and for how long, using `PRIVACY_CONTACT`, `AUDIT_KEEP_DAYS` and the session length. Read them before opening sign-up and check they fit your country's privacy law; link your own with `TERMS_URL` and `PRIVACY_URL` if they don't. An hourly clean-up removes audit entries older than `AUDIT_KEEP_DAYS`, ended sessions, spent links, old pairing codes and expired rate-limit counts.

Once a day, when no race is on, the ledger also **purges**: events with no activity for `IMPULSE_KEEP_DAYS` (90) are archived, keeping each run's start, finish and elapsed time, and then impulses that old which no open event can use are removed, a few thousand at a time. If races keep it from running for a week, it runs anyway, gently (it's safe mid-race). Each run is recorded in `ledger.purge_runs`. To see what it would do, or run it by hand: `pnpm --filter @apturo-timing/ledger purge --dry-run` (drop `--dry-run` to run it; `--force` runs even during a race). Your nightly backups keep removed impulses for as long as you keep the backups.

## Things to know

- **More than one process** is fine: rate limits are counted in Postgres (`RATE_LIMIT_STORE=postgres`, the default), and live updates between browsers go through Postgres notifications. Put the processes behind Caddy's load balancing on the same database.
- **Passkeys are tied to the host name** in `PUBLIC_URL`. Moving to a new address means everyone makes new passkeys (by recovery email), so pick the name before people sign up.
- **Everyone signed in can see every uploader** and choose which feed their event, by design. Keys are shown only to an uploader's admins (and operators).
- **Limits per person** (`LIMIT_*`, see the ledger README) keep mistakes and abuse bounded once sign-up is open; operators aren't limited.
- **The audit log** (People › Audit log) records sign-ins, failed sign-ins, sign-ups, invites, recovery, role changes, deleted accounts, people added to and taken off events, uploaders (including ones added by pairing code), keys, sites and organisations, with the address and browser. The database refuses changes or deletions to it, except the hourly clean-up of entries older than `AUDIT_KEEP_DAYS` (never under 30 days old).
