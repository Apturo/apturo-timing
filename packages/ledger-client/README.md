# ledger-client

Typed client for the ledger's HTTP API and live stream, and the shared types (impulses, uploaders, pairing, check-ins) used by the ledger and every program that reads or writes it. Requests and responses are checked with zod.

```ts
import { LedgerClient } from '@apturo-timing/ledger-client';

const ledger = new LedgerClient({ baseUrl: 'http://localhost:3100', token: process.env.LEDGER_TOKEN });
const { impulses, nextAfterSeq } = await ledger.listImpulses({ limit: 100 });
await ledger.stream((imp) => console.log(imp.channel, imp.deviceTime), { afterSeq: nextAfterSeq ?? undefined });
```

- Uploaders: `startPairing`, `pairingStatus`, `postImpulses`, `checkIn`.
- Reading: `listImpulses`, `stream` (server-sent events, from any point, then live), `readEventStream` for other streams.
- Managing uploaders: `listUploaders`, `createUploader`, `claimPairing`, `cloneUploader`, keys and admins.

See [Building a timing program for your sport](../../docs/timing-programs.md) and the [API reference](../../apps/ledger/README.md#api).
