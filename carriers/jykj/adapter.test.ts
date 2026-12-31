import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { parseHualeiPage, parseHualeiTrack } from '../gzyl/hualei.js';
import { adapter, JykjTracker } from './adapter.js';
import { JYKJ, JYKJ_ORIGIN, jykjClock, splitJykjRow } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The made-up numbers of the two synthetic records, and one the tracker does not know.
const MOVING = 'MY000000004821';
const DELIVERED = 'MY000000007359';
const UNKNOWN = 'MY000000000017';
// The lookup's moment, after the records' newest rows.
const READ_AT = Date.parse('2026-10-20T00:00:00Z');
type Reply = ReturnType<typeof JSON.parse>;
const fixture = (name: string): Reply => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const unknownPage = () => readFileSync(new URL('../gzyl/fixtures/page-unknown.html', import.meta.url), 'utf8').replaceAll('NOTFOUND000001', UNKNOWN);
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const html = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html;charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const row = (content: string, location = '', written = '2026-10-17 11:40:07') => ({ clock: '2026-10-16 22:20:50', content, location, code: '', written });

describe('JYKJ numbers', () => {
  it('takes the forwarder’s names', () => {
    for (const name of ['JYKJ', 'MYWL', '深圳美迎跨境供应链有限公司']) expect(carrierIdFromName(name), name).toBe('jykj');
  });

  it('offers its MY numbers whole for the tracker to confirm, and reads a link to its tracker', () => {
    expect(detectCarrierMatch(MOVING)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['jykj'] });
    for (const number of [MOVING.slice(0, -1), `${MOVING}0`, `MX${MOVING.slice(2)}`]) {
      expect(detectCarrierMatch(number).candidates, number).not.toContain('jykj');
    }
    expect(parseTrackingInput(`${JYKJ_ORIGIN}/trackIndex.htm?documentCode=${MOVING}`)).toMatchObject({ trackingNumber: MOVING, carrier: 'jykj' });
  });
});

