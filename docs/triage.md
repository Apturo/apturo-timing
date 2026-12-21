# How issues become changes

Anyone can report a problem or suggest an idea, with no knowledge of code needed. This page explains what happens next.

## 1. You open an issue

Use the [issue forms](https://github.com/apturo/apturo-timing/issues/new/choose):

- **Something went wrong**: what you were doing, what you expected, what happened, and which part (the uploader app, the race sheet, and so on).
- **Idea or request**: what you'd like to be able to do, and why it would help at your races.
- **Question**: if you're not sure how something works.

Please don't include competitors' personal details or anything private. Issues are public.

## 2. Issues are read every day

Each day, new issues are read and sorted, with the help of an AI assistant:

- **Is it clear?** If not, a comment asks for what's missing, and the issue is labelled `needs info`.
- **Is it already known?** Duplicates are linked to the original and closed.
- **What kind is it?** `bug`, `idea`, `question` or `docs`, and which part: `uploader`, `ledger`, `race sheet`, `slalom` and so on.
- **Is it something the project should do?** It has to fit the [principles](../CONTRIBUTING.md#principles-to-keep), and an idea has to make sense for clubs generally, not just one race. Ones that do are labelled `accepted`.

The AI only suggests. A maintainer makes every decision that matters: accepting an idea, closing an issue they disagree about, and merging.

## 3. Accepted issues become pull requests

For an accepted issue that's clear and contained, a fix may be prepared with the help of AI. It's offered as a pull request that links the issue, with tests, just like anyone else's contribution. Bigger changes are planned in the issue first, sometimes as a short plan in `docs/`.

Anyone is welcome to pick up an accepted issue instead. Say so in a comment so work isn't doubled. Issues labelled `good first issue` are a gentle place to start.

## 4. A person reviews and merges

Every pull request, whoever or whatever wrote it, runs the automatic checks (build, types, tests) and is reviewed by a maintainer before it's merged. Nothing reaches `main` without that.

## 5. It reaches you

When a fix is merged, the issue is closed with a note saying what changed. Released versions of the uploader app and the ledger list what's new.

## Labels

| Label | Meaning |
| --- | --- |
| `bug` | Something doesn't work as it should |
| `idea` | A new feature or a change in how something works |
| `question` | Asking how something works |
| `docs` | The documentation is wrong, missing or unclear |
| `needs info` | Waiting for the person who opened it |
| `accepted` | Agreed; ready to be worked on |
| `good first issue` | Small and well defined, good for a first contribution |
| `race day` | Affects timing during a race: handled first |
| `hardware` | About a particular timer, display or adapter |
| Part: `uploader`, `ledger`, `race sheet`, `slalom`, `penalty entry`, `displays` | Which part it's about |
