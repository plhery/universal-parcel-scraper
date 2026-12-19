import { describe, expect, it } from 'vitest';
import { resolveShopTrackingLink, refreshParcelLab, type ParcelLabAccess } from './index.js';

const link = 'https://example.delivery-status.com/en/?orderNo=EXAMPLE&u=123456&s=synthetic';
const time = '2030-01-03T00:00:00Z';
const number = '1704000000007';
const header = {
  id: 'one', tracking_number: number, courier: { name: 'budbee' }, delivery_info: { isReturn: false },
  last_delivery_status: { code: 'Delivered', timestamp: time },
};
const first = { timestamp: '2030-01-01T10:00:00+01:00', status: 'InTransit', shown: true, location: 'PRIVATE' };
const last = { timestamp: time, status: 'Delivered', shown: true };
const reply = {
  header: [{ ...header, tracking_number: '1704000000008', id: 'two' }, header],
  body: { one: [first, first, last, { ...first, shown: false, status: 'OutForDelivery' }], two: [] },
};
const access: ParcelLabAccess = { user: '123456', signature: 'synthetic', orderNo: 'EXAMPLE', shipment: 'one', number, carrier: 'budbee' };
const fetcher = async () => Response.json(reply);

describe('signed order checkpoints', () => {
  it('keeps secrets off the normal resolution and selects visible scans by parcel ID', async () => {
    const stages: (string[] | null)[] = [];
    const seen: ParcelLabAccess[] = [];
    const resolution = await resolveShopTrackingLink(link, { fetcher, onParcelLab: (_, grant, result) => {
      seen.push(grant);
      stages.push(result?.events?.map(e => String(e.stage)) ?? null);
    } });
    expect(resolution.status).toBe('resolved');
    expect(JSON.stringify(resolution)).not.toMatch(/PRIVATE|synthetic/);
    expect(seen).toContainEqual(access);
    expect(seen).toHaveLength(2);
    expect(stages).toEqual([null, ['delivered', 'in_transit']]);
  });

  it('uses only the fixed endpoint and omits all order and recipient fields', async () => {
    const value = await refreshParcelLab(access, { fetcher: async (url, init) => {
      expect(String(url)).toMatch(/^https:\/\/api\.parcellab\.com\/v2\/checkpoints\/\?/);
      expect(init?.redirect).toBe('error');
      return fetcher();
    } });
    expect(value).toMatchObject({ status: 'ok', result: { status: 'delivered' } });
    expect(JSON.stringify(value)).not.toMatch(/PRIVATE|synthetic|EXAMPLE/);
  });

  it('rejects substitutions, returns and duplicate identities', async () => {
    for (const changes of [{ shipment: 'two' }, { number: '1704000000008' }, { carrier: 'ups' }]) {
      expect((await refreshParcelLab({ ...access, ...changes }, { fetcher })).status).not.toBe('ok');
    }
    for (const headers of [[header, header], [{ ...header, delivery_info: { isReturn: true } }]]) {
      expect((await refreshParcelLab(access, { fetcher: async () => Response.json({ ...reply, header: headers }) })).status).toBe('empty');
    }
  });

  it('rejects unconfirmed delivery and bad dates', async () => {
    const body = { one: [{ ...first, timestamp: 'bad' }, { ...first, status: 'Delivered' }] };
    expect((await refreshParcelLab(access, { fetcher: async () => Response.json({ ...reply, body }) })).status).toBe('empty');
  });

  it('distinguishes access refusal, throttling and temporary failures', async () => {
    for (const [status, reason] of [[403, 'expired'], [429, 'limited'], [503, 'unavailable']] as const) {
      expect(await refreshParcelLab(access, { fetcher: async () => new Response(null, { status }) })).toEqual({ status: reason });
    }
  });
});

it('resolves unsigned orders without giving recurring access', async () => {
  const grants: ParcelLabAccess[] = [];
  const found = await resolveShopTrackingLink(link.split('&s=')[0]!, { fetcher, onParcelLab: (_, grant) => { grants.push(grant); } });
  expect(found.status).toBe('resolved');
  expect(grants).toEqual([]);
});

it('applies the same rules to a second courier and ignores unzoned times', async () => {
  const ups = { ...access, number: '1Z999AA10123456784', carrier: 'ups' };
  const entry = { ...header, tracking_number: ups.number, courier: { name: 'ups' } };
  const rows = [first, { ...first, status: 'OutForDelivery', timestamp: '2030-01-03T00:00:00' }];
  const answer = await refreshParcelLab(ups, { fetcher: async () => Response.json({ header: [entry], body: { one: rows } }) });
  expect(answer).toMatchObject({ status: 'ok', result: { status: 'in_transit', events: [{ stage: 'in_transit' }] } });
});

it('bounds replies without a content length and propagates cancellation', async () => {
  const oversized = async () => new Response(' '.repeat(524289) + JSON.stringify(reply));
  expect(await refreshParcelLab(access, { fetcher: oversized })).toEqual({ status: 'unavailable' });
  const signal = AbortSignal.abort();
  await expect(refreshParcelLab(access, { signal, fetcher: async () => { throw signal.reason; } })).rejects.toBe(signal.reason);
});

it('isolates callback failures and mutations across split shipments', async () => {
  const ordinary = await resolveShopTrackingLink(link, { fetcher });
  const calls: string[] = [];
  const resolved = await resolveShopTrackingLink(link, { fetcher, onParcelLab(parcel, grant) {
    calls.push(grant.shipment);
    parcel.trackingNumber = 'changed';
    if (calls.length === 1) throw new Error('consumer failed');
    return Promise.reject(new Error('save failed'));
  } });
  expect(resolved).toEqual(ordinary);
  expect(calls).toEqual(['two', 'one']);
});

it('does not promote a visible scan to a hidden delivery or treat an appointment as registration', async () => {
  const body = { one: [
    { ...last, shown: false }, { ...last, status: 'InTransit' },
    { ...first, timestamp: '2030-02-30T12:00:00Z' }, { ...first, status: 'Scheduled' },
  ] };
  const value = await refreshParcelLab(access, { fetcher: async () => Response.json({ ...reply, body }) });
  expect(value).toMatchObject({ status: 'ok', result: { status: 'in_transit', events: [{ stage: 'in_transit' }] } });
});

it('withholds access for postcode links and ambiguous shipment IDs', async () => {
  const grants: ParcelLabAccess[] = [];
  const onParcelLab = (_: unknown, grant: ParcelLabAccess) => { grants.push(grant); };
  const duplicate = { ...reply, header: [header, { ...header, tracking_number: '1704000000008' }] };
  await resolveShopTrackingLink(link + '&zip=12345', { fetcher, onParcelLab });
  await resolveShopTrackingLink(link, { fetcher: async () => Response.json(duplicate), onParcelLab });
  expect(grants).toEqual([]);
});
