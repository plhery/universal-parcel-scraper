import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { TrackingContext } from '../../core/adapter/index.js';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { dpdParcelNumber } from '../../core/detection/dpd.js';
import { carrierTrackingNumber, formatTrackingNumber, parseTrackingInput } from '../../core/detection/index.js';
import { IndeterminateError, NotFoundError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { DPDTracker } from '../dpd/adapter.js';
import type { DpdGroupLookup } from '../dpd-ie/adapter.js';
import { adapter, trackAbroad } from './adapter.js';
import { DPD_DE_LANGUAGES, DPD_DE_SENTENCES, dpdDeEnglish, dpdDeSentence, dpdDeWorded } from './language.js';
import { DPD_DE_APP_API, sharedDpdAppService } from './service.js';

const NUMBER = '01000000000001';
const fixture = JSON.parse(readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8')) as Record<string, unknown>;
/** The guest tier alone; the app tier and their order are covered in app.test.ts. */
function tracking(fetcher: typeof fetch) {
  const tracker = new DPDTracker({ country: 'DE', fetcher });
  return { track: (input: { number: string; postcode?: string }, context?: TrackingContext) => tracker.fetch(input.number, input.postcode ?? '', context) };
}
function guest(reply: Response) {
  return vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ fid: 'synthetic-fid', authToken: { token: 'synthetic-installation', expiresIn: '604800s' } }))
    .mockResolvedValueOnce(Response.json({ entries: { basic_dpd_token: 'c3ludGhldGljOnRva2Vu' } }))
    .mockResolvedValueOnce(Response.json({ access_token: 'synthetic-access', expires_in: 3600 }))
    .mockResolvedValueOnce(reply);
}

