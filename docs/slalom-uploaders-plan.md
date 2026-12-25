# Plan: uploaders and the clock check in the slalom app

Status: agreed (2026-12-25). The Ledger link goes in step 4, before Sites moves. **Step 1 built** (PR #75). **Step 2 built** (the clock check; missed impulses come with the Uploaders pages in step 4, where they can be cleared). **Step 3 built** (the `uploaders` permission, and the slalom app's routes that use it). **Step 4 built** (the shared Uploaders pages, Add an uploader in Setup, the Ledger link gone, and the apps that can change your uploaders on the ledger's Account page). **Step 5 built** (Sites, and Save as a site's setup).

## The aim

Someone running a slalom race never has to open the ledger. Today they must, to pair a new uploader, and there they can easily make a ledger event by mistake instead of a slalom race.

So the slalom app gets its own **Uploaders** pages, with the same menu, layout and words as the ledger's. The ledger still holds the uploaders: there's one list, and an uploader added in either app shows in both.

## Where people end up in the ledger today

1. **Pairing.** The slalom app can only choose uploaders that are already paired.
2. **The uploader apps' pairing links.** The desktop, iPhone and Android apps open or share `<ledger>/#/pair/<code>`, which lands on the ledger's Uploaders page with the whole ledger menu beside it.
3. **Making an account.** Someone who signs up on the way into the slalom app finishes from an email link, which leaves them on the ledger's Dashboard.
4. **The ledger's Events page** still says the slalom app is "coming soon" and to use a ledger event until then.
5. **The slalom app's own menu** has a Ledger link under Timing.

## The menu

| Ledger | Slalom app now | Slalom app after |
| --- | --- | --- |
| Timing: Events, Sites, **Uploaders** | Racing: Your races, Events, Your paddlers | Racing: the same |
| | Timing: Ledger ↗ | Timing: **Sites** (step 5), **Uploaders** |

As in the ledger, Uploaders carries a red count when some of yours need looking at. The Ledger link goes.

## The Uploaders pages

The same as the ledger's:

- **The list:** yours first, search, device, admins, status (online, last impulse, can't reach its device, missed impulses), and **Identify** (make a device fire and it comes to the top).
- **Add an uploader:** type the pairing code and an optional name. You look after it from then on.
- **An uploader's page:** status and clock, latest impulses and Show all, name, device and notes, where it's used, admins, **Connect a device** (a code from a replacement computer or phone), and its keys, which can be revoked.

Left in the ledger, because only people writing their own uploader need them: Register with a key, New key and Clone.

**Setup gets the shortcut.** Beside "Find another uploader" in a race's Setup, **Add an uploader** takes the code without leaving the race. The new uploader is then in the list, ready for its channels to be set by firing them.

**One set of code.** The ledger's uploader pages (`apps/ledger-console/src/places.ts`) already take what they need from outside. Their uploader half moves into a shared package that both apps draw, so the two can't drift apart.

### Local mode

Uploaders on the course network register themselves, so there's no code to type and the page shows what it shows on a local ledger. If a laptop's slalom app follows an online ledger, it has nobody signed in to that ledger: Uploaders is then read-only and says to add new ones in the hosted app.

## How the slalom app may change uploaders

Its key is read-only, and stays so. A key that could change uploaders for everyone would be a serious thing to leak. Instead, the app acts **as the person signed in**, through Sign in with Apturo:

- Signing in asks for one more permission, `uploaders`. The ledger gives the slalom app a token for that person.
- The token works only on the uploader routes above, and only does what that person could do in the ledger. It can't touch events, accounts, organisations, or make new keys (pairing starts the waiting uploader's own key). An operator's powers over everyone's uploaders don't carry over.
- It lasts as long as the slalom sign-in (14 days at most). It stops at once on signing out, when the account is disabled or deleted, when the app's key is revoked or replaced, or when they end a sign-in, delete a passkey or recover their account in the ledger.
- The slalom server keeps it encrypted and makes the calls. The browser never sees it. It's encrypted with a key made from the browser's sign-in cookie, which the server doesn't keep, so a copy of the database can't use it.
- The ledger's rate limits and per-person limits apply to the person, not to the slalom server's address. Its audit log records the person, and that it came through the slalom app.

People already signed in when this ships are asked to sign in again the first time they add or change an uploader, not before. Until then they see every uploader, read with the app's own key.

## The clock check

Run times are finish minus start. When different uploaders time the start and the finish, any difference between their clocks goes straight into every run time.

**What's compared.** Every uploader already reports its device's clock against the ledger's about every 30 seconds, and the ledger's ready check uses it. The read API passes it on: `GET /v1/read/uploaders` gains the check-in time, whether the device is connected, the clock difference and missed impulses. The comparison itself moves into shared code, so both apps give the same answer.

| What the race uses | What it says |
| --- | --- |
| One uploader for everything | Nothing to compare: run times are right even if its clock isn't. A quiet note if it's more than 1 s from real time |
| Several, within 0.05 s | Clocks agree |
| Several, further apart | "Finish box is 0.32 s ahead of Start box. Sync the clocks before racing." |
| One isn't reporting its clock | "No clock check for Finish box", never "agree" |
| One is offline | "Not checked since 10:42" |

Backup and manual channels count too, since their times get used when the main one misses.

**Where it shows.**

- **Setup:** beside "6/8 channels have fired", with each uploader's own clock on its card.
- **The race bar**, on every race page: the timing status turns amber.
- **Make live:** a warning with the difference in it. It never blocks; the operator decides.
- **During the race:** the run sheet's warning bar, if clocks drift apart or a device's clock is changed.

**Limits to be honest about.**

- The difference is measured over the network, so it's good to a few hundredths of a second on a poor mobile connection. It catches a clock that was never synced, not a drift of a few thousandths. Syncing Timys by cable each race day stays the advice.
- Phones send times already moved onto the ledger's clock, so they always read as zero. A phone beside a Timy is a fair check of the Timy. Two phones will always "agree"; a phone that hasn't synced yet marks its times `unsynced`, which shows as "not synced yet".
- It only warns. It never corrects a time.

## Keeping slalom people out of ledger events

- **Pairing links** open a page with no ledger menu: the code, a name and **Add**. Then: "Added. Open Apturo Slalom, or carry on in the ledger." This works with the uploader apps people already have, with no update.
- **Signing up** from the slalom app ends back in the slalom app, even when the email link is opened on another device.
- **The ledger's Events page** links to the slalom app instead of saying "coming soon".

## Build order

Each step is its own pull request to main. Ledger changes are released before the slalom changes that need them.

1. **Doors out of the ledger:** the pairing page, the way back after signing up, and the Events note. Ledger only, and useful by itself.
2. **The clock check:** the read API, the shared comparison, then Setup, the race bar, Make live and the run sheet.
3. **Acting as the signed-in person:** the `uploaders` permission in the ledger, and the slalom app keeping its token. Gets a security review of its own.
4. **Uploaders in the slalom app:** the shared pages, the menu, Add an uploader in Setup, and the Ledger link removed.
5. **Sites**, moved across the same way, with "Save as a site's setup" from a race.

## Sites

The ledger's Sites pages are in the shared package too, and the slalom app's menu has **Sites** above Uploaders. The slalom app says *setup* and *timing point* where the ledger says *configuration* and *column*.

- **Its own permission.** People agreed to the app looking after their uploaders, so changing sites is a second one, `sites`, asked for at the same time from now on. Someone signed in from before keeps their uploaders, and can look at sites until they sign in again. An operator allows an app both with the same tick under Connected apps.
- **The same rules as in the ledger:** anyone signed in can add a site or change its setups, every change is a new version that can be restored, and races keep their own copy. A setup can't be made from a ledger event through an app, since events stay closed to apps.
- **Save as a site's setup**, in a race's Setup, keeps its timing points at a site: a new setup, a new version of one there, or at a new site.
- **Known limit:** the ledger stops others changing a site's setups while a *ledger* event is on there. It can't see slalom races, so they don't. Nothing is lost by it: a race under way never changes when a setup does.

## Tests that matter

- The token is refused on every ledger route except the uploader ones, for another person's uploader, and after signing out, disabling the account or revoking the key.
- Two people behind one slalom server don't share rate limits.
- Clock check: one uploader, two that agree, two that don't, offline, no clock, phone beside Timy.
- In a browser: a brand new person signs up from the slalom app, adds an uploader, sets up a race and makes it live, without seeing the ledger's menu.
