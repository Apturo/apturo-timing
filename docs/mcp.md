# AI assistants (MCP)

This page is about the **ledger's** race sheets. For canoe slalom races, with penalties and finals, connect your assistant to the slalom app instead: see [slalom-assistants.md](slalom-assistants.md).

The ledger has an MCP server at `/mcp`. It lets Claude or another AI assistant set up races from the spreadsheets you already keep. Typical requests:

- "Make a Heats set for Saturday's club race with these competitors, a minute apart from 10:00", with your competitor list attached.
- "Get the heat results", then "make a Semi-finals sheet with these" once you've worked out who goes through.
- "Create an event at Mangahao for 14 March using the Shed configuration, and invite sam@example.org as an official."

**Running a race stays in the console.** The assistant never places, voids or moves a time, and never makes a set live. Its changes show up live on the race sheet, under your name and the key's name ("Ada via Claude on my laptop"). The console's **Undo** reverses them like your own. Rows that already have times are never removed or changed by the assistant, except to correct a competitor's name.

Results are raw: each run's times of day and elapsed seconds, exactly as the timing device recorded them. **There are no penalties and no ranks.** Rank with the penalties in your own spreadsheet, or ask the assistant to work it out from them.

## Connecting (network mode)

1. In the console, open **Account** › **Keys for AI assistants**. Name the key (for example "Claude on my laptop"), tick **Read only** if the assistant should only look, and press **Make a key**. You'll be asked for your passkey if you haven't used it in the last 10 minutes.
2. The key (`apt_…`) is shown **once**, with ready-to-copy set-up lines:
   - **Claude Code:** `claude mcp add --transport http apturo https://<your ledger>/mcp --header "Authorization: Bearer apt_…"`
   - **Claude on the web or the desktop app** (personal plans): Settings › Connectors › Add custom connector. Use the server URL `https://<your ledger>/mcp` with no sign-in, and add the request header `Authorization` with the value `Bearer apt_…`. Claude's servers connect to the ledger, so the ledger must be on the internet over HTTPS.
   - **Any other MCP client** that can send a header: Streamable HTTP at `/mcp`, with the header `Authorization: Bearer apt_…`.
3. The key acts as you, with exactly your permissions. It sees and changes only the events you're on. It can't sign in to the console, manage keys or run a race. Revoke it on the Account page at any time, and it stops working straight away. Deleting your account revokes all your keys.

You can have up to 10 keys. "Last used" on the Account page shows which ones are in use.

**Not yet:** ChatGPT and Claude Team or Enterprise plans. ChatGPT can't send a key, and on a Team or Enterprise plan one key would be shared by everyone in it. Both need "Sign in with Apturo" (OAuth), which is planned for when someone needs it (see [mcp-plan.md](mcp-plan.md)).

## Local mode

At the course, `/mcp` is open to the local network like the console, and needs no key. Add your name to the URL so your changes are recorded under it: `http://<laptop>:3100/mcp?name=Sam`. Changes then show as "Sam via MCP", and Sam's Undo in the console covers them. Only assistants running on the same network can reach it (Claude Code, or another MCP client on the laptop). Claude on the web can't.

## Tools

| Tool | What it does |
| --- | --- |
| `list_events` | Your events, newest first, optionally searched |
| `get_event` | An event's sets, columns and timing devices' status |
| `get_start_list` | A set's rows: bib, name, run label, start time, status, locked |
| `get_results` | A set's times and elapsed seconds, with notes for backup and keyed-in times and times to check |
| `list_sites` | Sites and their configurations, for new events |
| `create_event` | A new event from a site configuration or an earlier event's setup |
| `create_set` | A new set with its start list (bib, name, start time, run label) |
| `add_to_start_list` | Append to a set, or replace the rows that have no times yet |
| `update_rows` | Change names, start times or run labels, reorder, or remove rows that have no times |
| `rename_set` | Rename a set |
| `invite_people` | Add officials or leads by email (network mode, leads only) |

A read-only key gets only the first five.

An **archived** event (see [retention-plan.md](retention-plan.md)) still answers the reading tools, from what was saved when it was archived: `get_results` gives Start and Finish only, with no splits. The changing tools refuse it.

## For developers

The server uses the official TypeScript SDK, Streamable HTTP and **stateless** mode. Each POST stands alone and gets a JSON answer; GET and DELETE return 405. The tools call the console's own services, so the same permission checks apply. Calls are limited to 120 a minute per key (per address in local mode). Requests with an `Origin` header from another site are refused, so a web page can't drive it from someone's browser. Code: `apps/ledger/src/mcp/`, keys in `apps/ledger/src/account/personal-keys.*`, tests in `apps/ledger/test/mcp.e2e.test.ts`.
