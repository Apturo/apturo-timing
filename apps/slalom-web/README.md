# Slalom web page

The slalom app's web page: the races list and the **timing shed's run sheet**. The slalom app serves it (from `dist/`, or `SLALOM_WEB_DIR`), so the page and the API share one origin.

- **The run sheet** is the ledger console's race sheet plus slalom: one row per boat in start order with bib, name, class (when there's more than one), each timing point, Elapsed, the gates in their **section lanes** (gate numbers above), **Pen**, **Total** and **rank in class**.
- **Times work as on the ledger console:** the pink marker shows where the next time lands; click an empty cell to move it there, click the marked cell to pause or resume; right-click a time for Recover time, Key in, False time and ×; drag a time onto another boat to move or swap it; drag a bib to reorder; cell colours show backup, manual (a button or a tap) and keyed-in times.
- **Penalties:** click a gate cell for 0, 2 or 50, saved as your mark (entered in the shed), counting like any judge's. Chips: a dot for 0, amber 2, red 50, a dashed outline for not marked yet, **violet for outstanding** (the boat has gone past that section and nobody has marked it), a ring where judges disagree. A total with gates still to mark is grey with "…" ("waiting on section 2").
- **On course:** each boat on the course with its running time and its gates so far, and the next start with a countdown.
- **Live:** the page follows `GET /v1/events/:id/changes` and fetches the event again when anything changes. Cells someone else just changed light up blue for a few seconds. A change someone else got to first is refused with a note saying what's there now.
- **Undo** (or Ctrl+Z) takes back your own last change.
- **Signing in:** in local mode you type your name. In network mode you **Sign in with Apturo** (on the ledger, with your passkey) and see the races you're on. A race's leads share an **officials' link** under Setup › People, and anyone signed in who opens it joins the race.
- **Setup:** timing points, each run's course (gates and sections), and pasting a start list from Excel with classes. Timing points come from a **site's setup** in the ledger (chosen when making the race, or in Setup while it has none), or are added by hand: a start or finish has a **Main**, a **Backup** and a **Manual** channel, a split a Main one, each an uploader and a channel, whatever the device (Main: a beam or a phone's line; Backup: a second sensor; Manual: a push button or a tap). **Fire to set** fills one in: press it, make that channel fire, and the app finds which uploader and channel it was (a main sensor and its backup firing together fill both). The uploader lists put yours first (the ones you keep in the ledger), then those used at the race's site, then the rest, found by name.

## Development

```sh
pnpm --filter @apturo-timing/slalom-web dev   # http://localhost:5174, API calls go to a slalom app on :3200 (SLALOM_URL)
pnpm --filter @apturo-timing/slalom-web build # dist/, served by the slalom app
```
