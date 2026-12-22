import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../app.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// Synthetic: an invented 14-digit number of DPD's shape.
const NUMBER = '05400000000001';
type Reply = Record<string, unknown> & { status: Record<string, unknown>; parcelHistory: Record<string, unknown>[] };
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')) as Reply;
const CAPABILITIES = (JSON.parse(readFileSync(new URL('./carrier.json', import.meta.url), 'utf8')) as { capabilities: string[] }).capabilities;

/** The guest login a cold tracker goes through, then DPD's replies. */
function guest(...replies: Response[]) {
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ fid: 'synthetic-fid', authToken: { token: 'synthetic-installation', expiresIn: '604800s' } }))
    .mockResolvedValueOnce(Response.json({ entries: { basic_dpd_token: 'c3ludGhldGljOnRva2Vu' } })) // gitleaks:allow
    .mockResolvedValueOnce(Response.json({ access_token: 'synthetic-access', expires_in: 3600 }));
  for (const reply of replies) fetcher.mockResolvedValueOnce(reply);
  return fetcher;
}
const dpdAr = (fetcher: typeof fetch) => adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
const CHALLENGE = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>Enable JavaScript and cookies to continue</body></html>';

describe('DPD Argentina guest tracking', () => {
  it('reads a delivered parcel from the Argentine unit, without a postcode', async () => {
    const reply = fixture('delivered.json');
    reply.receiver = { name: 'Jane Example', address: { streetName: 'Example Street', houseNumber: '1', zipCode: '0000', city: 'Example Town' } };
    const fetcher = guest(Response.json(reply));
    const result = await dpdAr(fetcher).track({ number: NUMBER, postcode: 'C1000' });

    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', expected_delivery: null,
      delivered_at: '2026-01-07T10:47:12-03:00', source: 'mydpd_guest_api', history_truncated: true,
      tracking_url: `https://www.dpdgroup.com/ar/mydpd/my-parcels/track?lang=ES&parcelNumber=${NUMBER}`,
    });
    expect(result.events?.map(event => event.provider_code)).toEqual([
      'DELIVERED', 'AVAILABLE_FOR_COLLECTION', 'AT_DELIVERY_CENTER', 'IN_TRANSIT', 'PARCEL_HANDED',
    ]);
    expect(result.events?.at(-1)).toMatchObject({ time: '2026-01-05T16:02:11-03:00', description: 'Parcel handed to DPD', location: '' });
    expect(result.delivery_carrier).toBeUndefined();
    expect(result).toMatchObject({ receiver_name: 'Jane Example', receiver_address: 'Example Street 1\n0000 Example Town' });
    expect(JSON.stringify(result)).not.toContain('B2C054');

    const remoteConfig = JSON.parse(String(fetcher.mock.calls[1]![1]!.body)) as Record<string, unknown>;
    expect(remoteConfig.countryCode).toBe('AR');
    const url = new URL(String(fetcher.mock.calls[3]![0]));
    expect(url.pathname).toBe(`/concept/webservice/v10/parcels/details/${NUMBER}`);
    expect(url.searchParams.get('businessUnit')).toBe('DPD-AR');
    expect(url.searchParams.get('continueWithoutVerification')).toBe('true');
    expect(url.searchParams.has('dataForVerification')).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it('reads a parcel out for delivery with its delivery day', async () => {
    const result = await dpdAr(guest(Response.json(fixture('out-for-delivery.json')))).track({ number: NUMBER });
    expect(result).toMatchObject({
      status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'Parcel out for delivery',
      last_update: '2026-07-16T09:12:51-03:00', expected_delivery: '2026-07-16',
    });
    expect(result.events).toHaveLength(3);
  });

  it('returns every declared capability across the fixtures', async () => {
    const produced = new Set<string>();
    for (const name of ['delivered.json', 'out-for-delivery.json']) {
      const result = await dpdAr(guest(Response.json(fixture(name)))).track({ number: NUMBER });
      if (result.events?.length) produced.add('history');
      if (result.expected_delivery) produced.add('eta');
      if (result.delivered_at) produced.add('delivered_at');
      if (result.events?.some(event => event.provider_code)) produced.add('provider_code');
    }
    expect([...produced].sort()).toEqual([...CAPABILITIES].sort());
  });

  it('reads a clock DPD names no zone for in Argentine time', async () => {
    const reply = fixture('out-for-delivery.json');
    reply.parcelHistory = [{ ...reply.parcelHistory[0], eventDateAndTime: '2026-07-02T12:00:00', eventDateAndTimeZoneId: null }];
    const result = await dpdAr(guest(Response.json(reply))).track({ number: NUMBER });
    expect(result.events?.[0]?.time).toBe('2026-07-02T12:00:00-03:00');
  });

  it.each([
    { name: 'a 400 typed PARCEL_NOT_FOUND', reply: () => Response.json({ error: 'ParcelException', exceptionType: 'PARCEL_NOT_FOUND' }, { status: 400 }) },
    { name: 'a details 404', reply: () => new Response('', { status: 404 }) },
  ])('reads $name as not found', async ({ reply }) => {
    await expect(dpdAr(guest(reply())).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('leaves another refusal inconclusive', async () => {
    const reply = Response.json({ error: 'ParcelContextualCheckException', exceptionType: 'NO_PARCEL_FOUD' }, { status: 400 });
    await expect(dpdAr(guest(reply)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it.each([
    { name: 'with HTTP 403', reply: () => new Response(CHALLENGE, { status: 403, headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge' } }) },
    { name: 'with HTTP 200', reply: () => new Response(CHALLENGE, { status: 200, headers: { 'content-type': 'text/html' } }) },
  ])("reports Cloudflare's challenge page $name as a challenge", async ({ reply }) => {
    const fetcher = guest(reply());
    await expect(dpdAr(fetcher).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
    // No page tier follows the guest API.
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it('reports a rate limit with the wait DPD asks for', async () => {
    const reply = new Response('', { status: 429, headers: { 'retry-after': '30' } });
    await expect(dpdAr(guest(reply)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 30_000 });
  });

  it.each([
    { name: 'another parcel', payload: { ...fixture('delivered.json'), parcelNumber: '05400000000002', shipmentId: '05400000000002' }, kind: 'schema' },
    { name: 'identity alone', payload: { parcelNumber: NUMBER }, kind: 'schema' },
    { name: 'empty history', payload: { ...fixture('delivered.json'), parcelHistory: [] }, kind: 'indeterminate' },
    { name: 'history object', payload: { ...fixture('delivered.json'), parcelHistory: {} }, kind: 'schema' },
    { name: 'undated history row', payload: { ...fixture('delivered.json'), parcelHistory: [{ description: 'PARCEL_HANDED' }] }, kind: 'schema' },
  ])('rejects $name rather than manufacturing tracking success', async ({ payload, kind }) => {
    await expect(dpdAr(guest(Response.json(payload))).track({ number: NUMBER })).rejects.toMatchObject({ kind });
  });

  it('leaves a reply that is not JSON inconclusive', async () => {
    await expect(dpdAr(guest(new Response('{"parcelNumber":', { status: 200 }))).track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('refuses a number DPD does not issue before any request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['0540000000000', '05400000000001Z']) {
      await expect(dpdAr(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('never enters the Swiss page when the guest login fails', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 500 }));
    await expect(dpdAr(fetcher).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe('DPD Argentina status map', () => {
  it("answers DPD's guest codes and leaves the Swiss page's labels out", () => {
    const answer = (providerCode: string | null, description: string) => statusMapAnswer({ carrier: 'dpd-ar', providerCode, description });
    expect(answer('AVAILABLE_FOR_COLLECTION', 'Ready for collection')).toEqual({ kind: 'mapped', stage: 'ready_for_pickup' });
    expect(answer('DELIVERED', 'Delivered')).toEqual({ kind: 'mapped', stage: 'delivered' });
    expect(answer('PARCEL_HANDED', 'Parcel handed to DPD')).toMatchObject({ kind: 'intentional_gap' });
    // The guest API's label for a status DPD leaves out, copied as an undated headline, stays out too.
    expect(answer(null, 'Your parcel is on its way')).toMatchObject({ kind: 'intentional_gap' });
    expect(answer(null, 'Picked up')).toEqual({ kind: 'unknown' });
  });

  it('stages every recorded status as statuses.json says', () => {
    for (const entry of statuses.entries as { code: string; wording: string; stage?: string }[]) {
      expect(statusMap.stage(entry.code, entry.wording), entry.code).toBe(entry.stage);
    }
  });
});