describe('DPD Germany guest tracking', () => {
  it('selects Germany without changing parcel identity', async () => {
    const fetcher = guest(Response.json(fixture));
    const result = await tracking(fetcher).track({ number: NUMBER });
    expect(result).toMatchObject({ status: 'delivered', tracking_url: `https://tracking.dpd.de/status/en_US/parcel/${NUMBER}` });
    expect(result.events).toHaveLength(4);
    const url = new URL(String(fetcher.mock.calls[3]![0]));
    expect(url.searchParams.get('businessUnit')).toBe('DPD-DE');
    expect(url.searchParams.get('continueWithoutVerification')).toBe('true');
    // Without the postcode the reply names no recipient.
    expect(result).not.toHaveProperty('receiver_name');
    expect(result).not.toHaveProperty('receiver_address');
    expect(result.events?.[0]?.time).toBe('2026-07-16T10:12:00+02:00');
  });

  it('adds the address of the shop a parcel waits at to the name the guest API gives with the postcode', async () => {
    const fetcher = guest(Response.json({ ...fixture, status: { ...fixture.status as object, description: 'AVAILABLE_FOR_COLLECTION' }, parcelHistory: [],
      parcelShop: { name: 'Kiosk Muster' }, parcelEvents: [{ date: '2026-07-16', time: '10:12:00', city: 'Musterstadt', country: 'DE', pudoId: 'DE00001',
        pudoType: 100, eventType: 'DOMSDLO', translation: 'Your parcel is available at the retrieval point' }] }));
    const environment = { fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER };
    const shops = vi.spyOn(sharedDpdAppService(environment), 'parcelShop').mockResolvedValue({ name: 'KIOSK MUSTER', address: 'MUSTERSTRASSE 2\n00000 MUSTERSTADT' });
    await expect(adapter(environment).track({ number: NUMBER, postcode: '00000' }, { budgetMs: 15_000 }))
      .resolves.toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: 'Kiosk Muster\nMUSTERSTRASSE 2\n00000 MUSTERSTADT' });
    expect(shops).toHaveBeenCalledWith('DE00001', expect.anything());
  });

  it('names another country rather than letting a group-wide match establish Germany', async () => {
    const payload = structuredClone(fixture);
    (payload.status as Record<string, unknown>).countryCode = 'CH';
    const fetcher = guest(Response.json(payload));
    await expect(tracking(fetcher).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate', reason: 'other_country', country: 'CH' });
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it('rejects a mismatched parcel identity', async () => {
    const fetcher = guest(Response.json({ ...fixture, parcelNumber: '01000000000002' }));
    await expect(tracking(fetcher).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'schema' });
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it.each([
    { name: 'identity alone', payload: { parcelNumber: NUMBER }, kind: 'schema' },
    { name: 'empty history', payload: { ...fixture, parcelHistory: [] }, kind: 'indeterminate' },
    { name: 'missing history', payload: { ...fixture, parcelHistory: undefined }, kind: 'indeterminate' },
    { name: 'history object', payload: { ...fixture, parcelHistory: {} }, kind: 'schema' },
    { name: 'invalid history row', payload: { ...fixture, parcelHistory: [null] }, kind: 'schema' },
    { name: 'undated history row', payload: { ...fixture, parcelHistory: [{ description: 'PARCEL_HANDED' }] }, kind: 'schema' },
    { name: 'unworded history row', payload: { ...fixture, parcelHistory: [{ eventDateAndTime: '2026-07-15T10:00:00' }] }, kind: 'schema' },
    { name: 'invalid event date', payload: { ...fixture, parcelHistory: [{ description: 'PARCEL_HANDED', eventDateAndTime: '2026-02-30T10:00:00' }] }, kind: 'schema' },
  ])('rejects $name rather than manufacturing tracking success', async ({ payload, kind }) => {
    const fetcher = guest(Response.json(payload));
    await expect(tracking(fetcher).track({ number: NUMBER })).rejects.toMatchObject({ kind });
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it('accepts five-digit postcodes and rejects Swiss-sized inputs before requesting', async () => {
    const fetcher = guest(Response.json(fixture));
    await tracking(fetcher).track({ number: NUMBER, postcode: '00000' });
    expect(new URL(String(fetcher.mock.calls[3]![0])).searchParams.get('dataForVerification')).toBe('00000');
    const unused = vi.fn<typeof fetch>();
    await expect(tracking(unused).track({ number: NUMBER, postcode: '0000' })).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(unused).not.toHaveBeenCalled();
  });

  it('never enters the Swiss page when guest authentication fails', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 500 }));
    await expect(tracking(fetcher).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('passes cancellation to the guest protocol', async () => {
    const controller = new AbortController();
    let requestSignal: AbortSignal | null | undefined;
    const fetcher: typeof fetch = (_url, init) => new Promise((_resolve, reject) => {
      const signal = init?.signal;
      requestSignal = signal;
      signal?.addEventListener('abort', () => reject(signal.reason as Error), { once: true });
    });
    const result = tracking(fetcher).track({ number: NUMBER }, { signal: controller.signal, budgetMs: 1000 });
    await vi.waitFor(() => expect(requestSignal).toBeDefined());
    controller.abort(new Error('Cancelled'));
    await expect(result).rejects.toMatchObject({ kind: 'indeterminate' });
    expect(requestSignal?.aborted).toBe(true);
  });

  it('ends the guest request inside the caller budget', async () => {
    const fetcher: typeof fetch = (_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason as Error), { once: true });
    });
    await expect(tracking(fetcher).track({ number: NUMBER }, { budgetMs: 15 }))
      .rejects.toMatchObject({ kind: 'budget' });
  });
});

describe('DPD Germany recognition', () => {
  const recognize = (fetcher: typeof fetch) => adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER })
    .recognize!(NUMBER);
  const placed = (countryCode?: string) => {
    const payload = structuredClone(fixture);
    (payload.status as Record<string, unknown>).countryCode = countryCode;
    return Response.json(payload);
  };

  it('knows a parcel the guest API places in Germany, without the app service', async () => {
    const fetcher = guest(placed('DE'));
    await expect(recognize(fetcher)).resolves.toEqual({ known: true });
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(fetcher.mock.calls.some(([url]) => String(url) === DPD_DE_APP_API)).toBe(false);
    const url = new URL(String(fetcher.mock.calls[3]![0]));
    expect(url.searchParams.get('businessUnit')).toBe('DPD-DE');
    expect(url.searchParams.get('continueWithoutVerification')).toBe('true');
  });

  it.each(['CH', 'FR'])('does not take %s activity for DPD Germany', async (countryCode) => {
    await expect(recognize(guest(placed(countryCode)))).resolves.toEqual({ known: false });
  });

  it('leaves a reply without a country inconclusive and does not know a missing parcel', async () => {
    await expect(recognize(guest(placed(undefined)))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(recognize(guest(new Response('', { status: 404 })))).resolves.toEqual({ known: false });
  });
});

