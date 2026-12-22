import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { parseBooking } from '../swiss-worldcargo/parser.js';
import { adapter, virginPortal } from './adapter.js';

const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
const search = fixture('search.json');
const booking = fixture('booking.json');
const signIn = () => Response.json({ access_token: 'guest-token-for-tests-only', token_type: 'bearer', expires_in: 16199 });
const tracker = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Virgin Atlantic Cargo air waybills', () => {
  it('asks its own site and tenant, and reads the delivery', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(signIn())
      .mockResolvedValueOnce(Response.json(search))
      .mockResolvedValueOnce(Response.json(booking));
    const result = await tracker(fetcher).track({ number: '932-12345675' });

    const calls = fetcher.mock.calls as [string, RequestInit][];
    expect(calls.map(([url]) => url)).toEqual([
      'https://myvs.virginatlanticcargo.com/api/uaa/guest/oauth/token?productName=offerandorder',
      'https://myvs.virginatlanticcargo.com/api/order/services/cargo/v1/orders/actions/search?view=summary',
      'https://myvs.virginatlanticcargo.com/api/order/services/cargo/v1/orders/b20000002',
    ]);
    expect(new URLSearchParams(calls[0]![1].body as string).get('tenant')).toBe('VS');
    expect(calls.map(([, init]) => new Headers(init.headers).get('x-tenant'))).toEqual(['VS', 'VS', 'VS']);
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', provider_code: 'DLV', last_status_text: 'Delivered to the Consignee',
      last_update: null, last_update_local: '2026-05-14T10:20',
    });
  });

  it('files the codes of its guides, wording those the reply leaves without words', () => {
    const { events = [] } = parseBooking(booking, '93212345675', virginPortal);
    expect(events.map(event => [event.provider_code, event.location, event.stage])).toEqual([
      ['DLV', 'LAX', 'delivered'],
      ['CCD', 'LAX', undefined],
      ['NFD', 'LAX', 'ready_for_pickup'],
      ['RCF', 'LAX', 'in_transit'],
      ['ARR', 'LAX', 'in_transit'],
      ['DEP', 'LHR', 'in_transit'],
      ['PRE', 'LHR', undefined],
      ['RCT', 'LHR', 'in_transit'],
      ['BKD', 'LHR', 'registered'],
    ]);
    expect(events[1]!.description).toBe('Shipment Cleared by Customs Authorities');
    expect(events[7]!.description).toBe('Received from another carrier');
  });

  it('knows a cancelled booking, which has no milestones, without a history', async () => {
    const cancelled = fixture('cancelled.json') as { data: unknown };
    const answers = () => vi.fn<typeof fetch>()
      .mockResolvedValueOnce(signIn())
      .mockResolvedValueOnce(Response.json({ status: 'success', data: { order: [cancelled.data] } }))
      .mockResolvedValueOnce(Response.json(cancelled));
    await expect(tracker(answers()).track({ number: '932-73889480' })).rejects.toMatchObject({ name: 'NoHistoryError', reason: 'listed' });
    await expect(tracker(answers()).recognize!('93273889480')).resolves.toMatchObject({ known: true });
  });

  it('turns away another airline’s waybill, SWISS’s among them', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['724-12345675', '932-12345676', '9321234567']) {
      await expect(tracker(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
