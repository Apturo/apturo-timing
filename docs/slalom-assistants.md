# AI assistants for slalom races (MCP)

The slalom app has an MCP server at `/mcp`. It lets Claude, or another AI assistant, set up races in plain words:

- "Make a race at Mangahao on 14 March, heats and a final", then "put this list in the heats", with your spreadsheet attached.
- "Who goes through to the final if we take the top 10 in each class?", then "Fill the final, first start 14:00, a minute apart."
- "How did the Hutt paddlers do on Sunday?"

**The app works out the results; the assistant never does.** Ranks, penalties, ties and who goes through come from the same rules as the Results tab. **How many go through is always the organiser's decision**, from the race's rules or invitation: no numbers are built in, and the assistant is told to ask.

**Filling a final takes two steps.** The assistant first gets a preview, with a warning for anything that could still change (boats to come, gates not marked, ties for the last place), and shows it to you. Filling the run needs the preview's code. If a result has changed since, it's refused, and the assistant has to preview again.

**Running a race stays in the app.** The assistant can't enter or change times or penalties, start or stop timing, publish a race, or delete a race or a run. Boats that have started can only have their name or club corrected.

## Connecting (network mode)

1. In the slalom app, open **AI assistants** in the menu. Name the key, tick **It can look, but not change anything** if that's all you need, and press **Make a key**.
2. The key (`aps_…`) is shown **once**, with lines to copy:
   - **Claude Code:** `claude mcp add --transport http apturo-slalom https://<your slalom app>/mcp --header "Authorization: Bearer aps_…"`
   - **Claude on the web or the desktop app** (personal plans): Settings, Connectors, Add custom connector. Use the address `https://<your slalom app>/mcp` with no sign-in, and add the request header `Authorization` with the value `Bearer aps_…`.
   - **Any other MCP client** that can send a header: Streamable HTTP at `/mcp`.
3. The key works as you, only on the races you're on (for an operator too). Changes show under your name and the key's, such as "Ada via Claude on my laptop". Remove the key on the same page and it stops working at once.

You can have up to 10 keys. A key rests if you haven't signed in to the slalom app for 90 days, and works again once you do.

**Apturo's hosted app sleeps** when nobody has used it for a while, and an assistant can't wake it. If it can't connect, open the app and give it a minute.

**Not yet:** ChatGPT, and Claude on Team or Enterprise plans, which need "Sign in with Apturo" for assistants (see [mcp-plan.md](mcp-plan.md), phase 3).

## On a laptop (local mode)

No key is needed. Add your name to the address, and your changes are recorded under it: `http://<laptop>:3200/mcp?name=Sam`. Only an assistant running on the same network can reach it, such as Claude Code.

## Tools

| Tool | What it does |
| --- | --- |
| `list_races` | The races you're on, latest first |
| `get_race` | A race's kind, classes and runs, and how far each run has got |
| `get_start_list` | A run's start list |
| `get_results` | Results by class, overall or for one run, with penalties included |
| `preview_who_goes_through` | Who goes through to a semi-final or final, its start list and warnings. Changes nothing |
| `fill_run_from_results` | Fills the run with exactly what was previewed, and keeps the rule followed in the race's history |
| `create_race` | A new race, with you as its lead. Not public until you publish it |
| `add_to_start_list` | Adds boats to the end of a start list |
| `change_start_list` | Corrects, moves or removes boats |

A key that can only look gets the first five.

## What the assistant's company sees

What the assistant reads (start lists and results, with names and clubs) goes to the company that runs it, under its terms. It never gets dates of birth or email addresses.

## For developers

The server uses the official TypeScript SDK, Streamable HTTP and stateless mode: each POST stands alone. The tools call the same services as the app. Calls are limited to 120 a minute per key (per address in local mode), and requests from other sites' web pages are refused. Code: `apps/slalom/src/mcp/`. Tests: `apps/slalom/test/mcp.e2e.test.ts`.