describe('DPD Germany tracking links', () => {
  it('reads a parcel link with or without the label\'s check character', () => {
    const check = [...'0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'].find(character => dpdParcelNumber(`${NUMBER}${character}`))!;
    for (const number of [NUMBER, `${NUMBER}${check}`]) {
      expect(parseTrackingInput(`https://tracking.dpd.de/status/de_DE/parcel/${number}`))
        .toMatchObject({ trackingNumber: number, carrier: 'dpd-de', confidence: 'high', source: 'link' });
    }
    expect(parseTrackingInput(`https://tracking.dpd.de/status/en_US/parcel/${NUMBER}${check}/`))
      .toMatchObject({ trackingNumber: `${NUMBER}${check}`, carrier: 'dpd-de', source: 'link' });
    expect(parseTrackingInput(`https://tracking.dpd.de/status/de_DE/parcel/${NUMBER}${check}${check}`).source).not.toBe('link');
  });

  it('reads the parcel number inside the shipment id an email\'s my.dpd.de link carries', () => {
    for (const link of [`https://my.dpd.de/redirect.aspx?action=1&parcelno=MPS${NUMBER}20261130&locale=de_DE&utm_source=email`,
      `https://my.dpd.de/redirect.aspx?parcelno=mps${NUMBER}20261130`, `https://my.dpd.de/redirect.aspx?action=1&parcelno=${NUMBER}`,
      `https://my.dpd.de/redirect.aspx?action=1&parcelno=B2C${NUMBER}20261210&locale=de_DE`,
      `https://my.dpd.de/redirect.aspx?action=1&parcelno=ABC${NUMBER}20261130&locale=de_DE`]) {
      expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: NUMBER, carrier: 'dpd-de', confidence: 'high', source: 'link' });
    }
    for (const value of [`MPS${NUMBER}2026113`, `MP${NUMBER}20261130`, `MPS${NUMBER}202611301`, `1BC${NUMBER}20261130`, `AB2${NUMBER}20261130`]) {
      expect(parseTrackingInput(`https://my.dpd.de/redirect.aspx?action=1&parcelno=${value}`).trackingNumber, value).toBe(value);
    }
  });

  it('keeps a shipment id typed by hand under the parcel number its link reads, and detects it whole', () => {
    const linked = parseTrackingInput(`https://my.dpd.de/redirect.aspx?action=1&parcelno=B2C${NUMBER}20261210`).trackingNumber;
    for (const typed of [`B2C${NUMBER}20261210`, `MPS${NUMBER}20261130`, `EXP${NUMBER}20260716`, `b2c${NUMBER}20261210`, ` mps ${NUMBER} 2026 11 30 `]) {
      expect(carrierTrackingNumber(typed, 'dpd-de'), typed).toBe(linked);
      expect(formatTrackingNumber(typed, 'dpd-de'), typed).toBe(NUMBER);
    }
    for (const carrier of ['unknown', 'dpd', 'dpd-fr', undefined]) {
      expect(carrierTrackingNumber(`b2c${NUMBER}20261210`, carrier), carrier).toBe(`B2C${NUMBER}20261210`);
    }
    for (const id of [`B2C${NUMBER}20261310`, `B2C${NUMBER}20260230`, `ABC${NUMBER}20261210`]) {
      expect(carrierTrackingNumber(id, 'dpd-de'), id).toBe(id);
    }
    expect(parseTrackingInput(`B2C${NUMBER}20261210`)).toMatchObject({ trackingNumber: `B2C${NUMBER}20261210`, candidates: ['dpd-de'] });
  });
});

