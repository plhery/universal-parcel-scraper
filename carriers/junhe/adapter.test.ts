import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import { JUNHE_ORIGIN, parseJunheTrack } from './parser.js';
import { isJunheNotice, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The synthetic fixture's numbers, Junhe's own and Colissimo's, and a made-up one the tracker answers as unknown.
const OWN = 'JHE9999999990CN';
const COLISSIMO = '6A99999999990';
const UNKNOWN = 'JHE9999999991CN';
// Noon in Beijing on 20 March, after the fixture's rows.
const READ_AT = Date.parse('2026-03-20T04:00:00Z');
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const track = () => JSON.parse(read('./fixtures/track.json'));
const reply = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const unknownReplies = () => vi.fn<typeof fetch>().mockResolvedValueOnce(reply(read('../gzyl/fixtures/no-track.json')))
  .mockResolvedValueOnce(reply(read('../gzyl/fixtures/page-unknown.html').replaceAll('NOTFOUND000001', UNKNOWN)));

describe('Junhe', () => {
  it('takes the forwarder’s names, offers its own layout with low confidence and reads the number out of a link to its tracker', () => {
    for (const name of ['Junhe', 'Junhe Guoji', '骏和国际']) expect(carrierIdFromName(name), name).toBe('junhe');
    expect(detectCarrierMatch(OWN)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['junhe'] });
    expect(recognitionAskedCarriers(OWN, { countryHint: 'FR' })).toContain('junhe');
    for (const other of [OWN.slice(0, -2), OWN.replace('JHE', 'JH'), OWN.replace('CN', 'YQ'), `${OWN}1`]) {
      expect(detectCarrierMatch(other).candidates ?? [], other).not.toContain('junhe');
    }
    expect(parseTrackingInput(`${JUNHE_ORIGIN}/trackIndex.htm?documentCode=TEST0000000001`)).toMatchObject({ trackingNumber: 'TEST0000000001', carrier: 'junhe' });
  });

  it('asks its own Hualei tracker over plain HTTP, and settles the interface’s no-row answer with the page', async () => {
    const fetcher = unknownReplies();
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      [`http://www.gghjtd.com:8082/selectTrack.htm?documentCode=${UNKNOWN}`, 'GET'], ['http://www.gghjtd.com:8082/trackIndex.htm', 'POST'],
    ]);
    await expect(adapter(environment(unknownReplies())).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    const known = vi.fn<typeof fetch>().mockImplementation(async () => reply(JSON.stringify(track())));
    await expect(adapter(environment(known)).recognize!(OWN)).resolves.toMatchObject({ known: true });
    expect(adapter(environment(known))).toMatchObject({ id: 'junhe', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads the line to France on its wall clocks and hands the parcel to La Poste under Colissimo’s number', () => {
    const result = parseJunheTrack(track(), OWN, READ_AT)!;
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      service_name: 'France-Colissimo Apparel', destination_country: 'FR', delivery_carrier: 'la-poste', delivery_tracking_number: COLISSIMO });
    expect(deliveryHandoff('junhe', OWN, normalizeCarrierResult(result))).toMatchObject({ carrier: 'la-poste', number: COLISSIMO });
    // Only the order and Colissimo's label, one moment on two clocks, have an instant.
    expect(result.events!.slice(0, -2).every((event) => !('time' in event))).toBe(true);
    expect(result.events!.slice(-2).map((event) => [event.time, event.time_zone])).toEqual([
      ['2026-03-09T07:20:30+01:00', 'Europe/Paris'], ['2026-03-09T14:20:31+08:00', 'Asia/Shanghai']]);
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage, event.stage_source, event.location ?? null])).toEqual([
      ['2026-03-17T12:10:00', 'The flight has landed and is awaiting panel removal.', 'in_transit', 'carrier_map', 'AMS'],
      ['2026-03-17T03:20:00', 'The flight has taken off.', 'in_transit', 'carrier_map', 'CN'],
      ['2026-03-14T10:30:00', 'Expected flight date is 3-16', 'in_transit', 'none', null],
      ['2026-03-14T10:15:00', 'Package being sent to the airport for flight arrangement.', 'in_transit', 'carrier_map', 'CN'],
      ['2026-03-13T22:40:00', 'Package has been packed and shipped.', 'in_transit', 'carrier_map', 'CN'],
      ['2026-03-11T19:30:00', 'Goods leave the operation center', 'in_transit', 'carrier_map', '深圳'],
      ['2026-03-11T19:25:00', 'Arrived at the receiving point', 'accepted', 'carrier_map', '深圳'],
      ['2026-03-09T07:20:30', 'Votre Colissimo va bientôt nous être confié ! Il est en cours de préparation chez votre expéditeur.', 'registered', 'carrier_map', 'FR'],
      ['2026-03-09T14:20:31', 'shipment information received', 'registered', 'carrier_map', null],
    ]);
    // The customer's code and reference are never read.
    expect(JSON.stringify(result)).not.toMatch(/TESTJH|TESTREF/);
  });

  it('takes no record whose tracking number is another of Junhe’s', () => {
    const other = track();
    Object.assign(other[0].data[0], { trackingNumber: OWN });
    expect(() => parseJunheTrack(other, UNKNOWN, READ_AT)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('maps every wording it lists, and reads the booked flight’s day as any day', () => {
    for (const entry of statuses.entries) {
      expect(statusMap.stage(null, normalizeStatusWording(entry.wording)) ?? null, entry.wording).toBe(entry.stage);
    }
    for (const wording of ['Expected flight date is 12-1', 'Expected flight date is 1-8.']) {
      expect(isJunheNotice(null, normalizeStatusWording(wording)), wording).toBe(true);
    }
    expect(isJunheNotice(null, 'the flight has taken off.')).toBe(false);
    expect(statusMapAnswer({ carrier: 'junhe', description: 'Package has been packed and shipped.' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
  });
});
