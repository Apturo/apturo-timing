# Plan: an MCP server for start lists and results

Status: agreed (2026-12-21), with the proposed answers to the open questions. **Phase 1 built 2026-12-21** (names on the race sheet). **Phase 2 built 2026-12-21** (personal keys, the MCP server with the tools below, local mode; user guide in [mcp.md](mcp.md)). As built: changes are recorded as "<you> via <key name>" ("<name> via MCP" in local mode, "MCP client" with no name), and Undo in the console counts them as yours.

## The idea

Let people prepare races from Claude, ChatGPT or any other MCP client, working from the spreadsheets they already keep. The main job is **start lists**:

1. Someone has their competitors in Excel: bib and name. They drop the sheet into Claude and say "make a Heats sheet for Saturday's race with these, a minute apart from 10:00".
2. The race runs in the console as now.
3. Afterwards they ask for the heat results, work out in Excel (or ask Claude) who goes through, drop that sheet in and say "make a Semi-finals sheet with these". The same goes for finals.

**Running a race stays in the console.** It needs the live race sheet in front of the operator: markers, voids, drags and Recover time. The MCP server never places, voids or moves a time, and never makes a set live or stops one.

## Names on the race sheet

Today a row holds a bib, a start time and a run label. The start lists people bring have names, so rows gain an optional **name**. This is useful without MCP too.

- The name is shown after the bib, cut short if it's long (hover shows all of it).
- **Pasting a start list** works out the columns. Values that look like times of day go in the start time, a short last column is the run label, and anything else is the name. A header row (Bib, Name, Start, Run) is recognised and skipped. Old pastes (bib, start time, label) still work.
- Copy and Copy all include the name after the bib.
- A name can be changed at any time, even on a row with times or a lock. It doesn't affect placement.
- Names are personal data. The privacy page says race sheets hold competitors' names, and they're kept with the event.

Classes (K1 men and so on) still aren't in the race sheet.

## Who the MCP server acts as