describe('DPD Germany abroad', () => {
  const milestones = (stage: string, ...events: [string, string][]): CarrierResult => ({ status: stage === 'delivered' ? 'delivered' : 'in_transit',
    current_stage: stage, last_status_text: events[0]![0], last_update: events[0]![1], history_truncated: true,
    events: events.map(([description, time]) => ({ description, time, location: '' })) });
  // The group service's milestones, and a unit's scans of the same parcel.
  const group = milestones('delivered', ['Delivered', '2026-03-06T11:00:00+01:00'], ['Parcel handed to DPD', '2026-03-04T11:59:00+01:00']);
  const scans = milestones('delivered', ['Delivered', '2026-03-06T11:00:00+01:00'], ['Out for delivery', '2026-03-06T07:40:00+01:00'],
    ['At the delivery depot', '2026-03-06T05:10:00+01:00'], ['Parcel handed to DPD', '2026-03-04T11:59:00+01:00']);
  const outage = async (): Promise<never> => { throw new IndeterminateError('DPD', 'Sample outage'); };
  const missing = async (): Promise<never> => { throw new NotFoundError('DPD'); };

  it('asks the country\'s unit and the group service together, and keeps the unit\'s fuller history', async () => {
    const unit = vi.fn<DpdGroupLookup>(async () => scans);
    const other = vi.fn<DpdGroupLookup>(async () => scans);
    const shared = vi.fn<DpdGroupLookup>(async () => group);
    expect((await trackAbroad(shared, { AT: unit, PL: other })(NUMBER, 'AT', { budgetMs: 10_000 })).events).toEqual(scans.events);
    expect(unit).toHaveBeenCalledWith(NUMBER, { budgetMs: 10_000 });
    expect(shared).toHaveBeenCalledWith(NUMBER, { budgetMs: 10_000 });
    expect(other).not.toHaveBeenCalled();
  });

  it('keeps the group service\'s milestones when the unit has fewer, fails or there is none', async () => {
    const shared = async () => group;
    expect(await trackAbroad(shared, { AT: async () => group })(NUMBER, 'AT', {})).toBe(group);
    expect(await trackAbroad(shared, { AT: outage })(NUMBER, 'AT', {})).toBe(group);
    expect(await trackAbroad(shared, { AT: async () => scans })(NUMBER, 'CZ', {})).toBe(group);
    expect(await trackAbroad(outage, { AT: async () => scans })(NUMBER, 'AT', {})).toBe(scans);
  });

  it('keeps a unit\'s history behind the group\'s milestones, with the milestones after its newest scan', async () => {
    const behind = milestones('in_transit', ['At the hub', '2026-03-05T20:00:00+01:00'], ['In transit', '2026-03-05T08:00:00+01:00'],
      ['Parcel handed to DPD', '2026-03-04T11:59:00+01:00']);
    const shared = async () => group;
    const read = await trackAbroad(shared, { AT: async () => behind })(NUMBER, 'AT', {});
    expect(read.events?.map((event) => event.description)).toEqual(['Delivered', 'At the hub', 'In transit', 'Parcel handed to DPD']);
    expect(read).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update: '2026-03-06T11:00:00+01:00' });
    // A clock without an offset cannot be placed against the milestones.
    const wall = { ...behind, events: behind.events!.map((event, index) => index ? event : { ...event, time: '2026-03-05T20:00:00' }) };
    expect(await trackAbroad(shared, { AT: async () => wall })(NUMBER, 'AT', {})).toBe(group);
    // Nor do the milestones lend their newer scans to a unit that falls short with them, or names another carrier.
    const short = milestones('in_transit', ['At the hub', '2026-03-05T20:00:00+01:00']);
    expect(await trackAbroad(shared, { AT: async () => short })(NUMBER, 'AT', {})).toBe(group);
    expect(await trackAbroad(shared, { AT: async () => ({ ...behind, discovered_carrier: 'gls' }) })(NUMBER, 'AT', {})).toBe(group);
  });

  it('keeps the delivery unit the group names beside its milestones alone, and drops it once the unit reads the parcel', async () => {
    const handed = { ...group, delivery_carrier: 'dpd-fr' };
    const shared = async () => handed;
    expect(await trackAbroad(shared, { FR: outage })(NUMBER, 'FR', {})).toMatchObject({ delivery_carrier: 'dpd-fr', history_truncated: true });
    expect(await trackAbroad(shared, { FR: async () => group })(NUMBER, 'FR', {})).toBe(handed);
    const read = await trackAbroad(shared, { FR: async () => scans })(NUMBER, 'FR', {});
    expect(read.events).toEqual(scans.events);
    expect(read).not.toHaveProperty('delivery_carrier');
    // A partner the unit names itself stays.
    const partner = { ...scans, delivery_carrier: 'chronopost' };
    expect(await trackAbroad(shared, { FR: async () => partner })(NUMBER, 'FR', {})).toMatchObject({ delivery_carrier: 'chronopost' });
  });

  it('stays inconclusive when neither finds the parcel the German tiers place abroad', async () => {
    await expect(trackAbroad(missing, { AT: missing })(NUMBER, 'AT', {})).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(trackAbroad(missing, {})(NUMBER, 'CZ', {})).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(trackAbroad(missing, { AT: outage })(NUMBER, 'AT', {})).rejects.toMatchObject({ message: 'Sample outage' });
  });

  it("keeps the German tiers' reply when neither holds the parcel, and not when one fails", async () => {
    expect(await trackAbroad(missing, {})(NUMBER, 'DK', {}, group)).toBe(group);
    expect(await trackAbroad(missing, { AT: missing })(NUMBER, 'AT', {}, group)).toBe(group);
    expect(await trackAbroad(missing, { AT: async () => scans })(NUMBER, 'AT', {}, group)).toBe(scans);
    await expect(trackAbroad(outage, {})(NUMBER, 'DK', {}, group)).rejects.toMatchObject({ message: 'Sample outage' });
    await expect(trackAbroad(missing, { AT: outage })(NUMBER, 'AT', {}, group)).rejects.toMatchObject({ message: 'Sample outage' });
  });
});

