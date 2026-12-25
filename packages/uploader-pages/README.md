# uploader-pages

The Uploaders pages, drawn by both the ledger console and the slalom app so the two can't drift apart: the list (search, Identify, adding one by its pairing code), an uploader's page (status, impulses, details, where it's used, admins, connecting a device, keys) and all of its impulses.

- `status.ts`: how an uploader is described (online, last impulse, missed impulses, clock), the order people are most likely to want them in, watching for one to fire, and whether one needs looking at.
- `pages.ts`: `initUploaderPages(ctx)` returns `route(hash)`, which draws the page for an address if it's one of these. Each app gives what differs in the context: how to draw and ask, its ledger client (the slalom app's goes through its own server), links to sites, whether to offer keys (registering with a key, New key, Clone: the ledger only), and `readOnly` for when uploaders can only be looked at.

The class names are the console's (`apps/ledger-console/src/style.css`); the slalom app styles them under `.uppages`. Both apps list this folder as a Tailwind `@source`.