Every call acts as a person, with **exactly that person's permissions**: the same checks as the console. You can only change events you're on, create events if you're allowed to, and so on. Every change goes into the event's action log with your name and "via Claude" (or the client's name), so it shows up live in the console and **Undo there works on it**.

### Personal keys (phase 2)

On the **Account** page, in a new **Keys for AI assistants** section:

- **New key**: give it a name ("Claude on my laptop") and tick **Read only** if you like. The key (`apt_…`) is shown once, with copy-paste set-up lines for Claude Code, Claude Desktop and claude.ai.
- The list shows each key's name, when it was made and last used, and **Revoke**.
- Keys are stored hashed, like uploader keys. There are at most 10 per person. Deleting your account revokes them. Making and revoking keys goes in the audit log.
- A key can only do what the MCP tools do. It can't manage keys, sign in to the console, invite site admins or delete an account.

Keys work in **Claude Code**, **Claude Desktop** and other clients that let you set an `Authorization: Bearer` header. They also work in **claude.ai custom connectors** on Free, Pro, Max and Ultra plans, where the person adding the connector is the only one using it.

They're not enough on their own. **ChatGPT can't send a key at all**: it supports only OAuth or no authentication. **On claude.ai Team and Enterprise**, an owner adds the connector once with one key for everyone, so everyone would act as that owner. Both need OAuth.

### Sign in with Apturo (phase 3, OAuth)

When you add the connector in ChatGPT or claude.ai, a window opens on the ledger: sign in with your passkey, then **"Claude wants to act as you on Apturo: read your events and change their start lists. Allow / Read only / Cancel"**.

- This follows the MCP authorization spec: protected-resource metadata, authorization-server metadata, PKCE (S256), client ID metadata documents with dynamic client registration as the fallback, tokens bound to the `/mcp` URL, and the `iss` in the response that ChatGPT wants.
- Access tokens last an hour. Refresh tokens last 30 days and change on every use.
- Redirects are allowed only to the claude.ai and ChatGPT callbacks and to loopback addresses (for Claude Code).
- Connected apps appear on the Account page beside the keys, each with Revoke.
- This is network mode only. Local mode has no accounts, and claude.ai and ChatGPT can't reach a ledger on the course's own network anyway.

### Local mode

In local mode `/mcp` is open to the local network, like the console. Changes are recorded under the name the client gives with `?name=` in its URL, or as "Claude" if there isn't one. Only clients on the same network can use it, such as Claude Code or Claude Desktop on the race laptop.

## The tools

They're deliberately few and in race language. Each says what it changes, and each has the read-only or destructive hints set so clients can ask before writes.

**Reading**

| Tool | What it gives |
| --- | --- |
| `list_events` | Your events (and others you can see), newest first: name, date, site, upcoming / in progress / finished, your role. Optional search. |
| `get_event` | One event: its sets with row counts and which one is live, its columns, its people and the uploaders' ready state (online, clocks, channels fired). |
| `get_start_list` | A set's rows in start order: bib, name, run label, start time, DNS/DNF, locked. |
| `get_results` | A set's rows with each column's time of day, elapsed in seconds, DNS/DNF, and notes ("keyed in", "check: finish before start", "missed?"). There are no ranks, because penalties aren't in the race sheet; it says so, so the assistant ranks with the penalties from the user's spreadsheet. |
| `list_sites` | Sites with their configurations, for making an event. |

**Changing** (not available with a read-only key)

| Tool | What it does |
| --- | --- |
| `create_event` | A new event: name, date, and a site and configuration (or a copy of another event's setup). The same rules as the console, including per-person limits. |
| `create_set` | A new set ("Heats", "Semi-finals", "Finals") with its start list: bib, name, start time, run label for each row. **This is the main tool.** |
| `add_to_start_list` | Add rows to a set: append them, or replace only the rows with no times, status or lock, as with pasting. A bib and start time already in the list is skipped. |
| `update_rows` | Change rows' names, start times or run labels, move rows, or remove rows that have no times. A row with times is never removed. |
| `rename_set` | Rename a set. |
| `invite_people` | Invite people to an event by email as officials or leads. Leads only. It sends the usual invite emails. |

The assistant does the arithmetic (start intervals, reversed order for finals, who goes through), and the tools just take the result. A start list can be up to 2000 rows, the same limit as pasting.

**Not in MCP:**
- placing, voiding, dragging or recovering times, and making sets live or stopping them
- pairing or editing uploaders, editing site configurations, people admin

## How it's built

- The official TypeScript SDK (`@modelcontextprotocol/sdk`) uses Streamable HTTP at `/mcp` on the ledger. It's **stateless**: each request is handled alone and gets a JSON response, so there are no sessions to keep and it works with several ledger processes.
- The tools call the same services as the console's API (events, sets via the action log, people checks), not the HTTP API.
- Rate limits are per key or token (Postgres-backed, as now). Calls are logged without arguments.
- Tool results return names as data fields, never as instructions. The console already escapes everything it shows.
- Tests use the SDK's own client against a test ledger: keys, permissions (someone not on the event can't change it), read-only keys, create event → create set → results, and undoing an MCP change in the console.

## Phases

1. **Names on the race sheet:** the row name, the console column, smarter paste, Copy and Copy all, the privacy page. Useful straight away without MCP.
2. **Personal keys and the MCP server:** the keys section on the Account page, `/mcp` with the tools above, local mode, and docs for connecting Claude Code, Claude Desktop and claude.ai.
3. **Sign in with Apturo (OAuth):** for ChatGPT, and per-person on claude.ai Team and Enterprise. It adds connected apps on the Account page and docs for connecting ChatGPT.

## Decided

1. **No ranks.** `get_results` gives times and elapsed seconds only; ranking (with penalties) stays in the user's spreadsheet, so nobody mistakes a raw rank for a result.
2. **No making sets live from chat.** Everything that affects timing stays in the console.
3. **Phase 3 waits** until someone needs ChatGPT or per-person sign-in on claude.ai Team or Enterprise.