describe('DPD Germany scan identity', () => {
  const policy = sameInstantIdentityPolicy('dpd-de', { supportsScanMatching: true })!;
  const matches = policy.matches!;
  const app = { stage: 'in_transit', description: 'At parcel delivery centre.', location: 'Musterstadt, DE', providerCode: '' };
  const guest = { stage: 'in_transit', description: 'At delivery center', location: '', providerCode: 'AT_DELIVERY_CENTER' };

  it('lets a scan from one service take over the other service\'s row for it, less than a minute away', () => {
    expect(policy).toMatchObject({ storedSources: ['dpd-de'], requireProviderCode: false, matchEachScan: true, matchWithinMinute: true,
      matchWallClock: true });
    expect(matches(guest, app)).toBe(true);
    expect(matches(app, guest)).toBe(true);
    expect(matches({ ...guest, location: 'MUSTERSTADT, DE' }, app)).toBe(true);
    expect(matches(
      { stage: 'ready_for_pickup', description: 'Ready for collection', location: '', providerCode: 'AVAILABLE_FOR_COLLECTION' },
      { stage: 'ready_for_pickup', description: 'Delivered by driver to DPD Pickup parcelshop/ station.', location: 'Musterstadt, DE', providerCode: '' },
    )).toBe(true);
  });

  it("lets DPD Austria's scan, read abroad, take over the guest API's or the app's row for it", () => {
    // The guest API dated a hub scan to the second with no place; DPD Austria the same scan to the minute, placed.
    const austria = { stage: 'in_transit', description: 'Parcel on the way', location: 'Musterstadt, DE', providerCode: 'ON_THE_WAY' };
    const onItsWay = { stage: 'in_transit', description: 'Your parcel is on its way', location: '', providerCode: 'IN_TRANSIT' };
    expect(matches(austria, onItsWay)).toBe(true);
    expect(matches(onItsWay, austria)).toBe(true);
    expect(matches(austria, { ...app, description: 'In transit.' })).toBe(true);
    // A code both name stays the guest API's; DPD Austria's own scans and other stages stay apart.
    expect(matches({ ...austria, stage: 'delivered', providerCode: 'DELIVERED' }, { ...onItsWay, stage: 'delivered', providerCode: 'DELIVERED' })).toBe(false);
    expect(matches(austria, { ...austria, providerCode: 'IN_DEPOT' })).toBe(false);
    expect(matches({ ...austria, stage: 'out_for_delivery', providerCode: 'IN_DELIVERY' }, onItsWay)).toBe(false);
  });

  it("matches the guest API's hand-over with the app's first depot scan, which it stages apart", () => {
    const depot = { ...app, description: 'In transit.' };
    const handed = { stage: 'accepted', description: 'Parcel handed to DPD', location: '', providerCode: 'PARCEL_HANDED' };
    expect(matches(handed, depot)).toBe(true);
    expect(matches(depot, handed)).toBe(true);
    expect(matches({ ...handed, stage: 'in_transit' }, depot)).toBe(true);
    // Other scans keep their stage, and the hand-over its place.
    expect(matches({ ...guest, stage: 'accepted' }, depot)).toBe(false);
    expect(matches(handed, app)).toBe(false);
    expect(matches({ ...handed, location: 'Andere Stadt, DE' }, depot)).toBe(false);
  });

  it("matches the app's first depot scan, read as accepted, with the guest API's hand-over and DPD Austria's copy", () => {
    const depot = { ...app, description: 'In transit.', stage: 'accepted' };
    const handed = { stage: 'accepted', description: 'Parcel handed to DPD', location: '', providerCode: 'PARCEL_HANDED' };
    const austria = { stage: 'in_transit', description: 'Parcel on the way', location: 'Musterstadt, DE', providerCode: 'ON_THE_WAY' };
    for (const other of [handed, austria]) {
      expect(matches(other, depot)).toBe(true);
      expect(matches(depot, other)).toBe(true);
    }
    // The guest API's other scans keep their stage.
    expect(matches({ ...guest, providerCode: 'IN_TRANSIT', description: 'Your parcel is on its way' }, depot)).toBe(false);
    expect(matches(austria, { ...depot, description: 'At parcel delivery centre.' })).toBe(false);
  });

  it("matches the guest API's verified scan with its unverified milestone for it, whatever stage each reads", () => {
    const depot = { stage: 'in_transit', description: 'Your parcel arrived at our depot', location: 'Musterstadt, DE', providerCode: 'ORI' };
    const handed = { stage: 'accepted', description: 'Parcel handed to DPD', location: '', providerCode: 'PARCEL_HANDED' };
    const delivery = { stage: 'in_transit', description: 'Your parcel arrived at our delivery depot', location: 'Musterstadt, DE', providerCode: 'DLI' };
    const created = { stage: 'registered', description: 'Order created', location: '', providerCode: 'ORDER_CREATED' };
    const exchange = { stage: 'registered', description: 'We are exchanging data internally', location: 'Musterstadt, DE', providerCode: 'ENA' };
    for (const [scan, milestone] of [[depot, handed], [{ ...depot, stage: 'accepted' }, handed], [delivery, guest], [exchange, created]] as const) {
      expect(matches(scan, milestone)).toBe(true);
      expect(matches(milestone, scan)).toBe(true);
    }
    // Another milestone at the scan's stage is another scan.
    expect(matches(delivery, { ...guest, providerCode: 'IN_TRANSIT', description: 'Your parcel is on its way' })).toBe(false);
    expect(matches(depot, { ...handed, location: 'Andere Stadt, DE' })).toBe(false);
  });

  it("lets a unit's copy abroad, such as Chronopost's, take over DPD's row for the scan, in its own words and places", () => {
    const sorted = { stage: 'in_transit', description: "Tri effectué dans l'agence de distribution", location: 'SAMPLE CITY CHRONOPOST', providerCode: 'SD' };
    const handed = { stage: 'accepted', description: 'Parcel handed to DPD', location: '', providerCode: 'PARCEL_HANDED' };
    const entered = { stage: 'in_transit', description: "Entrée dans l'agence", location: 'Musterstadt - DE (depot 0100)', providerCode: 'T' };
    const dropped = { stage: 'accepted', description: "Colis déposé par l'expéditeur", location: 'Musterstadt - DE (depot 0100)', providerCode: 'DB' };
    const collected = { stage: 'accepted', description: 'Colis remis par le relais Pickup au chauffeur', location: 'SAMPLE TOWN - CHRONOPOST', providerCode: 'TT' };
    const driver = { stage: 'in_transit', description: 'Your parcel has been collected by the driver from the retrieval point', location: 'Sample Town, FR', providerCode: 'DODEH' };
    const shop = { stage: 'accepted', description: 'Parcel handed to Pickup parcelshop by consignor.', location: 'Musterstadt, DE', providerCode: '' };
    // The milestone, at its stage or in the hand-over; DPD's verified scan, placed its own way; the app's scan at the depot.
    for (const [copy, own] of [[sorted, guest], [entered, handed], [dropped, handed], [collected, driver], [dropped, shop]] as const) {
      expect(matches(copy, own)).toBe(true);
      expect(matches(own, copy)).toBe(true);
    }
    // Other stages, the unit's own scans, DPD Austria's, and the app's scan at another place stay apart.
    expect(matches(sorted, { ...guest, stage: 'out_for_delivery', providerCode: 'PARCEL_OUT_FOR_DELIVERY', description: 'Parcel out for delivery' })).toBe(false);
    expect(matches({ ...sorted, stage: 'delivered', providerCode: 'D', description: 'Livraison effectuée' }, guest)).toBe(false);
    expect(matches(sorted, { ...sorted, providerCode: 'TS', description: 'Colis en transit' })).toBe(false);
    expect(matches(sorted, { stage: 'in_transit', description: 'Parcel on the way', location: '', providerCode: 'ON_THE_WAY' })).toBe(false);
    expect(matches(dropped, { ...shop, location: 'Andere Stadt, DE' })).toBe(false);
  });

  it('keeps scans of one service, of other stages or of other places apart', () => {
    expect(matches(guest, { ...guest, description: 'Your parcel arrived at our depot', providerCode: 'ORI' })).toBe(false);
    expect(matches(app, { ...app, description: 'In transit.' })).toBe(false);
    expect(matches({ ...guest, stage: 'out_for_delivery' }, app)).toBe(false);
    expect(matches({ ...guest, stage: '' }, { ...app, stage: '' })).toBe(false);
    expect(matches({ ...guest, location: 'Andere Stadt, DE' }, app)).toBe(false);
  });
});

