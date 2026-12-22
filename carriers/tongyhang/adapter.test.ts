import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, TongyhangTracker } from './adapter.js';
import carrier from './carrier.json' with { type: 'json' };
import numbers from './numbers.json' with { type: 'json' };
import { parseTongyhangTrack, TONGYHANG_ORIGIN } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The public samples in numbers.json, which the fixtures answer: France's line, then the two on the US line.
const [COLISSIMO, PORCH, MAILBOX] = numbers.records.map(({ number }) => number) as [string, string, string];
const UNKNOWN = 'TYHZX0000000000';
// The first of December 2026, after every fixture's rows.
const READ_AT = Date.parse('2026-12-01T00:00:00Z');
const own = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const shared = (name: string) => readFileSync(new URL(`../gzyl/fixtures/${name}`, import.meta.url), 'utf8');
const reply = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const read = (fixture: string, number: string) => parseTongyhangTrack(JSON.parse(own(fixture)), number, READ_AT)!;

describe('Tongyhang numbers', () => {
  it('takes the universal providers’ names for the line', () => {
    for (const name of ['Tongy Hang', 'TYH', '通云航国际供应链', '通云航']) expect(carrierIdFromName(name), name).toBe('tongyhang');
  });

  it('claims TYHZX and ten digits whole, and nothing shorter, longer or under another prefix', () => {
    for (const number of [COLISSIMO, PORCH, MAILBOX]) expect(detectCarrierMatch(number), number).toMatchObject({ carrier: 'tongyhang', confidence: 'high' });
    for (const number of [MAILBOX.slice(0, -1), `${MAILBOX}0`, `TYHZZ${MAILBOX.slice(5)}`, `X${MAILBOX}`]) {
      const match = detectCarrierMatch(number);
      expect(match.carrier, number).not.toBe('tongyhang');
      expect(match.candidates ?? [], number).not.toContain('tongyhang');
    }
  });
});

