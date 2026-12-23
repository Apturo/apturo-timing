# Slalom web page

The slalom app's web page: the races list and the **timing shed's run sheet**. The slalom app serves it (from `dist/`, or `SLALOM_WEB_DIR`), so the page and the API share one origin.

- **The run sheet** is the ledger console's race sheet plus slalom: one row per boat in start order with bib, name, class (when there's more than one), each timing point, Elapsed, the gates in their **section lanes** (gate numbers above), **Pen**, **Total** and **rank in class**.
- **Times work as on the ledger console:** the pink marker shows where the next time lands; click an empty cell to move it there, click the marked cell to pause or resume; right-click a time for Recover time, Key in, False time and ×; drag a time onto another boat to move or swap it; drag a bib to reorder; cell colours show backup, manual (a button or a tap) and keyed-in times.
- **Penalties:** click a gate cell for 0, 2 or 50, saved as your mark (entered in the shed), counting like any judge's. Chips: a dot for 0, amber 2, red 50, a dashed outline for not marked yet, **violet for outstanding** (the boat has gone past that section and nobody has marked it), a ring where judges disagree. A total with gates still to mark is grey with "…" ("waiting on section 2").
- **On course:** each boat on the course with its running time and its gates so far, and the next start with a countdown.
- **Live:** the page follows `GET /v1/events/:id/changes` and fetches the event again when anything changes. Cells someone else just changed light up blue for a few seconds. A change someone else got to first is refused with a note saying what's there now.
- **Undo** (or Ctrl+Z) takes back your own last change.
- **Signing in:** in local mode you type your name. In network mode you **Sign in with Apturo** (on the ledger, with your passkey) and see the races you're on. A race's leads share an **officials' link** under Setup › People, and anyone signed in who opens it joins the race.
- **Setup:** timing points, each run's course (gates and sections), and pasting a start list from Excel with classes. **Timing points** are a list in course order (start, splits, finish) with each channel as a chip, **Main**, **Backup**, **Manual**, whatever the device (a beam or a phone's line; a second sensor; a push button or a tap), ticked once it has fired in the last three hours, and a bar counting how many still need checking ("6/8 channels have fired. Still to check: …"). They come from a **site's setup** in the ledger (chosen when making the race, or in Setup while it has none) or are added in the side panel: choose Start, Split or Finish, then make the channel fire (the panel listens to the uploaders shown below it for two minutes; a main sensor and its backup firing together fill both) or **pick a free channel** on an uploader's card. Cards show this race's uploaders, yours, the site's and any found with **Find another uploader**, each Online or Offline, with the channels it has sent on (the app can't know a device's channels) and **Other…** to type one. **Edit** renames a point, changes its channels, moves it earlier or later, or removes it (not while a boat has a time there).

## Development

```sh
pnpm --filter @apturo-timing/slalom-web dev   # http://localhost:5174, API calls go to a slalom app on :3200 (SLALOM_URL)
pnpm --filter @apturo-timing/slalom-web build # dist/, served by the slalom app
```
