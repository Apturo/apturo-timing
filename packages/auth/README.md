# Auth

Accounts, passkey sign-in and sessions for **network mode** (see [docs/security-plan.md](../../docs/security-plan.md)). Local mode doesn't use any of this. The ledger uses it first; race control and penalty entry will reuse it.

- **No organisations.** One deployment is one club; site roles are `admin` and `user`.
- **Passkeys only**, through [SimpleWebAuthn](https://simplewebauthn.dev). A user can have several. Passkeys are tied to the host name in `PUBLIC_URL`.
- **Sessions** are a random token in an `HttpOnly`, `SameSite=Lax` cookie (`Secure` over https); only a SHA-256 hash is stored. They last 30 days and slide with use.
- **One-time links** store only a hash of their token and work once: the first-start **setup** link (1 hour), **invites** (7 days; a new invite to the same address replaces the old one) and **recovery** (30 minutes; adds a passkey to an existing account and signs in). Invites and recovery are emailed through `@apturo-timing/mail` and also returned, so they can be passed on another way.
- **People**: admins change roles, remove (signed out, links revoked, can't sign in) and restore people. The site always keeps at least one admin.
- **Recovery requests** answer the same whether or not the address has an account, aren't sent twice within a minute, and at most 3 an hour per account.
- **User verification** (fingerprint, face or PIN) is required on every passkey use. Adding another passkey to an account needs a sign-in in the last 10 minutes.
- **Audit log** (`AuditLog`, `auth.audit` table): append-only record of sign-ins (and failures), accounts, passkeys, roles, removals, invites and recovery, with who, client address and browser. Apps wrap each request in `runWithRequest()` so entries pick these up; `record()` never throws. The migration adds triggers that refuse updates and deletes.

| Export | What |
| --- | --- |
| `@apturo-timing/auth` | `AuthService` (framework-free: passkey ceremonies, sessions, links), `AuditLog` and request context, cookie helpers, schema |
| `@apturo-timing/auth/schema` | Drizzle tables in the `auth` Postgres schema. Apps include them in their own migrations |
| `@apturo-timing/auth/api` | Browser-safe request and response schemas and `AuthClient` |
| `@apturo-timing/auth/testing` | `SoftAuthenticator`, a software passkey authenticator for tests (pass `false` as the second argument for one without user verification) |

The HTTP layer (NestJS controller and guards) lives in each app; see `apps/ledger/src/auth`.