describe('Tongyhang tracking adapter', () => {
  it('asks its own Hualei tracker for the whole number and reads USPS’s delivery on its wall clock', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(own('delivered-usps.json')));
    vi.useFakeTimers({ now: READ_AT, toFake: ['Date'] });
    try {
      const result = await new TongyhangTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(MAILBOX.toLowerCase());
      const [url, init] = fetcher.mock.calls[0]!;
      expect(String(url)).toBe(`${TONGYHANG_ORIGIN}/selectTrack.htm?documentCode=${MAILBOX}`);
      expect(TONGYHANG_ORIGIN).toBe('http://101.33.226.222:8082');
      expect(init).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal) });
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({
        status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Delivered, In/At Mailbox',
        last_update: null, last_update_local: '2026-07-24T16:21:00', service_name: '美国普货化妆品专线-TYH', destination_country: 'US',
      });
      expect(result).not.toHaveProperty('delivery_carrier');
      // No row carries an offset: the record states no zone.
      expect(result.events!.every((event) => !event.time && event.local_time)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
    expect(adapter(environment(fetcher))).toMatchObject({ id: 'tongyhang', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('counts each USPS scan once, places the line’s country-led rows and keeps USPS’s day-only row as a day', () => {
    const { events } = read('delivered-usps-porch.json', PORCH);
    expect(events!.map(({ local_time, description, location }) => [local_time, description, location ?? ''])).toEqual([
      ['2026-03-20T15:31:00', 'Delivered, Front Door/Porch', 'LIVINGSTON, NJ, 07039'],
      ['2026-03-20T07:19:00', 'Out for Delivery', 'LIVINGSTON, NJ, 07039'],
      ['2026-03-20T07:08:00', 'Arrived at Post Office', 'LIVINGSTON, NJ, 07039'],
      ['2026-03-20T07:07:00', 'Arrived at USPS Facility', 'LIVINGSTON, NJ, 07039'],
      ['2026-03-20T06:20:00', 'Departed USPS Regional Facility', 'KEARNY NJ DISTRIBUTION CENTER'],
      ['2026-03-20T03:57:00', 'Arrived at USPS Regional Facility', 'KEARNY NJ DISTRIBUTION CENTER'],
      ['2026-03-19', 'In Transit to Next Facility', 'US'],
      ['2026-03-18T04:47:00', 'Arrived at USPS Regional Origin Facility', 'CHICAGO IL DISTRIBUTION CENTER'],
      ['2026-03-18T03:47:00', 'Accepted at USPS Regional Facility', 'CHICAGO IL DISTRIBUTION CENTER'],
      ['2026-03-17T08:43:11', 'InTransit_CustomsReleased', 'US'],
      ['2026-03-16T10:51:03', 'InTransit_CustomsProcessing', 'US'],
      ['2026-03-15T09:49:40', 'InTransit_Departure', 'HK'],
      ['2026-03-13T13:20:07', 'InTransit_Arrival', 'HK'],
      ['2026-03-13T04:20:07', 'Departed from origin facility to airport', 'SZ'],
      ['2026-03-13T00:20:07', 'Item outbound in sorting center', 'CN'],
      ['2026-03-12T12:08:37', 'The goods are dispatched from the operation center', 'SZ'],
      ['2026-03-12T11:03:20', 'Operation Center Processing Parcel Information', 'SZ'],
    ]);
    expect(events!.map(({ stage }) => stage)).toEqual(['delivered', 'out_for_delivery', ...Array(8).fill('in_transit'), 'customs',
      ...Array(5).fill('in_transit'), 'accepted']);
    // USPS's first scan is a hand-over: the line accepted the parcel in China.
    expect(read('delivered-usps.json', MAILBOX).events!.find(({ description }) => description === 'Accepted at USPS Facility'))
      .toMatchObject({ stage: 'in_transit', stage_source: 'carrier_map' });
  });

  it('reads Colissimo’s rows on France’s line, its delay as no attempt and the label’s records as moving nothing', () => {
    const result = read('delivered-colissimo.json', COLISSIMO);
    expect(result).toMatchObject({ status: 'delivered', service_name: '法国敏感货专线(TYH)', destination_country: 'FR', last_update_local: '2025-11-26T18:45:29' });
    expect(result.events!.map(({ description, stage, stage_source }) => [description, stage, stage_source])).toEqual([
      ['Votre colis est livré.', 'delivered', 'carrier_map'],
      ['Votre colis est sur son site de distribution. Nous le préparons pour le mettre en livraison.', 'out_for_delivery', 'carrier_map'],
      ['Votre colis ne peut être livré ce jour en raison d\'une situation indépendante de notre volonté. Il sera mis en livraison au plus tôt.',
        'in_transit', 'carrier_map'],
      ['Votre Colissimo est en cours de traitement sur le site de tri local.', 'in_transit', 'carrier_map'],
      ['Votre colis est en transit sur nos plateformes logistiques.', 'in_transit', 'carrier_map'],
      ['Votre colis est en transit sur nos plateformes logistiques.', 'in_transit', 'carrier_map'],
      ['The goods are dispatched from the operation center', 'in_transit', 'carrier_map'],
      ['shipment information received', 'accepted', 'none'],
      ['Votre Colissimo va bientôt nous être confié ! Il est en cours de préparation chez votre expéditeur.', 'accepted', 'none'],
      ['SHIPMENT INFORMATION SUBMITTED', 'accepted', 'none'],
      ['Operation Center Processing Parcel Information', 'accepted', 'carrier_map'],
    ]);
  });

  it('names who signed, and shows no reference', () => {
    for (const [fixture, number] of [['delivered-usps.json', MAILBOX], ['delivered-usps-porch.json', PORCH], ['delivered-colissimo.json', COLISSIMO]] as const) {
      const result = read(fixture, number);
      expect(result.signed_by, fixture).toBe('SIGNER');
      expect(JSON.stringify(result), fixture).not.toContain('XM1');
    }
  });

  it('settles the interface’s no-row answer with the page', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(shared('no-track.json')))
      .mockResolvedValueOnce(reply(shared('page-unknown.html').replaceAll('NOTFOUND000001', UNKNOWN)));
    await expect(adapter(environment(fetcher)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[1]![0])).toBe(`${TONGYHANG_ORIGIN}/trackIndex.htm`);
    expect(fetcher.mock.calls[1]![1]).toMatchObject({ method: 'POST' });
  });

  it('maps every row it has written, and the app reads the map', () => {
    for (const entry of statuses.entries) {
      expect(statusMap.stage(entry.code ?? null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage ?? undefined);
      const answer = statusMapAnswer({ carrier: 'tongyhang', providerCode: entry.code ?? null, description: entry.wording });
      expect(answer, entry.wording).toEqual(entry.stage ? { kind: 'mapped', stage: entry.stage } : { kind: 'intentional_gap', note: expect.any(String) });
    }
    expect(statusMapAnswer({ carrier: 'tongyhang', providerCode: null, description: 'Synthetic wording' })).toEqual({ kind: 'unknown' });
  });

  it('links its plain-HTTP tracker', () => {
    expect(carrier.portal.url).toBe('http://101.33.226.222:8082/trackIndex.htm?documentCode={trackingNumber}');
    expect(carrier.portal).not.toHaveProperty('canaryUrl');
    expect(carrier.links).toEqual([{ domains: ['101.33.226.222'], pathPattern: '^/trackIndex\\.htm$', params: ['documentCode'] }]);
  });
});
