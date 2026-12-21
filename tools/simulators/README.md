# Simulators

Stand-ins for the hardware so everything can be developed, tested and demonstrated without it.

## Timy (`timy-sim`)

A pretend ALGE Timy on a TCP port, as if reached through a serial-to-Ethernet adapter.

```sh
pnpm build
node tools/simulators/dist/timy-cli.js --port 4100 --boats 60 --seed 1
```

- Sends a clock tick every second and impulse lines in the Timy's layout.
- Runs a race: a boat every `--boats` seconds through start, two splits and finish, with random missed beams, splashes and missing button presses (`--no-faults` to turn them off).
- Type a channel number and Enter to fire it, or `b` for a boat.
- Accepts the Timy's commands: `CLR` clears memory and restarts numbering, `SYNM` sets its clock; `CHK`, `EMU`, `DTC`, `SYND` and `DTP` are accepted and ignored.
- Test-only commands a real Timy would ignore: `SIMFIRE<channel>` and `SIMBOAT`.

Wiring matches the race sheet's placeholder: start C0 primary, C1 backup, C2 button; split 1 C3; split 2 C4; finish C5 primary, C6 backup, C7 button.

Also usable from code: `new TimySimulator({...})` from `@apturo-timing/simulators`.

Start clock and GAZ board simulators are still to come. The race sheet mock-up has an early in-browser Timy simulator too.
