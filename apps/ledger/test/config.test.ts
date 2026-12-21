import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const base = { DATABASE_URL: 'postgres://x@localhost/x' };
const net = { ...base, LEDGER_MODE: 'network', PUBLIC_URL: 'https://timing.example.org' };

describe('TRUST_PROXY and RATE_LIMITS', () => {
  it('trusts Caddy on the same machine in network mode, and nobody in local mode', () => {
    expect(loadConfig(net).TRUST_PROXY).toBe('loopback');
    expect(loadConfig(base).TRUST_PROXY).toBe(false);
  });

  it('takes true, false, a hop count or addresses', () => {
    expect(loadConfig({ ...net, TRUST_PROXY: 'true' }).TRUST_PROXY).toBe(true);
    expect(loadConfig({ ...net, TRUST_PROXY: 'false' }).TRUST_PROXY).toBe(false);
    expect(loadConfig({ ...net, TRUST_PROXY: '2' }).TRUST_PROXY).toBe(2);
    expect(loadConfig({ ...net, TRUST_PROXY: 'loopback, 10.0.0.0/8' }).TRUST_PROXY).toBe('loopback, 10.0.0.0/8');
  });

  it('has rate limits on unless turned off', () => {
    expect(loadConfig(net).RATE_LIMITS).toBe('on');
    expect(loadConfig({ ...net, RATE_LIMITS: 'off' }).RATE_LIMITS).toBe('off');
    expect(() => loadConfig({ ...net, RATE_LIMITS: 'maybe' })).toThrow();
  });
});
