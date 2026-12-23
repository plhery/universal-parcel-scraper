import { describe, expect, it, vi } from 'vitest';
import { sameInstantIdentityPolicy } from '../catalog/eventIdentity.js';
import type { AdapterRegistry } from '../adapter/index.js';
import { trackCarrier } from '../adapter/track.js';
import { UniversalTracker } from '../../providers/universal.js';
import type { CarrierEvent, CarrierResult } from './index.js';
import { withoutMinuteCopies, withoutPlacelessCopies, withoutRepeatedScans, withoutShortenedScans } from './repeats.js';

const scan = (time: string, description: string, stage = 'in_transit', more: Partial<CarrierEvent> = {}): CarrierEvent =>
  ({ time, description, stage, stage_source: 'carrier_map', ...more });
const result = (events: CarrierEvent[]): CarrierResult =>
  ({ status: 'in_transit', current_stage: 'in_transit', last_status_text: events[0]?.description ?? '', last_update: events[0]?.time ?? null,
    expected_delivery: null, events });
const kept = (answer: CarrierResult) => (answer.events ?? []).map(event => `${event.time} ${event.description}`);

describe('withoutRepeatedScans', () => {
  it('reads a step recorded again within minutes once, from its first record', () => {
    const departed = 'Departure from the international sorting center';
    const events = [
      scan('2030-01-10T04:56:22.265Z', departed, 'in_transit', { provider_code: 'GATEWAY' }),
      scan('2030-01-10T04:56:22.214Z', 'Processed at the sorting center', 'in_transit', { provider_code: 'SORTED' }),
      scan('2030-01-10T04:56:18.469Z', departed, 'in_transit', { provider_code: 'GATEWAY' }),
      scan('2030-01-10T04:55:00Z', departed, 'in_transit', { provider_code: 'GATEWAY' }),
      scan('2030-01-10T04:54:01Z', departed, 'in_transit', { provider_code: 'GATEWAY' }),
      scan('2030-01-10T04:54:00Z', departed, 'in_transit', { provider_code: 'GATEWAY' }),
      scan('2030-01-09T18:19:01Z', 'Processed at the sorting center', 'in_transit', { provider_code: 'SORTED' }),
      scan('2030-01-09T18:19:00Z', 'Processed at the sorting center', 'in_transit', { provider_code: 'DEPARTED' }),
    ];
    const once = withoutRepeatedScans(result(events));
    expect(kept(once)).toEqual([
      `2030-01-10T04:56:22.214Z Processed at the sorting center`,
      `2030-01-10T04:54:00Z ${departed}`,
      `2030-01-09T18:19:00Z Processed at the sorting center`,
    ]);
    expect(once.events![2]).toEqual(events[7]);
    expect(withoutRepeatedScans(once)).toEqual(once);
    const tied = [scan('2030-01-10T10:00:00Z', 'Arrived at the hub', 'in_transit', { tie_order: 1, provider_code: 'B' }),
      scan('2030-01-10T10:00:00Z', 'Arrived at the hub', 'in_transit', { tie_order: 0, provider_code: 'A' })];
    expect(withoutRepeatedScans(result(tied)).events).toEqual([tied[1]]);
  });

  it('keeps a repeat after a scan of another stage, or later than ten minutes, or elsewhere', () => {
    const events = [
      scan('2030-01-10T10:20:00Z', 'Out for delivery', 'out_for_delivery'),
      scan('2030-01-10T10:10:00Z', 'Delivery attempted', 'failed_attempt'),
      scan('2030-01-10T10:00:00Z', 'Out for delivery', 'out_for_delivery'),
      scan('2030-01-09T10:10:01Z', 'Arrived at the hub'),
      scan('2030-01-09T10:00:00Z', 'Arrived at the hub'),
      scan('2030-01-08T10:01:00Z', 'Arrived at the hub', 'in_transit', { location: 'Second Town' }),
      scan('2030-01-08T10:00:00Z', 'Arrived at the hub', 'in_transit', { location: 'First Town' }),
      scan('2030-01-07T10:01:00Z', ''),
      scan('2030-01-07T10:00:00Z', ''),
    ];
    const answer = result(events);
    expect(withoutRepeatedScans(answer)).toBe(answer);
  });

  it('compares wording and place as written, and reads wall clocks in a history without instants', () => {
    const events: CarrierEvent[] = [
      { local_time: '2030-01-10T09:05:00', description: 'Delivery attempted:  recipient absent', location: 'SAMPLE HUB', stage: 'failed_attempt' },
      { local_time: '2030-01-10T09:04:30', description: 'Delivery attempted: recipient absent', location: 'Sample hub', stage: 'failed_attempt' },
      { local_time: '2030-01-10T09:04:00', description: 'Delivery attempted: recipient absent', location: 'Sample hub', stage: 'failed_attempt' },
      { time: '2030-01-10', description: 'Delivery attempted: recipient absent', location: 'Sample hub', stage: 'failed_attempt' },
    ];
    expect(withoutRepeatedScans(result(events)).events).toEqual([events[2], events[3]]);
  });

  it('reads one step worded with a closing full stop and without it once, and keeps another sentence', () => {
    const events = [
      scan('2030-01-10T10:00:30Z', 'Arrived at the hub.'), scan('2030-01-10T10:00:30Z', 'Arrived at the hub'),
      scan('2030-01-09T08:12:05Z', '快件已到达'), scan('2030-01-09T08:12:05Z', '快件已到达。'),
      scan('2030-01-08T07:00:10Z', 'Left the hub. Next stop: Sampleville'), scan('2030-01-08T07:00:10Z', 'Left the hub.'),
      scan('2030-01-07T07:00:10Z', '.'), scan('2030-01-07T07:00:10Z', '...'),
    ];
    expect(withoutRepeatedScans(result(events)).events).toEqual([events[0], events[2], events[4], events[5], events[6], events[7]]);
  });

  it("reads iMile's sentence under two headings once, and takes over the row stored under another", () => {
    const row = (heading: string, station = 'Sample Center', at = '2026-01-02T10:00:00Z') =>
      ({ time: at, stage: 'in_transit', description: `${heading}, Your order has been shipped from 【${station}】.` });
    expect(withoutRepeatedScans({ events: [row('Delivery'), row('In Transit')] }).events).toHaveLength(1);
    expect(withoutRepeatedScans({ events: [row('Delivery'), row('In Transit', 'Other Center')] }).events).toHaveLength(2);
    const scan = (description: string) => ({ stage: 'in_transit', description, location: '', providerCode: '' });
    for (const carrier of ['jrt', 'topyou', 'unknown']) {
      const matches = sameInstantIdentityPolicy(carrier, { supportsScanMatching: true })?.matches;
      expect(matches?.(scan(row('Delivery').description), scan(row('In Transit').description)), carrier).toBe(true);
      expect(matches?.(scan(row('Delivery').description), scan(row('In Transit', 'Other Center').description)), carrier).toBe(false);
      expect(matches?.(scan(row('Delivery').description), scan('Delivery, Your order has arrived at 【Sample Center】')), carrier).toBe(false);
    }
  });

  it("reads Hermes's sort at a hub, recorded in two sentences at one second, once", () => {
    const at = '2030-01-10T02:30:10Z', place = { location: 'LC, Sampleville, DE' };
    const pair = [scan(at, 'SHIPMENT PROCESSED', 'in_transit', place), scan(at, 'PROCESSED AT HUB', 'in_transit', { ...place, provider_code: 'HUB' })];
    const received = scan('2030-01-10T02:30:50Z', 'SHIPMENT RECEIVED', 'in_transit', place);
    for (const events of [pair, [...pair].reverse()]) {
      expect(withoutRepeatedScans(result(events), { distinguishCodes: true })).toMatchObject({ last_status_text: 'PROCESSED AT HUB',
        events: [{ description: 'PROCESSED AT HUB', provider_code: 'HUB' }] });
      expect(withoutRepeatedScans(result([received, ...events]))).toMatchObject({ last_status_text: 'SHIPMENT RECEIVED',
        events: [{ description: 'SHIPMENT RECEIVED' }, { description: 'PROCESSED AT HUB' }] });
    }
    // Another hub, another time, or the second sentence alone is a scan of its own.
    for (const other of [scan(at, 'Shipment processed', 'in_transit', { location: 'LC, Example Town, DE' }), scan('2030-01-10T02:40:10Z', 'Shipment processed', 'in_transit', place)]) {
      expect(withoutRepeatedScans(result([other, pair[1]!])).events).toHaveLength(2);
    }
    expect(withoutRepeatedScans(result([pair[0]!, received])).events).toHaveLength(2);
  });

  it("reads every adapter's and provider's answer so", async () => {
    const events = [scan('2030-01-10T10:02:00Z', 'Arrived at the hub'), scan('2030-01-10T10:00:00Z', 'Arrived at the hub')];
    const registry = { for: () => ({ steps: ['direct'], recordsSteps: true, track: async () => result(events) }) } as unknown as AdapterRegistry;
    const universal = {} as UniversalTracker;
    expect((await trackCarrier('dhl', { number: '00340434000000000001' }, { registry, universal })).events).toHaveLength(1);
    const browserLookup = vi.fn().mockResolvedValue(result(events));
    const tracker = new UniversalTracker({ providers: ['Ship24'], fetcher: vi.fn<typeof fetch>(), browserLookup });
    expect((await tracker.fetchSource('Ship24', 'ZZ12340678900')).events).toHaveLength(1);
  });
});

