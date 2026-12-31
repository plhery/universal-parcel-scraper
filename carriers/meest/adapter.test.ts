import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, MEEST_DETAILS, MEEST_LOOKUP, MEEST_PAGE, meestLookupUrl, meestPageSalt, MeestTracker } from './adapter.js';
import { parseMeest, withMeestDetails } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const TRANSIT = 'ZZ1234567AB00010G';
const PARTNER = 'ZZ7654321CD00020G';
const DOMESTIC = 'ZZ123456789US';
const REFERENCE = '9900000001';
const UNKNOWN = 'ZZ0000000ZZ00000G';
const SALT = '0123456789abcdef0123456789abcdef';
const NEW_SALT = 'fedcba9876543210fedcba9876543210';
const text = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const xml = (name: string) => text(`${name}.xml`);
const page = (salt = SALT) => new Response(text('page.html').replace(SALT, salt), { headers: { 'Content-Type': 'text/html; charset=UTF-8' } });
const reply = (name: string) => new Response(xml(name), { headers: { 'Content-Type': 'text/xml; charset=UTF-8' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The id of domestic.xml's parcel, and its details as the page's second request brings them.
const SHIPMENT = '0x0a1b2c3d4e5f60718293a4b5c6d7e8f9';
const details = (changes: Record<string, unknown> = {}) => ({ barcode: 'ZZ987654321UA', parcel: DOMESTIC, address: '', branch_close_date: '', service: '',
  payer: '', needsPayment: false, pay_cod: 0, pay_delivery: 0, condition: '', storage: '', service_id: 0, branch_id: '0x', branch_work_time: '', pdd: '', pdd_new: '',
  return: false, s_name: 'Приватна особа', s_country: 'USA', s_city: 'Synthetic City', r_name: 'Invented Recipient', r_phone: '********0000', r_country: 'UKRAINE',
  r_city: 'Житомир', l: 0, w: 0, h: 0, quantity: 0, weight: 0.73, check_phone: -1, b_type: 0, b_first: '', b_second: '', b_addit: '', ...changes });
/** A transport that serves the tracking page, then the given lookup replies in turn. */
const site = (...answers: (() => Response)[]) => vi.fn<typeof fetch>(async input => {
  if (String(input) === MEEST_PAGE) return page();
  const next = answers.length > 1 ? answers.shift()! : answers[0]!;
  return next();
});
const urls = (fetcher: ReturnType<typeof vi.fn<typeof fetch>>) => fetcher.mock.calls.map(([url]) => String(url));
const lookup = (number: string, salt = SALT) => meestLookupUrl(number, salt);

afterEach(() => vi.restoreAllMocks());

describe('Meest HTTP adapter', () => {
  it("takes the salt from the tracker's page, then signs the lookup for the whole number with it", async () => {
    expect(meestPageSalt(text('page.html'))).toBe(SALT);
    expect(lookup(TRANSIT)).toBe(`${MEEST_LOOKUP}?what=tracking&test&number=${TRANSIT}&lang=uk&ext_track=&chk=507c9844686a21b788516c8267842781`);
    const fetcher = site(() => reply('transit'));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new MeestTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' zz-1234567.ab 00010g ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ status: 'in_transit' });
    expect(urls(fetcher)).toEqual([MEEST_PAGE, lookup(TRANSIT)]);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ signal: expect.any(AbortSignal), redirect: 'error',
      headers: { Accept: 'text/html', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(fetcher.mock.calls[1]![1]).toMatchObject({ method: 'POST', signal: expect.any(AbortSignal), redirect: 'error',
      headers: { Accept: 'application/xml, text/xml', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(fetcher.mock.calls[1]![1]!.body ?? null).toBeNull();
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'meest', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('reuses the salt for an hour, then loads the page again', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_900_000_000_000);
    const fetcher = site(() => reply('transit'));
    const tracker = new MeestTracker({ fetcher });
    await tracker.fetch(TRANSIT);
    await tracker.fetch(TRANSIT);
    expect(urls(fetcher).filter(url => url === MEEST_PAGE)).toHaveLength(1);
    now.mockReturnValue(1_900_000_000_000 + 60 * 60_000);
    await tracker.fetch(TRANSIT);
    expect(urls(fetcher)).toEqual([MEEST_PAGE, lookup(TRANSIT), lookup(TRANSIT), MEEST_PAGE, lookup(TRANSIT)]);
  });

  it('refreshes a kept salt the lookup refuses, once', async () => {
    const salts = [SALT, NEW_SALT];
    let valid = SALT;
    const fetcher = vi.fn<typeof fetch>(async input => {
      if (String(input) === MEEST_PAGE) return page(salts.shift() ?? 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
      return String(input) === lookup(TRANSIT, valid) ? reply('transit') : new Response('', { status: 400 });
    });
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const tracker = new MeestTracker({ fetcher, recorder });
    await expect(tracker.fetch(TRANSIT)).resolves.toMatchObject({ status: 'in_transit' });
    valid = NEW_SALT;
    fetcher.mockClear();
    await expect(tracker.fetch(TRANSIT)).resolves.toMatchObject({ status: 'in_transit' });
    expect(urls(fetcher)).toEqual([lookup(TRANSIT, SALT), MEEST_PAGE, lookup(TRANSIT, NEW_SALT)]);
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ step: 'refresh', outcome: 'ok', fallbackFrom: 'direct',
      fallbackReason: 'indeterminate' }));
    // A fresh salt the lookup refuses is no expiry: the page or the check changed.
    valid = 'none';
    fetcher.mockClear();
    await expect(tracker.fetch(TRANSIT)).rejects.toMatchObject({ kind: 'transport' });
    expect(urls(fetcher)).toHaveLength(3);
    fetcher.mockClear();
    await expect(tracker.fetch(TRANSIT)).rejects.toMatchObject({ kind: 'transport' });
    expect(urls(fetcher)).toHaveLength(2);
  });

  it('reads a consolidation in transit newest first, without the hidden registration or a repeated scan', () => {
    const result = parseMeest(xml('transit'), TRANSIT);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'Arrival at transit office of exchange', last_update: null, last_update_local: '2026-01-10T19:27:14',
      expected_delivery: null });
    expect(result.destination_country).toBeUndefined();
    expect(result.delivery_carrier).toBeUndefined();
    expect(result.events).toEqual([
      { local_time: '2026-01-10T19:27:14', description: 'Arrival at transit office of exchange', location: 'Amsterdam, NETHERLANDS',
        provider_code: '404', stage: 'in_transit', stage_source: 'carrier_map' },
      // The page shows a midnight clock as a day.
      { local_time: '2026-01-10', description: 'Departure from international sorting center', location: 'Hong Kong, CHINA',
        provider_code: '405', stage: 'in_transit', stage_source: 'carrier_map' },
      { local_time: '2026-01-08T15:02:36', description: 'Departure from outward office of exchange', location: 'Guangzhou, CHINA',
        provider_code: '303', stage: 'in_transit', stage_source: 'carrier_map' },
      { local_time: '2026-01-08T14:44:52', description: 'REGISTER COLLECTED', location: 'Guangzhou, CHINA',
        provider_code: '203', stage: 'in_transit', stage_source: 'carrier_map' },
      { local_time: '2026-01-08T08:16:05', description: 'Arrival at outward office of exchange', location: 'Guangzhou, CHINA',
        provider_code: '202', stage: 'in_transit', stage_source: 'carrier_map' },
      { local_time: '2026-01-05T04:12:48', description: 'Parcel/shipment registered (Посилка знаходиться на складі комплектації)', location: 'Guangzhou, CHINA',
        provider_code: '101', stage: 'accepted', stage_source: 'carrier_map' },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/Registered|MCHINA/);
  });

  it("keeps the reply's later row first on equal clocks, and its Ukrainian wording when English is missing", () => {
    const tied = xml('transit').replace('2026-01-08 08:16:05', '2026-01-08 14:44:52')
      .replace('<ActionMessages_EN>REGISTER COLLECTED</ActionMessages_EN>', '<ActionMessages_EN></ActionMessages_EN>')
      .replace('<ActionMessages>REGISTER COLLECTED</ActionMessages>', '<ActionMessages>Реєстр зібрано</ActionMessages>');
    expect(parseMeest(tied, TRANSIT).events!.slice(3, 5).map(event => [event.local_time, event.provider_code, event.description])).toEqual([
      ['2026-01-08T14:44:52', '203', 'Реєстр зібрано'],
      ['2026-01-08T14:44:52', '202', 'Arrival at outward office of exchange'],
    ]);
  });

  it('keeps a parcel on its way back an exception until its sender has it', () => {
    const code = (row: string, from: string, to: string) => row.replaceAll(`<StatusCode>${from}</StatusCode>`, `<StatusCode>${to}</StatusCode>`);
    const under = code(xml('transit'), '203', '1521');
    expect(parseMeest(under, TRANSIT)).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(parseMeest(under, TRANSIT).events!.map(event => [event.provider_code, event.stage, event.provider_leg])).toEqual([
      ['404', 'exception', 'return'], ['405', 'exception', 'return'], ['303', 'exception', 'return'], ['1521', 'exception', 'return'],
      ['202', 'in_transit', undefined], ['101', 'accepted', undefined],
    ]);
    expect(parseMeest(code(under, '404', '1825'), TRANSIT)).toMatchObject({ status: 'exception', current_stage: 'returned' });
  });

  it("names the final-mile partner a partner feed hands the parcel to, with that partner's number", () => {
    const result = parseMeest(xml('partner'), PARTNER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Parcel is DELIVERED',
      last_update_local: '2026-02-10T16:22:58', destination_country: 'GR', delivery_carrier: 'box-now',
      delivery_tracking_number: REFERENCE });
    expect(result.events!.map(event => [event.local_time ?? event.time, event.provider_code, event.stage, event.location])).toEqual([
      ['2026-02-10T16:22:58', '1622', 'delivered', 'GR'],
      ['2026-02-09T18:03:16', '1200', 'ready_for_pickup', 'GR'],
      ['2026-02-09T13:27:45', '505', 'in_transit', 'GR'],
      ['2026-02-07T09:12:00', '2220', 'in_transit', 'NL'],
      ['2026-02-07T08:46:00', '2000', 'customs', 'NL'],
      ['2026-02-07T08:31:00', '404', 'in_transit', 'NL'],
      ['2026-02-06T10:15:09', '100', 'registered', 'GR'],
      // The Chinese consolidation's registration naming only the country comes on UTC's clock.
      ['2026-02-06T10:14:22Z', '100', 'registered', 'CN'],
      ['2026-02-04T15:49:03', '303', 'in_transit', 'Guangzhou, CHINA'],
      ['2026-02-04T07:21:40', '202', 'in_transit', 'Guangzhou, CHINA'],
      ['2026-02-02T06:58:11', '101', 'accepted', 'Guangzhou, CHINA'],
    ]);
    expect(result.events![7]).toMatchObject({ time: '2026-02-06T10:14:22Z', time_zone: 'UTC', time_zone_basis: 'carrier' });
    expect(result.events![7]!.local_time).toBeUndefined();
    expect(result.events!.filter(event => event.time)).toHaveLength(1);
    // A note without a barcode names the partner, with the number its row carries.
    const announced = xml('partner').replace(/Arrival to local HUB\. Delivery by BOXNOW with barcode \d+/, 'Arrival to local HUB');
    expect(parseMeest(announced, PARTNER)).toMatchObject({ delivery_carrier: 'box-now', delivery_tracking_number: REFERENCE });
    // A partner the catalog cannot place, or a destination the rows disagree on, is left out.
    const unplaced = parseMeest(xml('partner').replaceAll('BOXNOW', 'Synthetic Lockers').replaceAll('Box Now', 'Synthetic Lockers')
      .replace('<CountryDel>GR</CountryDel>', '<CountryDel>RO</CountryDel>'), PARTNER);
    expect(unplaced.delivery_carrier).toBeUndefined();
    expect(unplaced.delivery_tracking_number).toBeUndefined();
    expect(unplaced.destination_country).toBeUndefined();
  });

  it('reads a parcel cleared and delivered in Ukraine with its details, without the hidden row or other numbers', () => {
    const result = parseMeest(xml('domestic'), DOMESTIC);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Shipment received',
      last_update_local: '2026-03-19T12:44:06', destination_country: 'UA' });
    expect(result.events!.map(event => [event.provider_code, event.stage, event.location])).toEqual([
      ['1622', 'delivered', 'Zhytomyr, UKRAINE'],
      ['1214', 'ready_for_pickup', 'Zhytomyr, UKRAINE'],
      ['1315', 'out_for_delivery', 'Zhytomyr, UKRAINE'],
      ['1100', 'in_transit', 'Zhytomyr, UKRAINE'],
      ['808', 'in_transit', 'Lviv, UKRAINE'],
      ['2227', 'in_transit', 'Lviv, UKRAINE'],
      ['2225', 'customs', 'Lviv, UKRAINE'],
      ['505', 'in_transit', 'Lviv, UKRAINE'],
      ['303', 'in_transit', 'New York, USA'],
    ]);
    expect(result.delivery_carrier).toBeUndefined();
    expect(result.events!.filter(event => event.description!.includes('(')).map(event => event.description)).toEqual([
      'Shipment ready for pickup (Branch No. 0 Zhytomyr, Synthetic street 1)',
      'Preparations are in progress for submitting the parcel for customs clearance (Synthetic preparation note)',
    ]);
    // The branch it was collected from.
    expect(result.pickup_point).toBe('Branch No. 0 Zhytomyr, Synthetic street 1');
    expect(JSON.stringify(result)).not.toMatch(/1628|Delivery attempt|синтетичний|ZZ987654321UA/);
  });

  it('names the branch that holds a parcel ready for pickup, and leaves out a detail with contact details', () => {
    const reply = xml('domestic');
    const last = reply.lastIndexOf('<items>');
    const waiting = reply.slice(0, last) + reply.slice(reply.indexOf('</items>', last) + '</items>'.length);
    expect(parseMeest(waiting, DOMESTIC)).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: 'Branch No. 0 Zhytomyr, Synthetic street 1' });
    const until = (detail: string, day = '2026-03-17') => {
      const result = parseMeest(waiting.replace('Branch No. 0 Zhytomyr, Synthetic street 1', detail).replace('2026-03-17 16:57:12', `${day} 16:57:12`), DOMESTIC);
      return [result.pickup_point, result.pickup_deadline];
    };
    // The last day comes without its year: the first one from the row's own day on.
    expect(until('Department №0 Zhytomyr st. Synthetic, 1, . Keeping till 22.03')).toEqual(['Department №0 Zhytomyr st. Synthetic, 1', '2026-03-22']);
    expect(until('Відділення №0 Житомир вул. Умовна, 1, на касі. Зберігання до 03.01', '2026-12-29')).toEqual(['Відділення №0 Житомир вул. Умовна, 1, на касі', '2027-01-03']);
    expect(until('Department №0 Zhytomyr st. Synthetic, 1. Keeping till 31.02')).toEqual(['Department №0 Zhytomyr st. Synthetic, 1', undefined]);
    // Collected: the branch without a last day.
    const collected = parseMeest(reply.replace('Synthetic street 1<', 'Synthetic street 1. Keeping till 22.03<'), DOMESTIC);
    expect(collected).toMatchObject({ current_stage: 'delivered', pickup_point: 'Branch No. 0 Zhytomyr, Synthetic street 1' });
    expect(collected).not.toHaveProperty('pickup_deadline');
    // A reminder names no branch: the parcel still waits at the one before it, until the same day.
    const received = reply.slice(last, reply.indexOf('</items>', last) + '</items>'.length);
    const reminder = received.replace('>1622<', '>1220<').replace('>Shipment received<', '>We remind you, the parcel is waiting in the parcelshop<').replace('2026-03-19 12:44:06', '2026-03-19 00:42:56');
    const kept = waiting.replace('Synthetic street 1<', 'Synthetic street 1. Keeping till 22.03<').replace('</result_table>', `${reminder}</result_table>`);
    expect(parseMeest(kept, DOMESTIC)).toMatchObject({ current_stage: 'ready_for_pickup', last_update_local: '2026-03-19T00:42:56',
      pickup_point: 'Branch No. 0 Zhytomyr, Synthetic street 1', pickup_deadline: '2026-03-22' });
    expect(parseMeest(kept.replace('</result_table>', `${received}</result_table>`), DOMESTIC)).toMatchObject({ current_stage: 'delivered',
      pickup_point: 'Branch No. 0 Zhytomyr, Synthetic street 1' });
    // Gone out again since, it waits nowhere.
    const out = received.replace('>1622<', '>1315<').replace('2026-03-19 12:44:06', '2026-03-19 08:00:00');
    expect(parseMeest(kept.replace('</result_table>', `${out}${received}</result_table>`), DOMESTIC)).not.toHaveProperty('pickup_point');
    const contact = parseMeest(waiting.replace('Synthetic street 1<', 'Synthetic street 1, sender@example.invalid<'), DOMESTIC);
    expect(contact.pickup_point).toBeUndefined();
    expect(contact.events![0]!.description).toBe('Shipment ready for pickup');
  });

  it("adds the details the page asks for under the parcel's id: weight, sender, service, town and Meest's own number", async () => {
    const fetcher = site(() => reply('domestic'), () => Response.json(details({ s_name: 'SYNTHETIC SHOP', service: 'Доставка до відділення', address: 'УКРАЇНА, Житомир, вул. Умовна, 1',
      b_first: 'Відділення №0', b_second: 'Житомир, вул. Умовна, 1', pdd: '20.03.2026' })));
    const result = await carrier(fetcher).track({ number: DOMESTIC });
    expect(urls(fetcher)).toEqual([MEEST_PAGE, lookup(DOMESTIC), `${MEEST_DETAILS}${SHIPMENT}`]);
    expect(result).toMatchObject({ current_stage: 'delivered', weight_kg: 0.73, sender_name: 'SYNTHETIC SHOP', service_name: 'Доставка до відділення',
      receiver_address: 'Житомир', canonical_tracking_number: 'ZZ987654321UA', pickup_point: 'Branch No. 0 Zhytomyr, Synthetic street 1', expected_delivery: null });
    // The page never shows the recipient's name, and the telephone number stays out.
    expect(result).not.toHaveProperty('receiver_name');
    expect(JSON.stringify(result)).not.toMatch(/Invented Recipient|0000/);
  });

  it("reads a courier's address, the estimate and a branch the scans don't name from the details, and only this parcel's", () => {
    const moving: CarrierResult = { status: 'in_transit', current_stage: 'in_transit', expected_delivery: null, events: [] };
    const add = (changes: Record<string, unknown>, result = moving) => withMeestDetails(result, details(changes), DOMESTIC);
    // A private sender has no name, and a parcel without a weight comes with a zero.
    expect(add({ weight: 0 })).toEqual({ ...moving, receiver_address: 'Житомир', canonical_tracking_number: 'ZZ987654321UA' });
    expect(add({ service_id: 1, address: 'вул. Умовна, 1' }).receiver_address).toBe('вул. Умовна, 1\nЖитомир');
    expect(viewerText(add({ service_id: 1, address: 'вул. Умовна, 1' }))).not.toContain('Умовна');
    expect(add({ service_id: 1, address: 'Житомир, вул. Умовна, 1' }).receiver_address).toBe('Житомир, вул. Умовна, 1');
    expect(add({ pdd: '20.03.2026' }).expected_delivery).toBe('2026-03-20');
    expect(add({ pdd: '2026-03-20' }).expected_delivery).toBe('2026-03-20');
    expect(add({ pdd: '20.03 - 22.03' })).toMatchObject({ expected_delivery: null, unread_estimates: ['pdd'], unread_estimate_values: { pdd: '20.03 - 22.03' } });
    const waiting: CarrierResult = { ...moving, current_stage: 'ready_for_pickup' };
    const branch = { b_first: 'Відділення №0', b_second: 'Житомир, вул. Умовна, 1' };
    expect(add(branch, waiting).pickup_point).toBe('Відділення №0\nЖитомир, вул. Умовна, 1');
    expect(add(branch, { ...waiting, pickup_point: 'Branch No. 0' }).pickup_point).toBe('Branch No. 0');
    expect(add(branch)).not.toHaveProperty('pickup_point');
    for (const other of [details({ parcel: 'ZZ111111111US', barcode: 'ZZ222222222UA' }), {}, [], null, 'moved']) {
      expect(withMeestDetails(moving, other, DOMESTIC)).toBe(moving);
    }
  });

  it('keeps the history when the details fail, asks none for recognition or for a parcel without an id of its own, and stops when cancelled', async () => {
    const failing = [() => new Response('', { status: 503 }), () => new Response('<html>Maintenance</html>'), () => { throw new TypeError('network'); }];
    for (const second of failing) {
      const result = await carrier(site(() => reply('domestic'), second)).track({ number: DOMESTIC });
      expect(result).toMatchObject({ current_stage: 'delivered' });
      expect(result).not.toHaveProperty('weight_kg');
    }
    const fetcher = site(() => reply('domestic'), () => reply('transit'));
    await expect(carrier(fetcher).recognize!(DOMESTIC)).resolves.toMatchObject({ known: true });
    await carrier(fetcher).track({ number: TRANSIT });
    expect(urls(fetcher).some(url => url.startsWith(MEEST_DETAILS))).toBe(false);
    const stop = new AbortController();
    const cancelled = site(() => reply('domestic'), () => { stop.abort(new Error('cancelled')); throw stop.signal.reason; });
    await expect(carrier(cancelled).track({ number: DOMESTIC }, { signal: stop.signal })).rejects.toThrow('cancelled');
  });

  it('hands a parcel to the carrier whose page a detail links, and gives a local number no carrier is named for', () => {
    const number = '20400000000001';
    const linked = xml('domestic').replace('<DetailMessages_EN>Synthetic preparation note</DetailMessages_EN>',
      `<DetailMessages_EN>Number ${number} &amp;lt;a href=&quot;https://novaposhta.ua/tracking/${number}&quot; target=&quot;_blank&quot; &amp;gt;Tracking&amp;lt;/a&amp;gt;</DetailMessages_EN>`);
    const result = parseMeest(linked, DOMESTIC);
    expect(result).toMatchObject({ delivery_carrier: 'nova-poshta', delivery_tracking_number: number });
    expect(result.events!.find(event => event.provider_code === '2225')!.description).toContain(`(Number ${number} Tracking)`);
    // A link to the parcel's own page or to no carrier's tracking page hands it to nobody.
    for (const link of [`https://t.meest-group.com/n/${DOMESTIC}`, 'https://example.invalid/tracking/1']) {
      expect(parseMeest(linked.replace(`https://novaposhta.ua/tracking/${number}`, link), DOMESTIC)).not.toHaveProperty('delivery_carrier');
    }
    const local = parseMeest(xml('partner').replace(/Arrival to local HUB\. Delivery by BOXNOW with barcode \d+/, 'Arrived at local HUB. Local tracking QK0000000001')
      .replaceAll('BOXNOW', 'Synthetic Lockers').replaceAll('Box Now', 'Synthetic Lockers'), PARTNER);
    expect(local.delivery_tracking_number).toBe('QK0000000001');
    expect(local).not.toHaveProperty('delivery_carrier');
  });

  it("gives a final-mile shop's name and address as the pickup point, without its opening hours in either", () => {
    const reply = xml('domestic');
    const last = reply.lastIndexOf('<items>');
    const waiting = reply.slice(0, last) + reply.slice(reply.indexOf('</items>', last) + '</items>'.length);
    const shop = (detail: string) => parseMeest(waiting.replace('Branch No. 0 Zhytomyr, Synthetic street 1', detail), DOMESTIC);
    const result = shop('00000, SYNTHETIC TOWN, 1 RUE INVENTEE &lt;br&gt;SYNTHETIC SHOP&lt;br&gt;Open hours:&lt;br&gt;L/Ma/Me/J/V/S 8-20,D 9-12');
    expect(result.pickup_point).toBe('SYNTHETIC SHOP\n1 RUE INVENTEE\n00000 SYNTHETIC TOWN');
    expect(result.last_status_text).toBe('Shipment ready for pickup (00000, SYNTHETIC TOWN, 1 RUE INVENTEE SYNTHETIC SHOP Open hours: L/Ma/Me/J/V/S 8-20,D 9-12)');
    expect(shop('Synthetic place&lt;br&gt;SYNTHETIC SHOP&lt;br&gt;Open hours:&lt;br&gt;L 8-20').pickup_point).toBe('SYNTHETIC SHOP\nSynthetic place');
  });

  describe('opening hours', () => {
    const readAt = new Date('2026-03-18T10:00:00Z');
    const reply = xml('domestic');
    const last = reply.lastIndexOf('<items>');
    const waiting = reply.slice(0, last) + reply.slice(reply.indexOf('</items>', last) + '</items>'.length);
    const noted = (note: string, from = waiting) => from.replace('>Підрозділ: синтетичний<', `>${note}<`);
    const branch = (hours: string) => `Підрозділ: Умовний; Тип підрозділу: Міні-відділення; Адреса: 00000, УКРАЇНА, УМОВНА, Умовне, Умовна, 1; Уточнення адреси: на касі; Графік роботи: ${hours}`;

    it("reads those of Meest's own branch from the note of the scan that names it", () => {
      const at0730 = [['07:30', '19:00']], at0900 = [['09:00', '15:00']];
      expect(parseMeest(noted(branch('Пн-Пт 07:30-19:00, Сб 09:00-15:00, Нд --:-----:--.')), DOMESTIC, readAt).pickup_hours).toEqual({ time_zone: 'Europe/Kyiv',
        read_at: '2026-03-18T10:00:00Z', week: [at0730, at0730, at0730, at0730, at0730, at0900, []] });
      // A week that can't be read whole, one always closed, another country's and one of a parcel already collected tell nothing.
      for (const hours of ['Пн-Нд --:-----:--', 'Пн-Нд --:---19:00', 'Пн-Пт 07:30-19:00, за дзвінком', 'Пн-Пт 07:30-19:00, Пт 09:00-15:00', 'Пт-Пн 07:30-19:00', '']) {
        const result = parseMeest(noted(branch(hours)), DOMESTIC, readAt);
        expect(result, hours).not.toHaveProperty('pickup_hours');
        expect(result.pickup_point, hours).toBe('Branch No. 0 Zhytomyr, Synthetic street 1');
      }
      expect(parseMeest(noted(branch('Пн-Нд 07:30-19:00').replace('УКРАЇНА', 'ПОЛЬЩА')), DOMESTIC, readAt)).not.toHaveProperty('pickup_hours');
      expect(parseMeest(noted(branch('Пн-Нд 07:30-19:00'), reply), DOMESTIC, readAt)).not.toHaveProperty('pickup_hours');
      // A note in another form, with markup inside or given twice, leaves the history as it is.
      for (const note of [`${branch('Пн-Нд 07:30-19:00')}<b/>`, `${branch('Пн-Нд 07:30-19:00')}</Status_Info><Status_Info>`]) {
        const result = parseMeest(noted(note), DOMESTIC, readAt);
        expect(result.events).toEqual(parseMeest(waiting, DOMESTIC, readAt).events);
        expect(result).not.toHaveProperty('pickup_hours');
      }
    });

    it("reads those of a final-mile carrier's shop in either form, on the clock of the parcel's country", () => {
      const shop = (hours: string, country = 'FR') => parseMeest(waiting.replace('Branch No. 0 Zhytomyr, Synthetic street 1',
        `00000, SYNTHETIC TOWN, 1 RUE INVENTEE &lt;br&gt;SYNTHETIC SHOP&lt;br&gt;Open hours:&lt;br&gt;${hours}`).replaceAll('<CountryDel>UA<', `<CountryDel>${country}<`), DOMESTIC, readAt).pickup_hours;
      const day = [['08:00', '19:00']];
      expect(shop('L/Ma/Me/J/V/S 8-19,D 9-12')).toEqual({ time_zone: 'Europe/Paris', read_at: '2026-03-18T10:00:00Z', week: [day, day, day, day, day, day, [['09:00', '12:00']]] });
      expect(shop("MON='08:00-19:00', TUE='08:00-19:00', WED='08:00-19:00', SAT='09:00-12:00'")!.week).toEqual([day, day, day, null, null, [['09:00', '12:00']], null]);
      // A country on several clocks gives no zone.
      expect(shop('L 8-19', 'US')).toBeUndefined();
      expect(shop('L 8-12 14-19')).toBeUndefined();
      expect(shop('L 8-19&lt;br&gt;Fermé le 1er mai')).toBeUndefined();
    });

    it('takes them, and the days the branch still keeps the parcel, from the details of the same branch where the scans tell neither', () => {
      const here: CarrierResult = { status: 'in_transit', current_stage: 'ready_for_pickup', pickup_point: 'Department №0 Zhytomyr, Synthetic street 1', events: [] };
      const add = (changes: Record<string, unknown>, result = here) => withMeestDetails(result, details({ b_first: 'Відділення №0', branch_work_time: 'Пн-Нд 07:30-19:00', ...changes }), DOMESTIC, readAt);
      expect(add({ storage: 4 })).toMatchObject({ pickup_deadline: '2026-03-22', pickup_hours: { time_zone: 'Europe/Kyiv', week: Array(7).fill([['07:30', '19:00']]) } });
      // Counted on Ukraine's calendar, where the next day has begun.
      expect(withMeestDetails(here, details({ storage: 1 }), DOMESTIC, new Date('2026-03-18T23:30:00Z')).pickup_deadline).toBe('2026-03-20');
      expect(add({ storage: 4 }, { ...here, pickup_deadline: '2026-03-24' }).pickup_deadline).toBe('2026-03-24');
      // Another branch's, a courier's, another country's and a parcel's on its way are not the point's.
      for (const [changes, result] of [[{ b_first: 'Відділення №7' }], [{ service_id: 1 }], [{ r_country: 'POLAND' }], [{}, { ...here, current_stage: 'in_transit' }]] as const) {
        const other = add({ storage: 4, ...changes }, result);
        expect(other).not.toHaveProperty('pickup_hours');
        expect(other).not.toHaveProperty('pickup_deadline');
      }
      for (const odd of [null, [], 0, -1, 4.5, '4', 400]) {
        const result = add({ storage: odd, branch_work_time: typeof odd === 'string' ? '' : odd });
        expect(result.pickup_point).toBe(here.pickup_point);
        expect(result).not.toHaveProperty('pickup_deadline');
        expect(result).not.toHaveProperty('pickup_hours');
      }
    });
  });

  it('says how long customs papers take while they are under way, in the words beside the scan', () => {
    const reply = xml('domestic');
    const end = reply.indexOf('</items>', reply.indexOf('<StatusCode>2225</StatusCode>')) + '</items>'.length;
    const atCustoms = reply.slice(0, end) + '</result_table>' + reply.slice(reply.indexOf('</result_table>') + '</result_table>'.length);
    expect(parseMeest(atCustoms, DOMESTIC)).toMatchObject({ current_stage: 'customs', waiting_reason: 'Synthetic preparation note' });
    expect(viewerText(parseMeest(atCustoms, DOMESTIC))).not.toContain('waiting_reason":"');
    expect(parseMeest(reply, DOMESTIC)).not.toHaveProperty('waiting_reason');
  });

  it("gives no reason from a branch the parcel reaches on its way back, nor from a partner's link", () => {
    const reply = xml('domestic');
    const last = reply.lastIndexOf('<items>');
    const back = (reply.slice(0, last) + reply.slice(reply.indexOf('</items>', last) + '</items>'.length)).replace('<StatusCode>1315<', '<StatusCode>1521<');
    expect(parseMeest(back, DOMESTIC)).toMatchObject({ current_stage: 'exception', last_status_text: 'Shipment ready for pickup (Branch No. 0 Zhytomyr, Synthetic street 1)' });
    expect(parseMeest(back, DOMESTIC)).not.toHaveProperty('waiting_reason');
    const held = (detail: string) => parseMeest(back.replace('<StatusCode>1214<', '<StatusCode>1521<').replace('Branch No. 0 Zhytomyr, Synthetic street 1', detail), DOMESTIC);
    expect(held('Synthetic reason')).toMatchObject({ current_stage: 'exception', waiting_reason: 'Synthetic reason' });
    const linked = held('Number &lt;a href="https://www.dhl.de/en/privatkunden/pakete-empfangen/verfolgen.html?piececode=00340434000000000000"&gt;00340434000000000000&lt;/a&gt; Tracking');
    expect(linked).toMatchObject({ current_stage: 'exception', delivery_tracking_number: '00340434000000000000' });
    expect(linked).not.toHaveProperty('waiting_reason');
  });

  it('keeps a number Meest notes only as a partner reference, and scans it hides, apart from a parcel', () => {
    expect(() => parseMeest(xml('reference'), REFERENCE)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const hidden = xml('domestic').replace(/<StatusCode>\d+<\/StatusCode>/g, '<StatusCode>1628</StatusCode>');
    expect(() => parseMeest(hidden, DOMESTIC)).toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError' }));
  });

  it('reads an empty table as not found, a refused lookup as inconclusive and an unreachable backend as maintenance', () => {
    expect(() => parseMeest(xml('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseMeest(xml('error'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const down = xml('error').replace('<code>101</code>', '<code>100</code>').replace('<name>Помилка</name>', '<name>Помилка підключення</name>');
    expect(() => parseMeest(down, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'maintenance' }));
  });

  it("reads an American sender's row without a code among Meest's rows by its wording, and a reply without any code or known wording as another service's", () => {
    const sent = xml('transit').replace('<StatusCode>202</StatusCode>', '<StatusCode />')
      .replace('<ActionMessages_EN>Arrival at outward office of exchange</ActionMessages_EN>', '<ActionMessages_EN>Shipped from New Jersey, USA</ActionMessages_EN>');
    const event = parseMeest(sent, TRANSIT).events?.find(row => row.description === 'Shipped from New Jersey, USA');
    expect(event).toMatchObject({ stage: 'in_transit', stage_source: 'carrier_map' });
    expect(event).not.toHaveProperty('provider_code');
    expect(() => parseMeest(sent.replace('<ActionMessages_EN>Shipped from New Jersey, USA</ActionMessages_EN>', '<ActionMessages_EN />')
      .replace(/(<StatusCode \/>[\s\S]*?)<ActionMessages>[^<]*<\/ActionMessages>/, '$1<ActionMessages />')
      .replace(/(<StatusCode \/>[\s\S]*?)<ActionMessages_RU>[^<]*<\/ActionMessages_RU>/, '$1<ActionMessages_RU />'), TRANSIT))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseMeest(xml('transit').replace(/<StatusCode>\d+<\/StatusCode>/g, '<StatusCode />'), TRANSIT))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it("reads a sender's rows alone before Meest's first scan, in the portal's own English", () => {
    const row = (clock: string, wording: string, detail: string, city: string, country: string) => `<items><DateTimeAction>${clock}</DateTimeAction>
      <ShipmentNumber>${TRANSIT}</ShipmentNumber><ShipmentNumberSender>${TRANSIT}</ShipmentNumberSender><Barcode>${TRANSIT}</Barcode><StatusCode />
      <ActionMessages>${wording}</ActionMessages><ActionMessages_EN>${wording}</ActionMessages_EN><DetailMessages_EN>${detail}</DetailMessages_EN>
      <City_EN>${city}</City_EN><Country_EN>${country}</Country_EN></items>`;
    const answer = (...rows: string[]) => xml('not-found').replace('<result_table></result_table>', `<result_table>${rows.join('')}</result_table>`);
    const american = parseMeest(answer(row('2026-01-05 15:42:22', 'Отримання в HUB NJ USA', '', 'Port-Reding', 'SShA'),
      row('2026-01-06 16:19:03', 'Відправлено з Нью-Джерсі, США', '', 'Port-Reding', 'SShA')), TRANSIT);
    expect(american).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_update_local: '2026-01-06T16:19:03' });
    expect(american.events!.map(event => [event.stage, event.location])).toEqual([['in_transit', 'Port Reading, USA'], ['accepted', 'Port Reading, USA']]);
    const polish = parseMeest(answer(row('2026-01-06 13:14:37', 'Відправлено', 'VIDPRAVLENNYa Z VIDDILENNYa VYHIDNOGO OBMINU', '', '')), TRANSIT);
    expect(polish.events).toMatchObject([{ stage: 'in_transit', description: 'Відправлено (Departure from outward office of exchange)' }]);
    const warehouse = parseMeest(answer(row('2026-01-06 18:20:00', 'Відправлено зі складу', '', '', '')), TRANSIT);
    expect(warehouse.events).toMatchObject([{ stage: 'in_transit', stage_source: 'carrier_map', description: 'Відправлено зі складу' }]);
    const polonez = answer(row('2026-01-06 16:19:03', 'Shipped from New Jersey, USA', '', '', '')).replaceAll(TRANSIT, 'PIE123MP123456');
    expect(() => parseMeest(polonez, 'PIE123MP123456')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('shows a parcel the sending country confiscated as a problem, not as one still on its way', () => {
    const taken = xml('transit').replaceAll('<StatusCode>202</StatusCode>', '<StatusCode>323</StatusCode>')
      .replaceAll('<ActionMessages_EN>Arrival at outward office of exchange</ActionMessages_EN>', '<ActionMessages_EN>The parcel has been confiscated</ActionMessages_EN>');
    expect(parseMeest(taken, TRANSIT).events!.find(event => event.provider_code === '323'))
      .toMatchObject({ stage: 'exception', stage_source: 'carrier_map', description: 'The parcel has been confiscated' });
  });

  it('binds the reply to the whole requested number and refuses a changed shape', () => {
    expect(() => parseMeest(xml('transit'), 'ZZ1234567AB00011G')).toThrow(expect.objectContaining({ kind: 'schema' }));
    for (const changed of [
      xml('transit').replace('2026-01-08 15:02:36', '08.01.2026 13:23'),
      xml('transit').replace('2026-01-08 15:02:36', '2026-02-30 15:02:36'),
      xml('transit').replace('<StatusCode>303</StatusCode>', '<StatusCode>Departure</StatusCode>'),
      xml('transit').replace('<StatusCode>303</StatusCode>', '<StatusCode>303</StatusCode><StatusCode>404</StatusCode>'),
      xml('transit').replace('<api>API-1C</api>', '<result_table></result_table>'),
      xml('transit').replace('<code>000</code>', '<code>ok</code>'),
      xml('not-found').replace('<result_table></result_table>', '<result_table><row/></result_table>'),
      xml('transit').replaceAll('return>', 'answer>'),
      '<html><body>Maintenance</body></html>',
      '<!DOCTYPE return [<!ENTITY a "a">]><return/>',
    ]) {
      expect(() => parseMeest(changed, TRANSIT)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('recognizes a known parcel and the empty reply with one lookup each', async () => {
    const fetcher = site(() => reply('transit'), () => reply('not-found'));
    const instance = carrier(fetcher);
    await expect(instance.recognize!(TRANSIT)).resolves.toEqual({ known: true, lastActivityAt: null, lastActivityLocal: '2026-01-10T19:27:14' });
    await expect(instance.recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    await expect(instance.recognize!('ABC12')).resolves.toEqual({ known: false });
    expect(urls(fetcher)).toEqual([MEEST_PAGE, lookup(TRANSIT), lookup(UNKNOWN)]);
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [404, 'transport'], [503, 'maintenance']] as const)(
    'preserves HTTP %s from the lookup as %s during retrieval and recognition', async (status, kind) => {
      const clock = fakeBudgetClock();
      const fetcher = site(() => new Response('', { status }));
      const instance = carrier(fetcher);
      await expect(clock.settle(instance.track({ number: TRANSIT }))).rejects.toMatchObject({ kind });
      await expect(clock.settle(instance.recognize!(TRANSIT))).rejects.toMatchObject({ kind });
    });

  it('keeps a refused or changed tracking page apart from a missing parcel', async () => {
    const challenge = '<html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>';
    for (const [answer, kind] of [[() => new Response(challenge, { status: 403 }), 'challenge'], [() => new Response(challenge), 'challenge'],
      [() => new Response('<html><script>var salt = "";</script></html>'), 'schema'], [() => new Response('', { status: 404 }), 'transport']] as const) {
      const fetcher = vi.fn<typeof fetch>(async () => answer());
      await expect(carrier(fetcher).track({ number: TRANSIT })).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(1);
    }
  });

  it('keeps blocked HTTP 200 lookups and malformed replies apart from missing parcels', async () => {
    for (const [body, kind] of [['<html><title>Attention Required! | Cloudflare</title></html>', 'challenge'],
      ['<html>Maintenance</html>', 'schema'], ['', 'schema'], ['{"result":[]}', 'schema']]) {
      const fetcher = site(() => new Response(body));
      await expect(carrier(fetcher).recognize!(TRANSIT)).rejects.toMatchObject({ kind });
    }
  });

  it('rejects numbers the tracker cannot take and pre-aborted lookups without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['ABC12', 'ABCDEFGH', 'Z'.repeat(40) + '1', 'ZZ1234567AB/0010G']) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: TRANSIT }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('ends a hanging read inside the caller’s budget', async () => {
    const fetcher = vi.fn<typeof fetch>((_input, init) => new Promise((_resolve, reject) => {
      const signal = init?.signal;
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    await expect(carrier(fetcher).track({ number: TRANSIT }, { budgetMs: 20.5 })).rejects.toThrow();
    // A busy runner can spend the budget before the request starts; a request that did start was aborted.
    expect(fetcher.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('routes a parcel filed under Meest to the adapter, keeps its wall clocks and offers the final-mile partner', async () => {
    const fetcher = site(() => reply('partner'));
    const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: PARTNER, carrier: 'meest' }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: 'meest', source: 'meest', result: { current_stage: 'delivered', delivery_carrier: 'box-now' },
      handoff: { carrier: 'box-now', number: REFERENCE } });
    expect(answer.result.events[0]).toMatchObject({ local_time: '2026-02-10T16:22:58' });
    expect(urls(fetcher).slice(0, 2)).toEqual([MEEST_PAGE, lookup(PARTNER)]);
  });

  it("opens the tracker's links and asks Meest for its consolidation numbers only", () => {
    for (const link of [`https://t.meest-group.com/n/${TRANSIT}`, `https://ua.meest.com/parcel-track?parcel_number=${TRANSIT}`,
      `https://us.meest.com/uk/parcel-track?parcel_number=${TRANSIT}`, `https://tracking-iframe.meest.com/t/en/${TRANSIT}?dateFormat=us`]) {
      expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: TRANSIT, carrier: 'meest', source: 'link' });
    }
    expect(detectCarrierMatch(TRANSIT)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['meest'] });
    expect(recognitionAskedCarriers(TRANSIT)).toContain('meest');
    // In the shape of a parcel the app tracked that Meest's tracker answered: iHerb's IHB and ten digits.
    // iHerb's numbers: HR Parcel delivers them in Italy.
    expect(detectCarrierMatch('IHB9999999980')).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['hr-parcel', 'meest'] });
    expect(recognitionAskedCarriers('IHB9999999980')).toContain('meest');
    for (const number of ['IHB000000001', 'IHB00000000012', 'IHC0000000001']) {
      expect(detectCarrierMatch(number).candidates ?? [], number).not.toContain('meest');
    }
    // In the shapes of parcels the app tracked that Meest's tracker answered: three letters, thirteen digits and UA.
    for (const number of ['ANS8000000000046UA', 'LPP8000000000053UA', 'RTZ8000000000060UA', 'CCC8000000000077UA']) {
      expect(detectCarrierMatch(number), number).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['meest'] });
      expect(recognitionAskedCarriers(number), number).toContain('meest');
    }
    for (const number of ['ANS800000000046UA', 'ANS80000000000046UA', 'ANS8000000000046PL', 'AN8000000000046UA', 'ANSA8000000000046UA']) {
      expect(detectCarrierMatch(number).candidates ?? [], number).not.toContain('meest');
    }
    // In the shape of a parcel the app tracked that Meest's tracker answered: MGR, two letters, ten digits and YQ.
    // Cainiao follows them from China too, and an AliExpress answer hands the parcel on to Meest.
    expect(detectCarrierMatch('MGRAE8000000046YQ')).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['aliexpress', 'meest'] });
    expect(recognitionAskedCarriers('MGRAE8000000046YQ')).toContain('meest');
    for (const number of ['MGRAE800000046YQ', 'MGRAE80000000046YQ', 'MGRAE8000000046ZX', 'MGSAE8000000046YQ']) {
      expect(detectCarrierMatch(number).candidates ?? [], number).not.toContain('meest');
    }
    // In the shape of parcels the app tracked that Meest's tracker answered and of an archived link to it: MYCV, an S10 serial and GB.
    expect(detectCarrierMatch('MYCV800000047GB')).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['meest'] });
    expect(recognitionAskedCarriers('MYCV800000047GB')).toContain('meest');
    for (const number of ['MYCV800000048GB', 'MYCV80000047GB', 'MYCV800000047UA', 'MYCX800000047GB']) {
      expect(detectCarrierMatch(number).candidates ?? [], number).not.toContain('meest');
    }
    // Senders' S10 numbers and partners' references stay with their own routing.
    for (const number of [DOMESTIC, REFERENCE]) {
      expect(detectCarrierMatch(number).candidates ?? [], number).not.toContain('meest');
    }
  });
});

describe('Meest status vocabulary', () => {
  it('records every code the map knows with the stage the adapter gives it', () => {
    for (const entry of statuses.entries) {
      const code = 'code' in entry ? entry.code ?? null : null;
      expect(statusMap.stage(code, entry.wording.toLowerCase()), `${code} ${entry.wording}`).toBe('stage' in entry ? entry.stage : undefined);
    }
    expect(statusMapAnswer({ carrier: 'meest', providerCode: '1622', description: 'Parcel is DELIVERED' })).toEqual({ kind: 'mapped', stage: 'delivered' });
    expect(statusMapAnswer({ carrier: 'meest', providerCode: '2533', description: 'Уточнено реквізити отримувача' }))
      .toMatchObject({ kind: 'intentional_gap' });
    expect(statusMapAnswer({ carrier: 'meest', providerCode: '9999', description: 'Synthetic scan' })).toEqual({ kind: 'unknown' });
  });
});
