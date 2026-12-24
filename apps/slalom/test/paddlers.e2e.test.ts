import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Housekeeping } from '../src/paddlers/housekeeping.js';
import { type Browser, type Network, startNetwork } from './network.js';

let net: Network;
let mum: Browser, kid: Browser;

beforeAll(async () => {
  net = await startNetwork();
  mum = await net.person('Hine Ngata', 'hine@example.org');
  kid = await net.person('Aroha Ngata', 'aroha@example.org');
});
afterAll(async () => net?.close());

const me = (name: string, birthDate: string, sex: 'women' | 'men', more: Record<string, unknown> = {}) => ({ name, birthDate, races: [sex === 'women' ? 'K1W' : 'K1M'], club: 'Hutt', ...more });

describe('your paddlers', () => {
  it('registers you and your children once, with a date of birth, and only you see them', async () => {
    expect((await mum.api('GET', '/v1/me/paddlers')).json).toEqual([]);
    const self = await mum.api('POST', '/v1/me/paddlers', me('Hine Ngata', '1985-04-02', 'women', { self: true }));
    expect(self.status).toBe(201);
    const child = await mum.api('POST', '/v1/me/paddlers', me('Aroha Ngata', '2012-06-01', 'women', { showAs: 'initial' }));
    expect(child.json).toMatchObject({ name: 'Aroha Ngata', birthDate: '2012-06-01', sex: 'women', showAs: 'initial', self: false, version: 1 });
    // Only one of them can be you.
    expect((await mum.api('POST', '/v1/me/paddlers', me('Hine again', '1985-04-02', 'women', { self: true }))).status).toBe(409);
    expect((await mum.api('GET', '/v1/me/paddlers')).json.map((p: any) => [p.name, p.self])).toEqual([['Hine Ngata', true], ['Aroha Ngata', false]]);
    // Someone else's paddler is as if it didn't exist; a date of birth in the future is refused.
    expect((await kid.api('PUT', `/v1/me/paddlers/${child.json.id}`, { ...me('X', '2012-06-01', 'women'), version: 1 })).status).toBe(404);
    expect((await mum.api('POST', '/v1/me/paddlers', me('Baby', '2999-01-01', 'men'))).status).toBe(400);
    // What they race: one or more, never both women's and men's; women's or men's classes follow from it.
    const two = await mum.api('POST', '/v1/me/paddlers', me('Mere Ngata', '2010-03-01', 'women', { races: ['K1W', 'C2X', 'K1W'] }));
    expect(two.json).toMatchObject({ races: ['K1W', 'C2X'], sex: 'women' });
    const rua = await mum.api('POST', '/v1/me/paddlers', me('Rua', '2010-03-01', 'men', { races: ['C2X'] }));
    expect(rua.json).toMatchObject({ races: ['C2X'], sex: null });
    expect((await mum.api('POST', '/v1/me/paddlers', me('Both', '2010-03-01', 'men', { races: ['K1W', 'C1M'] }))).status).toBe(400);
    expect((await mum.api('POST', '/v1/me/paddlers', me('None', '2010-03-01', 'men', { races: [] }))).status).toBe(400);
    for (const id of [two.json.id, rua.json.id]) await mum.api('DELETE', `/v1/me/paddlers/${id}`);
    // Signed out: no paddlers.
    expect((await new (mum.constructor as any)(net).api('GET', '/v1/me/paddlers')).status).toBe(401);
  });

  it('changes a paddler\'s details, refusing a change made over another device\'s', async () => {
    const p = (await mum.api('POST', '/v1/me/paddlers', me('Tama Ngata', '2014-01-01', 'men'))).json;
    const a = await mum.api('PUT', `/v1/me/paddlers/${p.id}`, { ...me('Tama Ngata', '2014-01-10', 'men'), version: 1 });
    expect(a.json).toMatchObject({ birthDate: '2014-01-10', version: 2 });
    const b = await mum.api('PUT', `/v1/me/paddlers/${p.id}`, { ...me('Tama Ngata', '2014-01-02', 'men'), version: 1 });
    expect(b.status).toBe(409);
  });

  it('moves a child to their own account with a one-time code', async () => {
    const aroha = (await mum.api('GET', '/v1/me/paddlers')).json.find((p: any) => p.name === 'Aroha Ngata');
    const code = (await mum.api('POST', `/v1/me/paddlers/${aroha.id}/transfer`, {})).json;
    expect(code.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect((await kid.api('POST', '/v1/me/paddlers/claim', { code: 'WRONG-CODE' })).status).toBe(404);
    const mine = await kid.api('POST', '/v1/me/paddlers/claim', { code: code.code.toLowerCase() });
    expect(mine.json).toMatchObject({ id: aroha.id, name: 'Aroha Ngata', self: true, birthDate: '2012-06-01' });
    expect((await mum.api('GET', '/v1/me/paddlers')).json.map((p: any) => p.name)).not.toContain('Aroha Ngata');
    // Used once only.
    expect((await mum.api('POST', '/v1/me/paddlers/claim', { code: code.code })).status).toBe(404);
  });

  it('deleting a paddler forgets their date of birth', async () => {
    const p = (await mum.api('POST', '/v1/me/paddlers', me('Old Friend', '1990-01-01', 'men'))).json;
    expect((await mum.api('DELETE', `/v1/me/paddlers/${p.id}`)).status).toBe(204);
    const { rows } = await net.slalom.sql('select birth_date, person_id, deleted_at from slalom.paddlers where id = $1', [p.id]);
    expect(rows[0]).toMatchObject({ birth_date: null, person_id: null });
    expect(rows[0].deleted_at).not.toBeNull();
  });

  it('forgets everyone whose Apturo account was deleted on the ledger', async () => {
    const gone = await net.person('Gone Soon', 'gone@example.org');
    const p = (await gone.api('POST', '/v1/me/paddlers', me('Gone Soon', '1970-05-05', 'men', { self: true }))).json;
    // Deleting the ledger account needs a fresh sign-in there, which this browser has.
    expect((await gone.ledger('DELETE', '/v1/auth/me')).status).toBeLessThan(300);
    const forgot = await net.slalom.app.get(Housekeeping).forgetDeleted();
    expect(forgot).toBe(1);
    const { rows } = await net.slalom.sql('select birth_date, person_id from slalom.paddlers where id = $1', [p.id]);
    expect(rows[0]).toEqual({ birth_date: null, person_id: null });
    expect((await net.slalom.sql(`select 1 from slalom.people where name = 'Gone Soon'`)).rowCount).toBe(0);
    expect((await gone.api('GET', '/v1/me/paddlers')).status).toBe(401);
    // Nothing more the next time.
    expect(await net.slalom.app.get(Housekeeping).forgetDeleted()).toBe(0);
  });
});