describe('JYKJ tracking adapter', () => {
  it('asks its own Hualei tracker for the whole number over plain HTTP', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(fixture('in-transit')));
    await expect(new JykjTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(` ${MOVING.toLowerCase()} `))
      .resolves.toMatchObject({ current_stage: 'in_transit', destination_country: 'US' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`http://121.5.23.112:8082/selectTrack.htm?documentCode=${MOVING}`);
    expect(init).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal) });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(adapter(environment(fetcher))).toMatchObject({ id: 'jykj', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('holds back the flight entered days ahead and the custom track’s rows, and reads YWE’s scans on their town’s clock', () => {
    const result = parseHualeiTrack(fixture('in-transit'), MOVING, JYKJ, READ_AT)!;
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'Parcel departed from Facility.', last_update: '2026-10-15T20:10:40-05:00', service_name: 'US On-Time Line(General+Special)-MY' });
    expect(result).not.toHaveProperty('delivery_carrier');
    expect(result.events!.map(({ time, stage, description, location }) => [time, stage, description, location])).toEqual([
      ['2026-10-15T20:10:40-05:00', 'in_transit', 'Parcel departed from Facility.', 'Example Town,IL'],
      ['2026-10-15T16:02:31-05:00', 'in_transit', 'Package picked up by last-mile carrier', 'Example Town,IL'],
      ['2026-10-13T15:30:02+08:00', 'in_transit', 'Customs import clearance completed, awaiting pickup by local carrier', undefined],
      ['2026-10-08T15:30:30+08:00', 'in_transit', 'Customs export clearance completed', undefined],
      ['2026-10-06T10:12:21+08:00', 'accepted', 'Package received & scanned at warehouse', '深圳'],
      ['2026-10-06T09:40:17+08:00', 'registered', 'Shipment information received', undefined],
      // YWE's order at the same moment, without the facility the parcel has not reached.
      ['2026-10-05T20:40:17-05:00', 'registered', 'Shipping Order Created.', undefined],
      ['2026-10-05T17:45:50+08:00', 'accepted', 'Arrived at the receiving point', '深圳'],
    ]);
    expect(result.written_ahead).toHaveLength(6);
    expect(result.planned_events!.map(({ time, description }) => [time, description])).toEqual([
      ['2026-10-06T10:18:21+08:00', 'Package departed from the warehouse'],
      ['2026-10-06T10:26:09+08:00', 'Accepted in Shenzhen from the customer, next stop: the airport'],
      ['2026-10-08T10:12:21+08:00', 'Waiting for a flight'],
      ['2026-10-10T12:30:45+08:00', 'Package handed over to airline'],
      ['2026-10-10T18:31:04+08:00', 'Package in transit to destination country'],
      ['2026-10-11T12:31:20+08:00', 'Package arrived at destination country'],
    ]);
  });

  it('reads a parcel GOFO delivered, its scans in the order they happened and its delivery without the support line', () => {
    const result = parseHualeiTrack(fixture('delivered'), DELIVERED, JYKJ, READ_AT)!;
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered, Door/Yard.', delivered_at: '2026-10-17T11:05:26-04:00' });
    expect(result.events!.map(({ time, stage, description }) => [time, stage, description])).toEqual([
      ['2026-10-17T11:05:26-04:00', 'delivered', 'Delivered, Door/Yard.'],
      ['2026-10-17T07:15:44-04:00', 'out_for_delivery', 'Out for delivery'],
      ['2026-10-17T06:55:13-04:00', 'in_transit', 'Arrived at GOFO Delivery Station'],
      ['2026-10-16T22:31:09-04:00', 'in_transit', 'Departed GOFO Regional Hub'],
      ['2026-10-16T22:20:50-04:00', 'in_transit', 'Package picked up by last-mile carrier'],
      ['2026-10-15T13:52:38-05:00', 'in_transit', 'Package picked up by last-mile carrier'],
      ['2026-10-13T15:30:02+08:00', 'in_transit', 'Customs import clearance completed, awaiting pickup by local carrier'],
      ['2026-10-08T15:30:30+08:00', 'in_transit', 'Customs export clearance completed'],
      ['2026-10-06T10:12:21+08:00', 'accepted', 'Package received & scanned at warehouse'],
      // GOFO's label, on Pacific time.
      ['2026-10-05T17:02:08-07:00', 'registered', 'Shipping Label Created'],
      ['2026-10-05T17:45:50+08:00', 'accepted', 'Arrived at the receiving point'],
    ]);
    expect(JSON.stringify(result)).not.toMatch(/support@example\.com|EXAMP0|SHOPREF/);
  });

  it('reads a row’s clock and place by whose row it is', () => {
    expect(jykjClock(row('Customs import clearance completed, awaiting pickup by local carrier'))).toBe('platform');
    expect(jykjClock(row('Package received & scanned at warehouse', '深圳'))).toBe('platform');
    expect(jykjClock(row('Package picked up by last-mile carrier', 'Example Town,IL,00000,US'))).toEqual({ zone: 'America/Chicago', basis: 'place' });
    expect(jykjClock(row('Shipping Order Created.', 'Example Town,IL,US'))).toEqual({ zone: 'America/Chicago', basis: 'carrier' });
    expect(jykjClock(row('Shipping Label Created'))).toEqual({ zone: 'America/Los_Angeles', basis: 'carrier' });
    // GOFO's scan at a station named without its state, and one without a place beside it.
    const station = row('Departed GOFO Regional Hub', 'Houston');
    expect(jykjClock(station, [station])).toEqual({ zone: 'America/Chicago', basis: 'carrier' });
    expect(jykjClock(row('In Transit to Next Facility'), [station])).toEqual({ zone: 'America/Chicago', basis: 'carrier' });
    // Written too soon after its digits for a clock in the United States.
    expect(jykjClock(row('Out for delivery', 'EXAMPLE TOWN,NJ', '2026-10-17 03:00:00'))).toBe('platform');
    expect(splitJykjRow('Parcel departed from Facility.', 'Example Town,IL,00000,US')).toEqual({ content: 'Parcel departed from Facility.', location: 'Example Town,IL' });
    expect(splitJykjRow('Shipping Order Created.', 'Example Town,IL,US')).toEqual({ content: 'Shipping Order Created.', location: '' });
    expect(splitJykjRow('Package departed from the warehouse', '广东')).toEqual({ content: 'Package departed from the warehouse', location: '广东' });
  });

  it('settles the interface’s no-row answer with the page, which reads an unknown number as not found', async () => {
    expect(parseHualeiTrack(fixture('no-track'), UNKNOWN, JYKJ, READ_AT)).toBeNull();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(unknownPage()));
    await expect(adapter(environment(fetcher)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls[1]![0]).toEqual(new URL(`${JYKJ_ORIGIN}/trackIndex.htm`));
    expect(() => parseHualeiPage(unknownPage(), UNKNOWN, JYKJ, READ_AT)).toThrow(expect.objectContaining({ kind: 'not_found' }));
  });

  it('recognizes by the same lookup', async () => {
    const unknown = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(unknownPage()));
    await expect(adapter(environment(unknown)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    const known = vi.fn<typeof fetch>().mockResolvedValue(json(fixture('delivered')));
    await expect(adapter(environment(known)).recognize!(DELIVERED)).resolves.toMatchObject({ known: true });
  });

  it('reads a block page as a challenge, a changed reply as a schema error, another parcel as inconclusive and a 429 as a rate limit, never as not found', async () => {
    const block = '<html><head><title>验证码</title></head><body>aliyun_waf</body></html>';
    for (const [answer, kind] of [[html(block), 'challenge'], [json([{ ack: 'true', data: {} }]), 'schema'],
      [json(fixture('delivered')), 'indeterminate'], [html('', 429), 'rate_limited']] as const) {
      await expect(adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(answer))).track({ number: MOVING }), kind).rejects.toMatchObject({ kind });
    }
  });

  it('maps every wording it lists and YWE’s, and the app reads the map', () => {
    for (const entry of statuses.entries) {
      expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
    }
    const stage = (description: string) => statusMapAnswer({ carrier: 'jykj', description });
    expect(stage('Parcel is out for delivery.')).toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
    expect(stage('Parcel picked up by YWE.')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(stage('Delivered, Front Desk/Reception. For Delivery Issues & Tracking Support, Contact GOFO at +1 000 000-0000')).toEqual({ kind: 'mapped', stage: 'delivered' });
    expect(stage('Delivered, To Original Sender')).toEqual({ kind: 'unknown' });
  });
});
