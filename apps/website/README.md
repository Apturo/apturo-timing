# Website

The public website for all of Apturo Timing, at [timing.apturo.app](https://timing.apturo.app): how uploaders, the ledger and timing programs fit together, for any sport where competitors start one at a time, where to get them and how to run them. `index.html` is How it works, `race-sheet.html` and `slalom.html` are about the two timing programs, and `setup.html` is Get started.

The front page is for every sport. Each timing program gets a short summary there, a line in the **Timing programs** menu (repeated in each page's header) and a page of its own, which is where its details and its links to races go.

It's for every sport the ledger suits, not only canoe slalom: the drawing at the top (`src/race.ts`) takes turns between a skier, a mountain bike and a kayak. `public/share.jpg` is the picture shown when someone shares a link.

It's plain HTML with almost no script, so it opens at once and search engines can read it. Styles and pictures are in `src/`, with the slalom app's colours and type (`apps/slalom-web/src/style.css`). The pictures are the real screens with a made-up club, in dark and light. `src/site.test.ts` checks the links and pictures.

```sh
pnpm --filter @apturo-timing/website dev     # http://localhost:5175
```

It's hosted as files on S3 behind CloudFront (`infra/lib/website-stack.ts`). Every merge to `main` deploys it to timing-staging.apturo.app, and a `website-v*` tag to timing.apturo.app.

The website was first at slalom.apturo.app/timing.html and /setup.html. Those addresses send people here (`apps/slalom-web/timing.html` and `setup.html`): the stores have linked to them, so keep them.
