import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, DOORDASH_TRACKING } from './adapter.js';
import { normalizeDoorDashNumber, parseDoorDash } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const onRound = fixture('out-for-delivery.html');
const notFound = fixture('not-found.html');
const number = 'DDSYNTH0000000001';
const tracker = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const page = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });

/** The fixture's server data with one field of the order changed, as the page streams it (JSON inside a JSON string). */
const withOrder = (from: string, to: string): string => {
  const escaped = (value: string) => JSON.stringify(value).slice(1, -1);
  expect(onRound).toContain(escaped(from));
  return onRound.replaceAll(escaped(from), escaped(to));
};

describe('DoorDash DashLink tracking numbers', () => {
  it('takes DD and fifteen letters and digits, not a merchant\'s other delivery ids', () => {
    expect(normalizeDoorDashNumber(' ddsynth 0000000001 ')).toBe(number);
    for (const raw of ['DDSYNTH000000001', 'DDSYNTH00000000012', 'XXSYNTH0000000001', '1000000001', 'order-123']) {
      expect(() => normalizeDoorDashNumber(raw)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('DoorDash order page', () => {
  it('opens the order page a DashLink tracking link opens', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(page(onRound));
    const result = await tracker(fetcher).track({ number });

    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${DOORDASH_TRACKING}?trackingNumber=${number}`);
    expect(init?.method).toBe('GET');
    expect(result).toEqual({
      status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'carrier_map',
      provider_code: 'enroute_to_consumer_order', last_status_text: 'Heading to you',
      last_update: '2026-12-05T20:14:05.120Z', expected_delivery: '2026-12-05T22:40:00Z',
      expected_delivery_from: '2026-12-05T22:20:00Z', sender_name: 'Example Store', receiver_address: '1 Example Street\nSpringfield, IL 62701',
      courier_name: 'Alex S', summary_only: true, events: [],
    });
  });

  it('reads the recipient\'s name when the page gives it, and the courier\'s but not their position', () => {
    const named = withOrder('"consumerDetails":{"name":"$undefined"', '"consumerDetails":{"name":"Jane Example"');
    expect(parseDoorDash(named, number)).toMatchObject({ receiver_name: 'Jane Example' });
    expect(JSON.stringify(parseDoorDash(onRound, number))).not.toMatch(/39\.80/);
    expect(viewerText(parseDoorDash(named, number))).not.toMatch(/Alex|Jane|Example Street/);
  });

  it('dates a delivery by its actual time and gives no estimate after it', () => {
    const delivered = withOrder('"actualDeliveryTime":"$undefined"', '"actualDeliveryTime":"2026-12-05T22:31:09Z"')
      .replaceAll('enroute_to_consumer_order', 'delivered_order');
    expect(parseDoorDash(delivered, number)).toMatchObject({
      status: 'delivered', current_stage: 'delivered', delivered_at: '2026-12-05T22:31:09Z', expected_delivery: null,
    });
    expect(parseDoorDash(delivered, number)).not.toHaveProperty('expected_delivery_from');
    expect(parseDoorDash(delivered, number)).not.toHaveProperty('courier_name');
  });

  it('keeps a status code the map does not know as unknown, with its wording', () => {
    const result = parseDoorDash(onRound.replaceAll('enroute_to_consumer_order', 'unspecified_order'), number);
    expect(result).toMatchObject({ status: 'unknown', provider_code: 'unspecified_order', last_status_text: 'Heading to you' });
    expect(result).not.toHaveProperty('current_stage');
  });

  it('reads DoorDash\'s own timeline as the history when the page gives one', () => {
    const timeline = withOrder('"timelineDetails":"$undefined","cobranding"', `"timelineDetails":${JSON.stringify({ timelineEvents: [
      { timestamp: '$D2026-12-04T15:00:00.000Z', header: 'Package arrived at a regional facility', subheader: 'Joliet, IL' },
      { timestamp: '$D2026-12-05T13:02:11.000Z', header: 'Package arrived at local facility', subheader: 'We\'ll deliver it soon' },
    ] })},"cobranding"`);
    const result = parseDoorDash(timeline, number);
    expect(result.events).toEqual([
      { time: '2026-12-05T13:02:11Z', description: 'Package arrived at local facility' },
      { time: '2026-12-04T15:00:00Z', description: 'Package arrived at a regional facility', location: 'Joliet, IL' },
    ]);
    expect(result).not.toHaveProperty('summary_only');
  });

  it('stages every recorded code by the map, whatever its wording', () => {
    for (const entry of statuses.entries) expect(statusMap.stage(entry.code, 'Any wording')).toBe(entry.stage);
    expect(statusMap.gaps.map((gap) => gap.code)).toEqual(['unspecified_order', 'unrecognized']);
  });

  it('reports a number DoorDash holds no order for as not found, only when the page names that number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(page(notFound));
    await expect(tracker(fetcher).track({ number: 'DDZZZZ99999999999' })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseDoorDash(notFound, number)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseDoorDash(onRound, 'DDSYNTH0000000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('does not take a failure, a changed page or a verification page for a missing order', async () => {
    expect(() => parseDoorDash('<html><body>DoorDash</body></html>', number)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseDoorDash(onRound.replaceAll('getOrderStatus', 'getOrderSummary'), number)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseDoorDash(onRound.replaceAll('orderStatus\\":\\"enroute_to_consumer_order', 'orderStatus\\":\\"$undefined'), number))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    const challenge = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>';
    await expect(tracker(vi.fn<typeof fetch>().mockResolvedValue(page(challenge, 403))).track({ number }))
      .rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(vi.fn<typeof fetch>().mockResolvedValue(page('<html>maintenance</html>', 503))).track({ number }))
      .rejects.not.toMatchObject({ kind: 'not_found' });
  });
});
