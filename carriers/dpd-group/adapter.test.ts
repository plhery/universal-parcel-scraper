import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../app.js';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { sharedDpdAppService } from '../dpd-de/service.js';
import { adapter } from './adapter.js';

// Synthetic: a 14-digit number of DPD's shape that was never issued.
const NUMBER = '05300000000001';
type Reply = Record<string, unknown> & { status: Record<string, unknown>; parcelHistory: Record<string, unknown>[] };
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')) as Reply;
const CAPABILITIES = (JSON.parse(readFileSync(new URL('./carrier.json', import.meta.url), 'utf8')) as { capabilities: string[] }).capabilities;

/** The guest login a cold tracker goes through, then DPD's replies. */
function guest(...replies: Response[]) {
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ fid: 'synthetic-fid', authToken: { token: 'synthetic-installation', expiresIn: '604800s' } }))
    .mockResolvedValueOnce(Response.json({ entries: { basic_dpd_token: 'c3ludGhldGljOnRva2Vu' } })) // gitleaks:allow synthetic
    .mockResolvedValueOnce(Response.json({ access_token: 'synthetic-access', expires_in: 3600 }));
  for (const reply of replies) fetcher.mockResolvedValueOnce(reply);
  return fetcher;
}
const dpdGroup = (fetcher: typeof fetch) => adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
/** A reply naming the business unit that sent the parcel and the country DPD places it in. */
const sent = (shipmentBUCode: string | undefined, countryCode = 'SK', reply = fixture('in-transit.json')) =>
  Response.json({ ...reply, shipmentBUCode, status: { ...reply.status, countryCode } });

