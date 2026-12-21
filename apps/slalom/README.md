# Slalom race control

The canoe slalom application: everything sport-specific that the ledger deliberately doesn't know.

- Competitors, classes, start lists, penalties from tablets, run and total times, ranking, results.
- Heats, semi-finals and finals, team events, ICF import and export.
- Reads impulses from the ledger and keeps its own database. Usable by several officials at once, including remotely.
- Rules come from [`packages/slalom-rules`](../../packages/slalom-rules).

Later phases of the roadmap. See "Race control application" in [`docs/design.md`](../../docs/design.md).
