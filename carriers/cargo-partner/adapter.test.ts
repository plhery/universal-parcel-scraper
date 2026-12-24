import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseCargoPartnerReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const sample = JSON.parse(found).response[0];
const reply = (...rows: unknown[]) => JSON.stringify({ maxResults: 10, message: '', response: rows, status: 'OK' });
const withShipment = (general: Record<string, unknown>, milestones: unknown = sample.milestones) =>
  ({ general: { ...sample.general, ...general }, milestones });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('cargo-partner', () => {
  it('takes the firm’s names', () => {
    for (const name of ['cargo-partner', 'cargo-partner GmbH', 'Cargo Partner']) expect(carrierIdFromName(name), name).toBe('cargo-partner');
  });

  it('reads the reached milestones newest first in UTC, and the stage from the shipment’s status code', () => {
    const result = parseCargoPartnerReply(found, ' 900000001 ');
    expect(result.events!.map(({ time, location, description, stage }) => [time, location, description, stage])).toEqual([
      ['2026-02-11T11:30:00.000Z', 'Example Destination Port', 'UNLOADED FROM VESSEL', 'in_transit'],
      ['2026-02-10T07:05:00.000Z', 'Example Destination Port', 'ARRIVED', 'in_transit'],
      ['2026-01-08T16:40:00.000Z', 'Example Origin Port', 'DEPARTED', 'in_transit'],
      ['2026-01-05T09:15:00.000Z', 'Example Origin City', 'PICKED UP', 'accepted'],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'UNLOADED FROM VESSEL', last_update: '2026-02-11T11:30:00.000Z', expected_delivery: null });
    // Who entered a milestone and the parties' country names are not read; the consignee's code is the destination.
    expect(JSON.stringify(result)).not.toMatch(/Example Agent|Example (?:Origin|Destination) Country/);
    expect(parseCargoPartnerReply(found.replace('"consigneeCountryCode": "XB"', '"consigneeCountryCode": "AT"'), '900000001')).toMatchObject({ destination_country: 'AT' });
  });

  it('binds the shipment by its whole SPOT ID or reference, and never reads another shipment the search matched in part', () => {
    expect(parseCargoPartnerReply(found, 'example-ref-1')).toMatchObject({ current_stage: 'in_transit' });
    const other = withShipment({ spotID: '900000002', reference: null });
    expect(parseCargoPartnerReply(reply(other, sample), '900000001').events).toHaveLength(4);
    expect(() => parseCargoPartnerReply(found, '90000000')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseCargoPartnerReply(reply(other), '900000001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseCargoPartnerReply(reply(sample, withShipment({ spotID: '900000003', reference: '900000001' })), '900000001'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads the stage from the milestones when the status code says nothing of the cargo', () => {
    const delivered = { createdDate: '2026-02-14T13:20:00.000Z', location: 'Example Destination City', reached: true, type: 'DELIVERED' };
    expect(parseCargoPartnerReply(reply(withShipment({ status: 'CLOSED' }, [...sample.milestones, delivered])), '900000001'))
      .toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map' });
    expect(parseCargoPartnerReply(reply(withShipment({ status: 'DELIVERED' })), '900000001')).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(parseCargoPartnerReply(reply(withShipment({ status: 'CANCELED' })), '900000001')).toMatchObject({ status: 'exception', current_stage: 'exception' });
  });

  it('reads no shipment as not found, a refusal as inconclusive and a shipment without reached milestones as no history', () => {
    expect(() => parseCargoPartnerReply(missing, 'ZZ99000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseCargoPartnerReply(JSON.stringify({ message: 'error', response: null, status: 'ERROR' }), '900000001'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const planned = sample.milestones.map((milestone: Record<string, unknown>) => ({ ...milestone, reached: false }));
    expect(() => parseCargoPartnerReply(reply(withShipment({ status: 'CARGO_EXPECTED_FOR_TRANSPORT' }, planned)), '900000001'))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseCargoPartnerReply(reply(withShipment({}, null)), '900000001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses a browser check and replies it cannot read', () => {
    expect(() => parseCargoPartnerReply('<html><title>Just a moment...</title></html>', '900000001')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', '{}', JSON.stringify({ status: 'OK', response: {} }), JSON.stringify({ status: 'OK', response: ['x'] }),
      reply({ milestones: [] }), reply(withShipment({}, {})), reply(withShipment({}, ['x'])),
      reply(withShipment({}, [{ createdDate: '05.01.2026 09:15', reached: true, type: 'PICKED UP' }])),
      reply(withShipment({}, [{ createdDate: '2026-01-05T09:15:00', reached: true, type: 'PICKED UP' }]))]) {
      expect(() => parseCargoPartnerReply(body, '900000001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('sends the search alone with the page’s tenant, and reads a throttle and another HTTP answer apart', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { headers: { 'Content-Type': 'application/json' } }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'ZZ99000001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('ZZ99000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}?search=ZZ99000001`);
    expect(new Headers(init?.headers).get('X-Spot-Frontend-Domain')).toBe('CP');
    // A short search matches other shipments in part: it is never sent.
    await expect(tracker.track({ number: '9000001' })).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(tracker.track({ number: 'REFERENCE' })).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: '900000001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/login' } }));
    await expect(adapter(environment(moved)).track({ number: '900000001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
