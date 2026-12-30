# Contributing to Apturo Timing

Thank you for helping. Timing is done by volunteers at clubs everywhere, and this project is for them. Contributions of every kind are welcome: bug reports from race day, ideas, documentation, testing with real hardware, and code.

## Ways to help without writing code

- **Report a problem or suggest an idea** with the [issue forms](https://github.com/apturo/apturo-timing/issues/new/choose). Say what you were doing, what you expected and what happened. Screenshots help a lot.
- **Try it at a training session** alongside your usual timing, and tell us how it compared.
- **Test with hardware.** If you have ALGE Timys, start clocks or GAZ boards, your results are gold. Note the model and firmware.
- **Improve the documentation.** If something confused you, it will confuse others. Every page has an edit button on GitHub.

## How changes are made

Everything goes through pull requests, including the maintainers' own changes. Nobody pushes straight to `main`.

1. For anything bigger than a small fix, **open an issue first** to agree on the approach, so nobody's work is wasted.
2. **Fork** the repository and make a branch.
3. Make your change, with tests, and update the documentation it affects.
4. Run `pnpm typecheck` and `pnpm test`.
5. **Open a pull request** that explains what changed and why, and links the issue (`Fixes #123`).
6. The checks run automatically. A maintainer reviews it, may ask for changes, and merges it. Merged changes go to Apturo's staging ledger by themselves, once no race is running there.

Some changes are prepared by AI from issues (see [How issues become changes](docs/triage.md)). They go through exactly the same review. If you use AI to help write your contribution, that's fine: you're responsible for it, so read and understand everything you submit.

## Running it

You need Node.js 24 or later, pnpm, and Docker (for Postgres).

```sh
pnpm install
pnpm db:up        # Postgres 18 in Docker on port 5433
pnpm build
pnpm test         # builds, then runs every package's tests
```

- The tests use a real Postgres. Each test run makes its own databases and drops them afterwards.
- The desktop uploader's end-to-end test opens the app in Electron, so it needs a screen (it's skipped on Linux without one). The first run downloads Electron.
- To work without a Timy, use the [simulator](tools/simulators): `node tools/simulators/dist/timy-cli.js --port 4100`, then type a channel number to fire it.

See each folder's README for how to run that part. [How Apturo Timing fits together](docs/overview.md) explains how they connect.

## Principles to keep

These come from how timing works at real races. Changes that break them won't be merged.

- **The timer is the truth.** Impulses are stored exactly as the device reported them and never changed. Old ones are only removed once no open event can use them. Corrections are decisions recorded elsewhere.
- **Never round.** Times keep the device's full precision everywhere. Rounding is for results rules and spreadsheets, on purpose.
- **Nothing lost, nothing doubled.** Anything that moves impulses must survive crashes, restarts and dropped networks, and be safe to retry.
- **The ledger knows no sport.** Bibs, penalties, classes and results belong in timing programs, not the ledger.
- **One move per fix, and everything undoable.** Race-day screens are used under pressure: no confirmation dialogs for routine fixes, and undo instead.
- **Plain words.** Messages say what happened and what to do, in words a volunteer understands.

## Code

- TypeScript everywhere, as ES modules, with `strict` on. Services use NestJS, PostgreSQL and Drizzle. Web pages are plain TypeScript without a framework.
- Tests use Vitest. Test behaviour, especially failure: the network dropping, a process dying, bad input.
- Validate input at the edges with zod. Put shared request and response types in the relevant package.
- Web pages run under a strict Content Security Policy: no inline scripts or `<style>` blocks, and escape everything put into HTML (`esc()`).
- Database changes are Drizzle migrations: `pnpm exec drizzle-kit generate --name <what>` in `apps/ledger`.
- Keep comments for the *why*. Name things for what they mean at the course.

## Documentation

- Update the README of any folder you change, and the docs it affects.
- Write for the reader: organisers and timekeepers in the user guides, developers in the READMEs. Short sentences and plain words.
- Don't describe other timing programs' code. Saying how they behaved for operators is fine.

## Commit messages

A short summary line in the imperative ("Add rerun rows to the race sheet"), then a blank line and the reasons if they aren't obvious.

## Licence

By contributing, you agree that your contribution is licensed under the [MIT licence](LICENSE), like the rest of the project.

## Code of conduct

Everyone taking part is expected to follow the [code of conduct](CODE_OF_CONDUCT.md).