describe('withoutMinuteCopies', () => {
  // One answer's two networks: one dates a scan to the minute with its place, the other to the second.
  const minute = scan('2030-01-10T07:54:00Z', 'EN REPARTO. Su envío se encuentra en reparto.', 'out_for_delivery', { location: 'EXAMPLE TOWN' });
  const second = scan('2030-01-10T07:54:10Z', 'En reparto.  Su envío se encuentra en reparto.', 'out_for_delivery');

  it('keeps the copy to the second, with the place the copy to the minute gives', () => {
    const once = withoutMinuteCopies(result([second, minute]));
    expect(once.events).toEqual([{ ...second, location: 'EXAMPLE TOWN' }]);
    expect(withoutMinuteCopies(result([minute, second])).events).toEqual(once.events);
    expect(withoutMinuteCopies(once)).toBe(once);
    // The same place, or one that goes on after the other's parts; the copy to the second keeps its own.
    for (const [place, own] of [['Example Town, ST, Example Town ST 99999', 'Example Town, ST'], ['', ''], ['Hub', 'hub'], ['', 'Hub']]) {
      const copy = { ...second, location: own };
      expect(withoutMinuteCopies(result([copy, { ...minute, location: place }])).events, `${place}|${own}`).toEqual([copy]);
    }
    const local = { local_time: '2030-01-10T09:04:00', description: 'Delivered', stage: 'delivered' };
    const seconds = { ...local, local_time: '2030-01-10T09:04:41' };
    expect(withoutMinuteCopies(result([seconds, local])).events).toEqual([seconds]);
  });

  it('leaves scans of other words, stage, place, code or minute alone, and copies it cannot pair one to one', () => {
    for (const other of [
      { ...minute, description: 'Arrived at Facility' },
      { ...minute, stage: 'in_transit' },
      { ...minute, location: 'Example Townsend' },
      { ...minute, time: '2030-01-10T07:53:00Z' },
      { ...minute, time: '2030-01-10T07:54:00.001Z' },
      { ...minute, time: '2030-01-10T07:55:00Z' },
      { ...minute, provider_code: 'A' },
    ]) {
      const answer = result([{ ...second, location: 'Example Town', provider_code: 'B' }, other]);
      expect(withoutMinuteCopies(answer), JSON.stringify(other)).toBe(answer);
    }
    // Two places' scans in that minute and a copy that could be either's.
    const twice = result([second, minute, { ...minute, location: 'OTHER TOWN' }]);
    expect(withoutMinuteCopies(twice)).toBe(twice);
    const both = result([second, { ...second, time: '2030-01-10T07:54:20Z' }, minute]);
    expect(withoutMinuteCopies(both)).toBe(both);
    const day = result([{ local_time: '2030-01-10', description: 'Delivered', stage: 'delivered' }, scan('2030-01-10T00:00:00Z', 'Delivered', 'delivered')]);
    expect(withoutMinuteCopies(day)).toBe(day);
  });

  it("reads each provider's answer so, before a repeat keeps its first record", async () => {
    const browserLookup = vi.fn().mockResolvedValue(result([second, minute, scan('2030-01-10T07:50:00Z', 'Arrived at the delivery station')]));
    const tracker = new UniversalTracker({ providers: ['Ship24'], fetcher: vi.fn<typeof fetch>(), browserLookup });
    expect((await tracker.fetchSource('Ship24', 'ZZ12340678900')).events!.map((event) => `${event.time} ${event.location ?? ''}`))
      .toEqual(['2030-01-10T07:54:10Z EXAMPLE TOWN', '2030-01-10T07:50:00Z ']);
  });
});