describe('DPD Germany in the reader’s language', () => {
  const policy = sameInstantIdentityPolicy('dpd-de', { supportsScanMatching: true })!;
  const matches = policy.matches!;
  const CLOCKS = { from: '8:10 AM', to: '1:20 PM' };
  const english = (sentence: string) => sentence.replace(/\{(\w+)\}/g, (_, slot: 'from' | 'to') => CLOCKS[slot]);

  it('asks in English and words the scans for a German reader, the latest status with them', async () => {
    const result = await adapter({ fetcher: guest(Response.json(fixture)), trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER })
      .track({ number: NUMBER, postcode: '12345', language: 'de-DE' });
    expect(result.events?.map((event) => event.description)).toContain('Paket an DPD übergeben');
    expect(result.events?.map((event) => event.description)).toContain('Delivered');
    const scans: CarrierResult = {
      status: 'in_transit', tracking_number: NUMBER, carrier: 'dpd-de', last_status_text: 'Out for delivery.',
      events: [
        { time: '2026-09-21T07:07:00+02:00', description: 'Out for delivery.', location: 'Musterstadt, DE', stage: 'out_for_delivery' },
        { time: '2026-09-19T03:49:00+02:00', description: 'At parcel delivery centre. (Return to sender)', location: 'Musterstadt, DE', stage: 'exception' },
        { time: '2026-09-18T12:00:00+02:00', description: 'We informed you via email that your parcel will be delivered between 8:10 AM and 1:20 PM', location: '', provider_code: 'MSDLO' },
        { time: '2026-09-17T19:58:00+02:00', description: 'Your parcel is out for delivery', location: '', provider_code: 'DLO', stage: 'out_for_delivery' },
        { time: '2026-09-17T19:00:00+02:00', description: 'Goods issue at sender.', location: '', stage: 'registered' },
      ],
    };
    const german = dpdDeWorded(scans, 'de');
    expect(german.last_status_text).toBe('In Zustellung.');
    expect(german.events?.map((event) => event.description)).toEqual([
      'In Zustellung.',
      'Im Paketzustellzentrum. (Retoure an Versender)',
      'Wir informierten Sie per E-Mail dass Ihr Paket zugestellt wird zwischen 08:10 und 13:20',
      'Ihr Paket ist unterwegs',
      'Goods issue at sender.',
    ]);
    // The app has no French: a French reader reads the guest API's scans in French and the app's in English.
    expect(dpdDeWorded(scans, 'fr').events?.map((event) => event.description)).toEqual([
      'Out for delivery.',
      'At parcel delivery centre. (Return to sender)',
      'Nous vous avons informé par courriel que votre colis sera livré entre 08:10 et 13:20',
      'Votre colis est en route',
      'Goods issue at sender.',
    ]);
    expect(dpdDeWorded(scans, 'en')).toBe(scans);
  });

  it('keeps the stage the English gives a scan the map leaves to its wording', () => {
    const scans: CarrierResult = {
      status: 'in_transit', tracking_number: NUMBER, carrier: 'dpd-de', current_stage: 'in_transit',
      events: [
        { time: '2026-09-18T13:26:00+02:00', description: 'Your parcel is on its way', location: 'Musterstadt, DE', provider_code: 'SPL' },
        { time: '2026-09-18T12:00:00+02:00', description: 'We are exchanging data internally', location: '', provider_code: 'ENA', stage: 'in_transit', stage_source: 'none' },
        { time: '2026-09-18T10:36:00+02:00', description: 'Your parcel is on its way', location: 'Musterstadt, DE', provider_code: 'SPL' },
        { time: '2026-09-18T01:07:00+02:00', description: 'Your parcel arrived at our depot', location: 'Musterstadt, DE', provider_code: 'ORI' },
      ],
    };
    expect(dpdDeWorded(scans, 'de').events?.map((event) => [event.description, event.stage, event.stage_source])).toEqual([
      ['Ihr Paket wird für die Lieferung vorbereitet', undefined, undefined],
      ['Wir haben Ihre Daten integriert', 'in_transit', 'none'],
      ['Ihr Paket wird für die Lieferung vorbereitet', 'in_transit', 'wording:language'],
      ['Ihr Paket ist in unserem Netzwerk angekommen', 'in_transit', 'wording:language'],
    ]);
  });

  it('words a scan only under its own code, and the same sentence under another code by that code', () => {
    expect(dpdDeSentence('IN_TRANSIT', 'Your parcel is on its way', 'de')).toBe('Your parcel is on its way');
    expect(dpdDeSentence('SPL', 'Your parcel is on its way', 'de')).toBe('Ihr Paket wird für die Lieferung vorbereitet');
    expect(dpdDeSentence(null, 'Your parcel is out for delivery', 'de')).toBe('Your parcel is out for delivery');
    expect(dpdDeSentence('DODEI', 'Your parcel is available at the retrieval point', 'de')).toBe('Ihr Paket ist am Abholort eingetroffen');
    expect(dpdDeSentence('DOMSDLO', 'Your parcel is available at the retrieval point', 'de')).toBe('Ihr Paket befindet sich am Abholort');
    expect(dpdDeSentence('MSDLO', 'We informed you via email that your parcel will be delivered between 12:05 AM and 1:15 PM', 'de'))
      .toBe('Wir informierten Sie per E-Mail dass Ihr Paket zugestellt wird zwischen 00:05 und 13:15');
    expect(dpdDeEnglish('MSDLO', 'Wir informierten Sie per E-Mail dass Ihr Paket zugestellt wird zwischen 00:05 und 13:15'))
      .toBe('We informed you via email that your parcel will be delivered between 12:05 AM and 1:15 PM');
    expect(dpdDeSentence('MSDLO', 'We informed you via email that your parcel will be delivered by 6:50 PM', 'fr'))
      .toBe('We informed you via email that your parcel will be delivered by 6:50 PM');
    expect(dpdDeEnglish(null, 'Erfolgreich zugestellt. (Retoure an Versender)')).toBe('Delivered. (Return to sender)');
    expect(statusMapAnswer({ carrier: 'dpd-de', providerCode: null, description: 'Erfolgreich zugestellt. (Retoure an Versender)' }))
      .toEqual({ kind: 'mapped', stage: 'returned' });
  });

  it('reads every sentence back to its English, as the status map does, and words no two sentences of one code alike', () => {
    for (const sentence of DPD_DE_SENTENCES) {
      const code = sentence.code ?? null;
      const answer = statusMapAnswer({ carrier: 'dpd-de', providerCode: code, description: english(sentence.en) });
      expect(answer.kind, sentence.en).not.toBe('unknown');
      for (const language of DPD_DE_LANGUAGES) {
        if (!sentence[language]) continue;
        const worded = dpdDeSentence(code, english(sentence.en), language);
        expect(worded, `${language}: ${sentence.en}`).not.toBe(english(sentence.en));
        expect(dpdDeEnglish(code, worded), `${language}: ${sentence.en}`).toBe(english(sentence.en));
        expect(statusMapAnswer({ carrier: 'dpd-de', providerCode: code, description: worded }), `${language}: ${sentence.en}`).toEqual(answer);
      }
    }
    for (const language of DPD_DE_LANGUAGES) {
      const keys = DPD_DE_SENTENCES.filter((sentence) => sentence[language]).map((sentence) => `${sentence.code ?? ''} ${sentence[language]!.toLowerCase()}`);
      expect(new Set(keys).size, language).toBe(keys.length);
    }
  });

  it('keeps one scan worded in two languages as one row, and its hand-over with the guest API', () => {
    const depot = { stage: 'accepted', description: 'In transit.', location: 'Musterstadt, DE', providerCode: '' };
    const german = { ...depot, description: 'Paket unterwegs.' };
    expect(matches(german, depot)).toBe(true);
    expect(matches(depot, german)).toBe(true);
    const out = { stage: 'out_for_delivery', description: 'Your parcel is out for delivery', location: 'Musterstadt, DE', providerCode: 'DLO' };
    expect(matches({ ...out, description: 'Votre colis est en route' }, { ...out, description: 'Ihr Paket ist unterwegs' })).toBe(true);
    expect(matches({ ...out, description: 'Ihr Paket ist unterwegs' }, out)).toBe(true);
    // The same words under another code, at another place or of another scan stay apart.
    expect(matches({ ...out, description: 'Ihr Paket ist unterwegs', providerCode: 'DLS', stage: 'in_transit' }, out)).toBe(false);
    expect(matches({ ...out, description: 'Ihr Paket ist unterwegs', location: 'Andere Stadt, DE' }, out)).toBe(false);
    expect(matches({ ...german, description: 'Im Paketzustellzentrum.' }, depot)).toBe(false);
    const handed = { stage: 'accepted', description: 'Paket an DPD übergeben', location: '', providerCode: 'PARCEL_HANDED' };
    expect(matches(handed, german)).toBe(true);
    expect(matches(german, { ...handed, description: 'Parcel handed to DPD' })).toBe(true);
  });
});
