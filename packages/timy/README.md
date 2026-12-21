# timy

The ALGE Timy protocol: decode clock ticks, impulse lines and keypad bibs, and build commands (clear, clock sync, print, delay times). Pure functions with tests; no I/O.

- `parseLine(line)` returns `tick`, `impulse`, `bib` or `unknown` (with the raw line). Impulses carry status, number, channel, manual flag and the time exactly as sent.
- `impulseFlags(impulse)` gives the ledger flags: `manual`, `cleared`, `invalid`, or `status-x` for an unrecognised status.
- `LineSplitter` splits a byte stream on CR, LF or CRLF.
- `commands` and `encodeCommand` build what is sent to the Timy.

The formats come from working notes in the appendix of [`docs/design.md`](../../docs/design.md) and are unverified until tested on our hardware, so the decoder is tolerant and keeps raw lines.