describe('withoutPlacelessCopies', () => {
  it.each([
    ['CA, US', 'EXAMPLE CITY,CA,00000,US'],
    ['TX, US', 'SAMPLEVILLE,TX,US'],
    ['CN', 'Hangzhou'],
    ['China', 'Example Town, China'],
  ])('leaves out the copy at one instant that names only the region or country: %s beside %s', (wide, full) => {
    const [near, far] = [full, wide].map((location) => scan('2030-01-10T10:00:12Z', 'Parcel received by Transit Facility.', 'in_transit', { location }));
    expect(withoutPlacelessCopies(result([near!, far!])).events).toEqual([near]);
    expect(withoutPlacelessCopies(result([far!, near!])).events).toEqual([near]);
    const later = result([{ ...far!, time: '2030-01-10T10:00:13Z' }, near!]);
    expect(withoutPlacelessCopies(later)).toBe(later);
  });

  it.each([['CA, US', 'SAMPLEVILLE,TX,US'], ['CN', 'DE'], ['DE', 'Example Town, FR'], ['First Town', 'Second Town']])(
    'keeps scans at one instant at places neither of which holds the other: %s and %s', (one, other) => {
      const both = result([one, other].map((location) => scan('2030-01-10T10:00:12Z', 'In transit', 'in_transit', { location })));
      expect(withoutPlacelessCopies(both)).toBe(both);
    });

  const placed = scan('2030-01-10T10:05:30Z', 'Livraison effectuée', 'delivered', { location: 'EXAMPLE DEPOT', provider_code: 'D' });
  const bare = scan('2030-01-10T10:05:00Z', 'Livraison effectuée', 'delivered', { provider_code: 'D' });

  it('keeps the copy with the place, whichever comes first or is dated later', () => {
    expect(withoutPlacelessCopies(result([placed, bare])).events).toEqual([placed]);
    expect(withoutPlacelessCopies(result([bare, placed])).events).toEqual([placed]);
    const later = { ...bare, time: '2030-01-10T10:05:58Z', description: 'livraison  effectuée', location: ' - ' };
    const once = withoutPlacelessCopies(result([later, placed]));
    expect(once.events).toEqual([placed]);
    expect(withoutPlacelessCopies(once)).toBe(once);
    // The placed copy's remark in brackets is no other wording; one on the bare copy alone would be lost.
    const remark = { ...placed, description: 'Livraison effectuée (Colis remis contre signature)' };
    expect(withoutPlacelessCopies(result([remark, bare])).events).toEqual([remark]);
    const lost = result([placed, { ...bare, description: 'Livraison effectuée (Colis remis contre signature)' }]);
    expect(withoutPlacelessCopies(lost)).toBe(lost);
    // The code only the copy carries stays.
    const uncoded = { ...placed, provider_code: undefined };
    expect(withoutPlacelessCopies(result([uncoded, bare])).events).toEqual([{ ...uncoded, provider_code: 'D' }]);
    const local = { local_time: '2030-01-10T09:04:12', description: 'Delivered', stage: 'delivered' };
    expect(withoutPlacelessCopies(result([local, { ...local, location: 'Example Town' }])).events).toEqual([{ ...local, location: 'Example Town' }]);
  });

  it('ignores a carrier’s own codes, and keeps a provider’s apart', () => {
    const other = result([placed, { ...bare, provider_code: 'EMI' }]);
    expect(withoutPlacelessCopies(other).events).toEqual([placed]);
    expect(withoutPlacelessCopies(other, { distinguishCodes: true })).toBe(other);
  });

  it('keeps two rounds, two places, and every scan it cannot pair one to one', () => {
    const round = scan('2030-01-10T07:05:10Z', 'Out for delivery', 'out_for_delivery', { location: 'Example Depot' });
    for (const events of [
      // Another round, minutes or hours later.
      [{ ...round, time: '2030-01-10T14:05:10Z', location: undefined }, round],
      [{ ...round, time: '2030-01-10T07:06:00Z', location: undefined }, round],
      // Two offices in one minute, alone or beside a line that could be either's.
      [placed, { ...placed, location: 'OTHER DEPOT' }],
      [placed, bare, { ...placed, location: 'OTHER DEPOT' }],
      [placed, bare, { ...bare, time: '2030-01-10T10:05:20Z' }],
      // Other words or stage, no place on either, or a day alone.
      [placed, { ...bare, description: 'Colis remis' }],
      [{ ...placed, description: 'Livraison effectuée demain (sauf imprévu)' }, bare],
      [placed, { ...bare, stage: 'in_transit' }],
      [{ ...placed, location: undefined }, bare],
      [{ local_time: '2030-01-10', description: 'En tránsito', stage: 'in_transit', location: 'EXAMPLE TOWN' },
        { local_time: '2030-01-10', description: 'En tránsito', stage: 'in_transit' }],
    ] as CarrierEvent[][]) {
      const answer = result(events);
      expect(withoutPlacelessCopies(answer), JSON.stringify(events)).toBe(answer);
    }
  });

  it("reads every adapter's and provider's answer so", async () => {
    const events = [{ ...bare, time: '2030-01-10T10:05:41Z' }, placed];
    const registry = { for: () => ({ steps: ['direct'], recordsSteps: true, track: async () => result(events) }) } as unknown as AdapterRegistry;
    expect((await trackCarrier('chronopost', { number: 'XX000000000FR' }, { registry, universal: {} as UniversalTracker })).events?.map(({ location }) => location))
      .toEqual(['EXAMPLE DEPOT']);
    const browserLookup = vi.fn().mockResolvedValue(result(events));
    const tracker = new UniversalTracker({ providers: ['Ship24'], fetcher: vi.fn<typeof fetch>(), browserLookup });
    expect((await tracker.fetchSource('Ship24', 'ZZ12340678900')).events).toHaveLength(1);
  });
});

