# Security

Apturo Timing handles race results, competitors' names and people's accounts, and ledgers can run on the internet. We take security problems seriously.

## Reporting a problem

**Please don't open a public issue for a security problem.** Report it privately instead, using GitHub's [private vulnerability reporting](https://github.com/apturo/apturo-timing/security/advisories/new).

Include what you found, how to reproduce it, and what someone could do with it. We'll acknowledge your report within a few days, keep you informed, and credit you when it's fixed unless you'd rather not be named.

## What's in scope

- The ledger and its API, sign-in, keys and the MCP server
- The ledger console
- The uploaders (command-line and desktop app)
- The deployment guide's recommended setup

Problems with a particular club's or person's server (for example an old version or a weak configuration) should go to whoever runs it.

## Supported versions

The project is early, so only the latest code on `main` gets fixes. Run the latest version.

## How the system protects itself

The design is in [docs/security-plan.md](docs/security-plan.md), and how to run a ledger safely on the internet is in [docs/deploy.md](docs/deploy.md). In short: passkeys only (no passwords), a key per uploader that can only add impulses, an append-only impulse table and audit log, rate limits, and a strict Content Security Policy.
