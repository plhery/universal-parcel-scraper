import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, POLARIS_TRACE } from './adapter.js';
import { normalizePolarisNumber, parsePolaris } from './parser.js';
import { polarisStage, statusMap } from './status.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const edited = (name: string, edit: (reply: Record<string, unknown>) => void) => {
  const body = JSON.parse(fixture(name)) as { TRACE_API_Response: Record<string, unknown> };
  edit(body.TRACE_API_Response);
  return JSON.stringify(body);
};
// The public PRO archived on Polaris's trace page; the in-transit reply's PRO is synthetic.
const DELIVERED = 'P2197999';
const MOVING = 'P1234567';
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null, userAgent: 'SyntheticHost/1.0' });
const replying = (body: string, init: ResponseInit = {}) => vi.fn<typeof fetch>().mockImplementation(async () => new Response(body, { headers: { 'Content-Type': 'application/json' }, ...init }));

describe('Polaris Transportation Group trace', () => {
  it('accepts a PRO as printed and asks the trace service with the page\'s key', async () => {
    expect(normalizePolarisNumber(' p219 7999 ')).toBe(DELIVERED);
    for (const raw of ['2197999', 'X2197999', 'P21979', 'P21979991234']) {
      expect(() => normalizePolarisNumber(raw)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = replying(fixture('delivered.json'));
    await carrier(fetcher).track({ number: 'p2197999' });
    const url = new URL(String(fetcher.mock.calls[0]![0]));
    expect(`${url.origin}${url.pathname}`).toBe(POLARIS_TRACE);
    expect(url.searchParams.get('Probill')).toBe(DELIVERED);
    expect(url.searchParams.get('APIKey')).toMatch(/^\w+$/);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
  });

  it('reads a delivered PRO\'s pickup and delivery with the offsets the service states', async () => {
    const result = await carrier(replying(fixture('delivered.json'))).track({ number: DELIVERED });
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'DELIVERED & BILLED',
      provider_code: 'DELVD/BILLED', last_update: '2022-06-03T18:34:40-04:00', delivered_at: '2022-06-03T18:34:40-04:00',
      expected_delivery: null, weight_kg: 816.466,
    });
    expect(result.events).toEqual([
      { time: '2022-06-03T18:34:40-04:00', location: 'BRAMPTON, ON', description: 'DELIVERED', stage: 'delivered', stage_source: 'carrier_map' },
      { time: '2022-06-01T15:49:00.003-04:00', location: 'QUINCY, IL', description: 'PICKED UP', stage: 'accepted', stage_source: 'carrier_map' },
    ]);
    expect(result).not.toHaveProperty('summary_only');
    // The destination is where the delivery was; the service left the signer empty.
    expect(result).not.toHaveProperty('receiver_address');
    expect(result).not.toHaveProperty('signed_by');
    const signed = parsePolaris(edited('delivered.json', (reply) => { reply.POD_signed_by = 'J SAMPLE'; }), DELIVERED);
    expect(signed.signed_by).toBe('J SAMPLE');
    expect(viewerText(signed)).not.toContain('SAMPLE');
  });

  it('names the stage between pickup and delivery by the current status, with the scheduled window', () => {
    const result = parsePolaris(fixture('in-transit.json'), MOVING);
    expect(result).toMatchObject({
      status: 'in_transit', current_stage: 'in_transit', last_status_text: 'IN TRANSIT', provider_code: 'IN TRNS/ON FILE',
      last_update: '2022-06-01T15:49:00.003-04:00', delivered_at: null, expected_delivery: '2022-06-03', receiver_address: 'BRAMPTON, ON',
    });
    expect(result.events).toHaveLength(1);
    expect(result.events![0]).toMatchObject({ description: 'PICKED UP', location: 'QUINCY, IL' });
    const window = parsePolaris(edited('in-transit.json', (reply) => { reply.Deliver_by = '2022-06-02T09:00:00.000-04:00'; }), MOVING);
    expect(window).toMatchObject({ expected_delivery: '2022-06-03', expected_delivery_from: '2022-06-02' });
  });

  it('keeps a status without a pickup as a summary, and a delivery clock only once delivered', () => {
    const entered = parsePolaris(edited('in-transit.json', (reply) => {
      reply.Current_Status = 'ENTERED/DR'; reply.Actual_Pickup = null; reply.Actual_Delivery = '2022-06-03T18:34:40.000-04:00';
    }), MOVING);
    expect(entered).toMatchObject({ status: 'pending', current_stage: 'registered', last_status_text: 'ENTERED', summary_only: true, last_update: null, events: [] });
    const customs = parsePolaris(edited('in-transit.json', (reply) => { reply.Current_Status = 'CUSTOMS_CLEARED'; }), MOVING);
    expect(customs).toMatchObject({ current_stage: 'customs', last_status_text: 'CUSTOMS CLEARED' });
    const unknown = parsePolaris(edited('in-transit.json', (reply) => { reply.Current_Status = 'CANCELLED'; }), MOVING);
    expect(unknown).toMatchObject({ status: 'unknown', last_status_text: 'CANCELLED', provider_code: 'CANCELLED' });
    expect(unknown).not.toHaveProperty('current_stage');
  });

  it('follows the page on BILLED: delivered, except for an L PRO', () => {
    expect(polarisStage('BILLED', 'P2197999')).toEqual({ stage: 'delivered', source: 'carrier_map' });
    expect(polarisStage('BILLED', 'L2197999')).toBeNull();
    expect(statusMap.stage('PICKED_UP/DR', '')).toBe('accepted');
    expect(statusMap.stage(null, 'picked up')).toBe('accepted');
    expect(statusMap.stage(null, 'delivered')).toBe('delivered');
  });

  it('answers not found only on the service\'s own message', async () => {
    await expect(carrier(replying(fixture('not-found.json'))).track({ number: DELIVERED })).rejects.toMatchObject({ kind: 'not_found' });
    const other = edited('not-found.json', (reply) => { reply.Message = 'The service is closed for maintenance.'; });
    await expect(carrier(replying(other)).track({ number: DELIVERED })).rejects.toMatchObject({ kind: 'schema' });
  });

  it('binds the reply to the whole PRO and keeps failure kinds', async () => {
    const another = edited('delivered.json', (reply) => { reply.Probill_Number = 'P2197998'; });
    await expect(carrier(replying(another)).track({ number: DELIVERED })).rejects.toMatchObject({ kind: 'indeterminate' });
    const blank = edited('delivered.json', (reply) => { reply.Current_Status = null; reply.Actual_Pickup = null; reply.Actual_Delivery = null; });
    await expect(carrier(replying(blank)).track({ number: DELIVERED })).rejects.toMatchObject({ kind: 'indeterminate', reason: 'listed' });
    const badClock = edited('delivered.json', (reply) => { reply.Actual_Pickup = '2022-06-01 15:49'; });
    await expect(carrier(replying(badClock)).track({ number: DELIVERED })).rejects.toMatchObject({ kind: 'schema' });
    const noAnswer = edited('delivered.json', (reply) => { delete reply.Error; });
    await expect(carrier(replying(noAnswer)).track({ number: DELIVERED })).rejects.toMatchObject({ kind: 'schema' });
    await expect(carrier(replying('{"result":[]}')).track({ number: DELIVERED })).rejects.toMatchObject({ kind: 'schema' });
    await expect(carrier(replying('<html><title>Just a moment...</title></html>')).track({ number: DELIVERED })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(carrier(replying('<html>Error</html>')).track({ number: DELIVERED })).rejects.toMatchObject({ kind: 'schema' });
    await expect(carrier(replying('', { status: 404 })).track({ number: DELIVERED })).rejects.toMatchObject({ kind: 'transport' });
    await expect(carrier(replying('', { status: 503 })).track({ number: DELIVERED })).rejects.not.toMatchObject({ kind: 'not_found' });
  });

  it('recognizes a PRO the service holds and declines one it does not', async () => {
    const found = carrier(replying(fixture('delivered.json')));
    await expect(found.recognize!(DELIVERED, {})).resolves.toMatchObject({ known: true, lastActivityAt: '2022-06-03T22:34:40.000Z' });
    const missing = carrier(replying(fixture('not-found.json')));
    await expect(missing.recognize!(DELIVERED, {})).resolves.toEqual({ known: false });
  });
});