describe('a scan listed in short and long words', () => {
  const at = '2026-10-30T16:32:35+00:00';
  const bare = scan(at, 'Colis non livré', 'failed_attempt', { location: 'Example Depot', provider_code: 'N' });
  const reason = scan('2026-10-30T16:32:35Z', 'Colis non livré : client absent', 'failed_attempt', { location: ' example depot ', provider_code: 'N' });

  it('keeps the longer line at the same instant and place, wherever it stands', () => {
    expect(withoutShortenedScans([bare, reason], ' : ')).toEqual([reason]);
    expect(withoutShortenedScans([reason, bare], ' : ')).toEqual([reason]);
    const local = { local_time: '2026-10-30T16:32:35', description: 'Arrived at Facility', location: 'EXAMPLE TOWN, WA, US' };
    const long = { ...local, description: 'Arrived at Facility -> Your item arrived at our facility in EXAMPLE TOWN.' };
    expect(withoutShortenedScans([long, local], ' -> ')).toEqual([long]);
  });

  it('leaves separate scans alone', () => {
    for (const other of [
      { ...bare, time: '2026-10-30T16:32:36Z' },
      { ...bare, location: 'Other Depot' },
      { ...bare, provider_code: 'D' },
      { ...bare, description: 'Colis non livré, client absent' },
      { ...bare, description: 'Colis' },
    ]) expect(withoutShortenedScans([other, reason], ' : '), JSON.stringify(other)).toEqual([other, reason]);
    expect(withoutShortenedScans([bare, reason], ' -> ')).toEqual([bare, reason]);
    const unclocked = { description: 'Colis non livré' };
    expect(withoutShortenedScans([unclocked, { ...unclocked, description: 'Colis non livré : client absent' }], ' : ')).toHaveLength(2);
  });

  it('lets a source that codes each line by its own words keep the longer line under another code', () => {
    expect(withoutShortenedScans([{ ...bare, provider_code: 'D' }, reason], ' : ', { anyCode: true })).toEqual([reason]);
  });
});
