# Website

The public website for all of Apturo Timing, at [timing.apturo.app](https://timing.apturo.app): what the parts are, how they fit together, where to get them and how to run them. `index.html` is How it works and `setup.html` is Get started.

It's plain HTML with almost no script, so it opens at once and search engines can read it. Styles and pictures are in `src/`, with the slalom app's colours and type (`apps/slalom-web/src/style.css`). The pictures are the real screens with a made-up club, in dark and light. `src/site.test.ts` checks the links and pictures.

```sh
pnpm --filter @apturo-timing/website dev     # http://localhost:5175
```

It's hosted as files on S3 behind CloudFront (`infra/lib/website-stack.ts`). Every merge to `main` deploys it to timing-staging.apturo.app, and a `website-v*` tag to timing.apturo.app.

The website was first at slalom.apturo.app/timing.html and /setup.html. Those addresses send people here (`apps/slalom-web/timing.html` and `setup.html`): the stores have linked to them, so keep them.
