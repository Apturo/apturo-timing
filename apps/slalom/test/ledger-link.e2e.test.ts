import { randomUUID } from 'node:crypto';
import { startTestLedger, type TestLedger } from '@apturo-timing/ledger/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { startTestSlalom, type TestSlalom } from '../src/testing.js';

const info = async (s: TestSlalom): Promise<any> => (await fetch(`${s.url}/v1/info`)).json();

describe('the slalom app and its ledger', () => {
  let ledger: TestLedger;
  let slalom: TestSlalom;
  beforeAll(async () => {
    ledger = await startTestLedger();
    slalom = await startTestSlalom({ LEDGER_URL: ledger.url });
  });
  afterAll(async () => { await slalom?.close(); await ledger?.close(); });

  it('starts with its own database, migrated', async () => {
    expect(await (await fetch(`${slalom.url}/health`)).json()).toEqual({ ok: true });
    const { rows } = await slalom.sql(`select table_name from information_schema.tables where table_schema = 'slalom'`);
    expect(rows.map((r) => r.table_name)).toContain('ledger_cursors');
  });

  it('reads a local-mode ledger with no key', async () => {
    const i = await info(slalom);
    expect(i).toMatchObject({ app: 'slalom', mode: 'local', ledger: { url: ledger.url, reachable: true, canRead: true, mode: 'local', problem: null } });
  });

  it('says plainly when the ledger can\'t be reached', async () => {
    const s = await startTestSlalom({ LEDGER_URL: 'http://127.0.0.1:9' });
    try {
      expect((await info(s)).ledger).toMatchObject({ reachable: false, canRead: false, problem: expect.stringContaining("Can't reach the ledger") });
    } finally { await s.close(); }
  });
});

describe('a network-mode ledger', () => {
  const adminToken = 'test-admin-token-' + randomUUID();
  let ledger: TestLedger;
  beforeAll(async () => {
    ledger = await startTestLedger({ LEDGER_MODE: 'network', PUBLIC_URL: 'http://localhost:5999', LEDGER_ADMIN_TOKEN: adminToken });
  });
  afterAll(async () => ledger?.close());

  it('needs a key, and says how to make one', async () => {
    const s = await startTestSlalom({ LEDGER_URL: ledger.url });
    try {
      expect((await info(s)).ledger).toMatchObject({ reachable: true, canRead: false, mode: 'network', problem: expect.stringContaining('Connected apps') });
    } finally { await s.close(); }
  });
});

describe('configuration', () => {
  it('needs the ledger\'s address, and trims a trailing slash', () => {
    expect(() => loadConfig({ DATABASE_URL: 'postgres://x' })).toThrow(/LEDGER_URL/);
    expect(loadConfig({ DATABASE_URL: 'postgres://x', LEDGER_URL: 'https://ledger.apturo.app/' }).LEDGER_URL).toBe('https://ledger.apturo.app');
    expect(loadConfig({ DATABASE_URL: 'postgres://x', LEDGER_URL: 'http://localhost:3100' })).toMatchObject({ PORT: 3200, HOST: '0.0.0.0', SLALOM_MODE: 'local' });
  });
});
