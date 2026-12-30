import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { finishAdapterAnswer } from '../../core/adapter/run.js';
import { scanTemplate } from '../../core/status/templates.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import { normalizeHellmannPlNumber, parseHellmannPl } from './parser.js';
import { statusMap } from './status.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const NUMBER = '9900000017';
const booked = fixture('booked');
const reworded = (from: string, to: string) => {
  expect(booked).toContain(from);
  return booked.replace(from, to);
};

describe('Hellmann Poland tracking', () => {
  it('reads a booked order, with the later of two events of one second first', () => {
    expect(parseHellmannPl(booked, NUMBER)).toEqual({
      status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map',
      last_status_text: 'Shipment Order Approved/Confirmed', last_update: '2026-03-09T10:17:23+01:00',
      events: [
        { time: '2026-03-09T10:17:23+01:00', description: 'Shipment Order Approved/Confirmed', location: 'WARSZAWA', stage: 'registered', stage_source: 'carrier_map' },
        { time: '2026-03-09T10:17:23+01:00', description: 'Shipment Order Created', location: 'WARSZAWA', stage: 'registered', stage_source: 'carrier_map' },
      ],
    });
  });

  it('puts the newest clock first and reads a name its map lacks by the shared wording rules', () => {
    const result = parseHellmannPl(reworded('09.03.2026 10:17:23', '10.04.2026 14:32:51').replace('Shipment Order Created', 'Delivered'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language', last_update: '2026-04-10T14:32:51+02:00' });
    expect(result.events!.map(event => event.description)).toEqual(['Delivered', 'Shipment Order Approved/Confirmed']);
  });

  it('leaves the goods with their sender while the car that collects them is on its way', () => {
    const result = parseHellmannPl(reworded('09.03.2026 10:17:23', '10.03.2026 08:05:41').replace('Shipment Order Created', 'A car was sent for pickup'), NUMBER);
    expect(result).toMatchObject({ status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map', last_status_text: 'A car was sent for pickup' });
  });

  it('keeps goods taken in at a branch on their way when a car sent for the pickup is dated after it', () => {
    const page = reworded('09.03.2026 10:17:23', '10.03.2026 03:12:40').replace('Shipment Order Created', 'Accepted to the warehouse')
      .replace('09.03.2026 10:17:23', '10.03.2026 08:05:41').replace('Shipment Order Approved/Confirmed', 'A car was sent for pickup');
    const result = finishAdapterAnswer('hellmann-pl', parseHellmannPl(page, NUMBER));
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(result.events!.map(({ description, stage }) => [description, stage])).toEqual([
      ['A car was sent for pickup', 'in_transit'], ['Accepted to the warehouse', 'accepted'],
    ]);
    expect(result.events!.map(event => scanTemplate('hellmann-pl', { ...event, description: event.description! })?.id)).toEqual(['on_the_way', 'received_by_carrier']);
  });

  it('reads goods loaded at a branch for the next one as on their way', () => {
    const result = parseHellmannPl(reworded('09.03.2026 10:17:23', '10.03.2026 14:20:05').replace('Shipment Order Created', 'Loaded - transfer'), NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    expect(scanTemplate('hellmann-pl', { description: 'Loaded - transfer', stage: 'in_transit' })?.id).toBe('loaded_on_vehicle');
  });

  it('keeps goods on their way when the hub accepts their transfer', () => {
    const result = parseHellmannPl(reworded('09.03.2026 10:17:23', '10.03.2026 14:20:05').replace('Shipment Order Created', 'Transfer to HUB accepted'), NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    expect(scanTemplate('hellmann-pl', { description: 'Transfer to HUB accepted', stage: 'in_transit' })?.id).toBe('arrived_facility');
  });

  it('gives a name nothing reads no stage', () => {
    const result = parseHellmannPl(reworded('Shipment Order Approved/Confirmed', 'Zzyzx'), NUMBER);
    expect(result).toMatchObject({ status: 'unknown', last_status_text: 'Zzyzx' });
    expect(result.current_stage).toBeUndefined();
    expect(statusMap.stage(null, 'Zzyzx')).toBeUndefined();
  });

  it('takes an empty search page as no proof that the order is missing', () => {
    expect(() => parseHellmannPl(fixture('unknown'), 'TEST0000000000')).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'portal_not_found' }));
  });

  it('refuses another order, also one found under the customer\'s number', () => {
    for (const other of ['9900000018', 'TESTORDER17']) {
      expect(() => parseHellmannPl(booked, other)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reports an order without events as listed', () => {
    const empty = booked.replace(/<tr\s+class="row-domestic"[\s\S]*?<\/tr>/g, '');
    expect(() => parseHellmannPl(empty, NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
  });

  it('fails on a page that is not the tracker\'s, an unreadable row and a verification page', () => {
    expect(() => parseHellmannPl('<html><title>Error</title></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseHellmannPl(reworded('09.03.2026 10:17:23', 'soon'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseHellmannPl('<title>Just a moment...</title>', NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('takes five to thirty letters and digits', () => {
    expect(normalizeHellmannPlNumber(' 99 0000 0017 ')).toBe(NUMBER);
    for (const wrong of ['1234', 'ABCDEFG', '9'.repeat(31), '99/17-05']) {
      expect(() => normalizeHellmannPlNumber(wrong)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('asks in English, follows the search to the order and tries a lost connection once more', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(new Response(booked, { headers: { 'content-type': 'text/html; charset=utf-8' } }));
    const tracker = adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null, fetcher });
    await expect(tracker.track({ number: NUMBER })).resolves.toMatchObject({ current_stage: 'registered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [url, init] = fetcher.mock.calls[1]!;
    expect(String(url)).toBe(`https://info.hwl.pl/tt/?searchKey=${NUMBER}`);
    expect(init).toMatchObject({ redirect: 'follow', headers: { Cookie: 'CacheLang=EN' } });
  });
});