describe('DPD group guest tracking', () => {
  it("reads a parcel no unit claims under Belgium's business unit, without a postcode", async () => {
    const fetcher = guest(Response.json(fixture('in-transit.json')));
    const result = await dpdGroup(fetcher).track({ number: NUMBER });
    expect(result).toMatchObject({
      status: 'in_transit', expected_delivery: '2026-01-08', source: 'mydpd_guest_api',
      history_truncated: true, tracking_url: `https://www.dpdgroup.com/be/mydpd/my-parcels/track?parcelNumber=${NUMBER}`,
    });
    expect(result.events?.map(event => event.provider_code)).toEqual(['IN_TRANSIT', 'PARCEL_HANDED']);
    expect(result.delivery_carrier).toBeUndefined();
    const url = new URL(String(fetcher.mock.calls[3]![0]));
    expect(url.pathname).toBe(`/concept/webservice/v10/parcels/details/${NUMBER}`);
    expect(url.searchParams.get('businessUnit')).toBe('DPD-BE');
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it('names DPD, not a country, for a number DPD does not issue', async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(dpdGroup(fetcher).track({ number: '0530000000000' })).rejects.toMatchObject({
      kind: 'invalid_input', message: expect.stringMatching(/^DPD tracking numbers must contain 14 digits/),
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("hands a parcel DPD places in a unit's country at its delivery depot or later to that unit under the same number", async () => {
    const reply = fixture('delivered.json');
    const result = await dpdGroup(guest(sent('016', 'DE', reply))).track({ number: NUMBER });
    expect(result).toMatchObject({ status: 'delivered', delivery_carrier: 'dpd-de' });
    expect(deliveryHandoff('dpd-group', NUMBER, result)).toEqual({ carrier: 'dpd-de', number: NUMBER, basis: 'partner' });
  });

  /** A parcel waiting at a shop, as the reply to the recipient's postcode shows it: the scan names the shop by its id alone. */
  async function waiting() {
    const reply = fixture('delivered.json');
    const fetcher = guest(Response.json({ ...reply, status: { ...reply.status, description: 'AVAILABLE_FOR_COLLECTION' }, parcelHistory: [],
      receiver: { name: 'Jane Example', address: { streetName: 'Example Street', houseNumber: '1', zipCode: '0000', city: 'Example Town', country: 'SK' } },
      parcelEvents: [{ date: '2026-01-07', time: '10:12:00', city: 'Example Town', country: 'SK', pudoId: 'SK00001', pudoType: 100,
        eventType: 'ZZZ', translation: 'Your parcel is ready for collection' }] }));
    const shops = vi.spyOn(sharedDpdAppService({ fetcher }), 'parcelShop').mockResolvedValue({ name: 'Kiosk Example', address: 'EXAMPLE STREET 2\n0000 EXAMPLE TOWN' });
    const result = await dpdGroup(fetcher).track({ number: NUMBER, postcode: '0000' }, { budgetMs: 15_000 });
    expect(shops).toHaveBeenCalledWith('SK00001', expect.anything());
    return result;
  }

  it('names the shop a parcel waits at from its own record, and the country of the delivery address', async () => {
    expect(await waiting()).toMatchObject({ current_stage: 'ready_for_pickup', destination_country: 'SK',
      pickup_point: 'Kiosk Example\nEXAMPLE STREET 2\n0000 EXAMPLE TOWN' });
  });

  it('returns every declared capability across the fixtures', async () => {
    const produced = new Set<string>();
    for (const reply of [Response.json(fixture('in-transit.json')), Response.json(fixture('delivered.json')), sent('016', 'DE', fixture('delivered.json'))]) {
      const result = await dpdGroup(guest(reply)).track({ number: NUMBER });
      if (result.events?.length) produced.add('history');
      if (result.expected_delivery) produced.add('eta');
      if (result.delivered_at) produced.add('delivered_at');
      if (result.events?.some(event => event.provider_code)) produced.add('provider_code');
      if (result.delivery_carrier) produced.add('delivery_partner');
    }
    const verified = await waiting();
    if (verified.pickup_point) produced.add('pickup_point');
    if (verified.destination_country) produced.add('destination_country');
    expect([...produced].sort()).toEqual([...CAPABILITIES].sort());
  });
});

describe('DPD group recognition', () => {
  const recognize = (fetcher: typeof fetch) => dpdGroup(fetcher).recognize!(NUMBER);

  it.each([['SK', '016'], ['RO', '001'], ['SE', '010'], ['LT', '032'], ['LU', '001'], ['BE', '036']])(
    'knows a parcel DPD places in %s, where no unit claims it, from business unit %s',
    async (countryCode, unit) => {
      const fetcher = guest(sent(unit, countryCode));
      await expect(recognize(fetcher)).resolves.toEqual({ known: true });
      // The same single details request as any recognition: the login chain, then one reply.
      expect(fetcher).toHaveBeenCalledTimes(4);
      expect(new URL(String(fetcher.mock.calls[3]![0])).searchParams.get('businessUnit')).toBe('DPD-BE');
    },
  );

  it.each(['BE', 'SK', 'DE'])("leaves a parcel DPD Belux sent, which DPD places in %s, to DPD Belgium", async (countryCode) => {
    await expect(recognize(guest(sent('034', countryCode)))).resolves.toEqual({ known: false });
  });

  it("leaves a parcel DPD France sent to DPD France's claim wherever DPD places it", async () => {
    await expect(recognize(guest(sent('038')))).resolves.toEqual({ known: false });
    await expect(recognize(guest(sent('038', 'BE')))).resolves.toEqual({ known: false });
  });

  it.each(['CH', 'DE', 'NL', 'HU', 'IT', 'BR', 'AR', 'AT', 'GB', 'IE', 'PL', 'PT', 'FR', 'ES', 'ZA', 'CN'])(
    'leaves a parcel DPD places in %s to the unit that answers there',
    async (countryCode) => {
      await expect(recognize(guest(sent('016', countryCode)))).resolves.toEqual({ known: false });
    },
  );

  it('does not take a parcel without a country, and leaves one without activity or a business unit inconclusive', async () => {
    await expect(recognize(guest(sent('016', null as unknown as string)))).resolves.toEqual({ known: false });
    await expect(recognize(guest(Response.json({ ...fixture('in-transit.json'), parcelHistory: [] }))))
      .rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(recognize(guest(sent(undefined)))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(recognize(guest(sent('000')))).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('does not know a missing parcel and fails on a rate limit rather than answering unknown', async () => {
    await expect(recognize(guest(new Response('', { status: 404 })))).resolves.toEqual({ known: false });
    await expect(recognize(guest(new Response('', { status: 429 })))).rejects.toMatchObject({ kind: 'rate_limited' });
  });
});

describe('DPD group status map', () => {
  it("answers DPD's guest codes", () => {
    const answer = (providerCode: string | null, description: string) => statusMapAnswer({ carrier: 'dpd-group', providerCode, description });
    expect(answer('AVAILABLE_FOR_COLLECTION', 'Ready for collection')).toEqual({ kind: 'mapped', stage: 'ready_for_pickup' });
    expect(answer('DELIVERED', 'Delivered')).toEqual({ kind: 'mapped', stage: 'delivered' });
    expect(answer('PARCEL_HANDED', 'Parcel handed to DPD')).toMatchObject({ kind: 'intentional_gap' });
    // A universal provider copies the order's label without its value.
    expect(answer(null, 'Order created')).toEqual({ kind: 'mapped', stage: 'registered' });
    expect(answer(null, 'Parcel handed to DPD')).toMatchObject({ kind: 'intentional_gap' });
  });
});
