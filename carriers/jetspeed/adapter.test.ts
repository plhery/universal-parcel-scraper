import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { AdapterRegistry } from '../../core/adapter/index.js';
import { trackCarrier } from '../../core/adapter/track.js';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NoHistoryError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { trackingPlace } from '../../places/trackingLocation.js';
import type { UniversalTracker } from '../../providers/universal.js';
import { adapter, JetspeedTracker } from './adapter.js';
import { jetspeedUrl, parseJetspeedPage } from './parser.js';
import { jetspeedPlace } from './place.js';
import { jetspeedRow } from './row.js';
import { jetspeedStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The synthetic sample in numbers.json, which `track.html` answers.
const NUMBER = 'JSD000000000199';
const UNKNOWN = 'JSD000000000000';
const own = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const reply = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
/** A tracker page for `NUMBER` with the rows given, newest first. */
const rowsPage = (rows: readonly (readonly [string, string])[]) => `<div class="query-main" id="result"><div class="main-content">
  <p>单号：<strong>${NUMBER}</strong></p><div class="timeline">${rows.map(([time, context]) =>
  `<div class="timeline-item"><div class="time">${time}</div><div class="context">${context}</div></div>`).join('')}</div></div></div>`;

describe('JETSPEED tracking adapter', () => {
  it('names JETSPEED for JSD and twelve digits, and for no other length', () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'jetspeed', confidence: 'high', candidates: ['jetspeed'] });
    for (const other of [NUMBER.slice(0, -1), `${NUMBER}0`, `JSA${NUMBER.slice(3)}`]) {
      expect(detectCarrierMatch(other).candidates).not.toContain('jetspeed');
    }
  });

  it('reads the tracker’s page for the whole number, every row on the tracker’s clock', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(own('track.html')));
    const result = await new JetspeedTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(NUMBER.toLowerCase());
    expect(String(fetcher.mock.calls[0]![0])).toBe(`https://www.jetspeed-express.com/search_kuai_di/search/orderid/${NUMBER}`);
    // The site fails on `Accept-Language: *`, Node's default.
    expect(new Headers(fetcher.mock.calls[0]![1]?.headers).get('Accept-Language')).toBe('zh-CN,zh;q=0.9,en;q=0.8');
    expect(result).toMatchObject({
      status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map', last_update: '2026-05-23T01:16:57+08:00',
      last_status_text: 'Parcel arrived at the local delivery station.', last_update_local: '2026-05-23T01:16:57',
    });
    expect(result.events).toHaveLength(19);
    // Rows of the origin and the destination alike: the tracker writes them all on its clock in Shenzhen.
    expect(result.events?.every((event) => event.time === `${event.local_time}+08:00` && event.time_zone === 'Asia/Shanghai'
      && event.time_zone_basis === 'carrier' && event.stage)).toBe(true);
    expect(result.events?.at(-1)).toEqual({
      time: '2026-05-04T11:20:18+08:00', local_time: '2026-05-04T11:20:18', time_zone: 'Asia/Shanghai', time_zone_basis: 'carrier',
      description: 'Order information received by the carrier.',
      location: 'Mississauga, ON, CA', stage: 'registered', stage_source: 'carrier_map',
    });
    expect(result.events?.at(-2)).toMatchObject({ stage: 'accepted', description: 'Consignment received at the local warehouse.', location: 'Mississauga, ON, CA' });
    // The places the wordings name, and the destination facility's country.
    expect(result.destination_country).toBe('FR');
    expect(result.events?.map((event) => event.location).filter(Boolean)).toEqual([
      'Lyon', 'FR', 'FR', 'Toronto', 'Toronto Gateway', 'Toronto Gateway', 'Toronto Gateway', 'Mississauga, ON, CA', 'Mississauga, ON, CA',
    ]);
  });

  it("reads the destination from the country the facility's place ends with, as a code or a name", () => {
    const boundFor = (place: string) => parseJetspeedPage(rowsPage([
      ['2026-05-10 02:00:00', `Shipment arrived at the ${place} destination processing facility.`],
    ]), NUMBER).destination_country;
    for (const [place, country] of [['DE', 'DE'], ['ALL UNITED KINGDOM', 'GB'], ['Example Area ES', 'ES'], ['Example Town IRELAND', 'IE'],
      ['Example Town', undefined], ['Ireland', undefined]] as const) expect(boundFor(place), place).toBe(country);
  });

  it('reads the destination from the airport the parcel lands at and the warehouse there, the newest row first', () => {
    const boundFor = (...wordings: string[]) => parseJetspeedPage(rowsPage(wordings.map((wording, index) =>
      [`2026-05-10 02:00:${59 - index}`, wording] as const)), NUMBER).destination_country;
    for (const [wording, country] of [['Shipment arrived at UNITED KINGDOM Airport', 'GB'], ['Arrive at Airport [España]', 'ES'],
      ['About to be sent to the [BR] warehouse', 'BR'], ['Arrived at [usa] warehouse, Sorting in progress', 'US'],
      ['About to be sent to the overseas warehouse', undefined], ['Departure International Airport', undefined],
      ['Export customs/release [HONGKONG]', undefined], ['Shipment arrived at the departure airport cargo facility.', undefined],
    ] as const) expect(boundFor(wording), wording).toBe(country);
    expect(boundFor('Clearance in the destination country has been completed', 'Arrived at [FR] warehouse, Sorting in progress', 'Arrive at Airport [BE]')).toBe('FR');
  });

  it('holds back a row the tracker dates after the lookup until it is due', async () => {
    const page = own('track.html').replace(
      /(<div class="timeline-item latest">\s*<div class="time">)[^<]+(<\/div>\s*<div class="context">)[^<]+/,
      '$12999-01-01 08:00:00$2Delivery has been scheduled with the carrier.',
    );
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(page));
    expect(parseJetspeedPage(page, NUMBER).events?.[0]).toMatchObject({ time: '2999-01-01T08:00:00+08:00', stage: 'in_transit' });
    const registry = new AdapterRegistry({ factories: { jetspeed: adapter }, carriers: { jetspeed: 'jetspeed' } }, environment(fetcher));
    const result = await trackCarrier('jetspeed', { number: NUMBER }, { registry, universal: {} as UniversalTracker });
    expect(result.events).toHaveLength(18);
    expect(result.events?.[0]).toMatchObject({ local_time: '2026-05-21T03:09:55', time: '2026-05-21T03:09:55+08:00' });
  });

  it('holds the round and the delivery back as steps its plan wrote ahead, before and after their clocks', async () => {
    // Synthetic rows: the plan's round and delivery, one passed and one still ahead of the lookup.
    const page = rowsPage([
      ['2999-01-02 05:15:00', 'Example Town,Example Area,France,00000,Delivered Example Residence'],
      ['2026-05-10 02:00:00', 'Example Town,Example Area,00000 Out for Delivery'],
      ['2026-05-09 12:07:06', 'Arrived at the delivery station Example Town,Example Area,00000'],
    ]);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(page));
    const registry = new AdapterRegistry({ factories: { jetspeed: adapter }, carriers: { jetspeed: 'jetspeed' } }, environment(fetcher));
    const result = await trackCarrier('jetspeed', { number: NUMBER }, { registry, universal: {} as UniversalTracker });
    expect(result).toMatchObject({ current_stage: 'in_transit', last_update: '2026-05-09T12:07:06+08:00',
      written_ahead: ['2999-01-02T05:15:00+08:00', '2026-05-10T02:00:00+08:00'] });
    expect(result.events).toHaveLength(1);
    expect(result.planned_events?.map((step) => [step.time, step.stage])).toEqual([
      ['2026-05-10T02:00:00+08:00', 'out_for_delivery'], ['2999-01-02T05:15:00+08:00', 'delivered']]);
    // A page with nothing else has no history, and names the steps.
    expect(() => parseJetspeedPage(rowsPage([['2026-05-10 02:00:00', 'Example Town,Example Area,00000 Out for Delivery']]), NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'written_ahead', writtenAhead: ['2026-05-10T02:00:00+08:00'],
        plannedEvents: [expect.objectContaining({ stage: 'out_for_delivery' })] }));
  });

  it('settles the site’s no-order page as not found, and recognition with it', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(own('unknown.html')));
    await expect(adapter(environment(fetcher)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    const known = vi.fn<typeof fetch>().mockResolvedValue(reply(own('track.html')));
    await expect(adapter(environment(known)).recognize!(NUMBER)).resolves.toMatchObject({ known: true, lastActivityAt: '2026-05-22T17:16:57.000Z' });
  });

  it('never takes another page, another number or an empty history for a missing parcel', () => {
    expect(() => parseJetspeedPage(own('track.html'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseJetspeedPage(own('unknown.html').replace('未查询到对应订单', '系统繁忙'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseJetspeedPage('<html><title>Just a moment...</title>cf-chl-</html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    const empty = own('track.html').replace(/<div class="timeline-item[\s\S]*?<\/div>\s*<\/div>/g, '');
    expect(() => parseJetspeedPage(empty, NUMBER)).toThrow(NoHistoryError);
  });

  it('reads a refusal as a challenge, and one number only', async () => {
    const refused = vi.fn<typeof fetch>().mockImplementation(async () => reply('Forbidden', 403));
    await expect(adapter(environment(refused)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(adapter(environment(refused)).track({ number: `${NUMBER};${UNKNOWN}` })).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(jetspeedUrl('A B')).toBe('https://www.jetspeed-express.com/search_kuai_di/search/orderid/A%20B');
  });

  it('reads the other line’s shorter rows, with the place in brackets before or after the words', () => {
    const result = parseJetspeedPage(rowsPage([
      ['2026-05-09 12:00:00', 'Arrived at the delivery station Example Town,Example Area,00000'],
      ['2026-05-09 09:00:00', 'Move to the next Example Branch office'],
      ['2026-05-08 09:00:00', 'Clearance in the destination country has been completed'],
      ['2026-05-07 18:00:00', 'Inspection documents are being submitted'],
      ['2026-05-06 10:00:00', 'Arrive at airport [Example]'],
      ['2026-05-03 12:00:00', 'Export customs/release [Example]'],
      ['2026-05-01 12:00:00', '[Example Hub] Consignment received at transit point'],
      ['2026-05-01 03:00:00', '[Example Hub] The order information has been sent'],
    ]), NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    expect(result.events?.map((event) => [event.stage, event.stage_source, event.location])).toEqual([
      ['in_transit', 'carrier_map', 'Example Town, Example Area'],
      ['in_transit', 'carrier_map', undefined], ['in_transit', 'carrier_map', undefined], ['customs', 'carrier_map', undefined], ['in_transit', 'carrier_map', 'Example'],
      ['in_transit', 'carrier_map', 'Example'], ['accepted', 'carrier_map', 'Example Hub'], ['registered', 'carrier_map', 'Example Hub'],
    ]);
    expect(result.events?.slice(-2).map((event) => event.description)).toEqual(['Consignment received at transit point', 'The order information has been sent']);
    // The hub's country comes as three letters, and a misspelt template is read put right.
    expect(['[Example Town CHN] Consianment Received At Transit Point', '[HONGKONG CHN] The order information has been sent'].map(jetspeedRow)).toEqual([
      { description: 'Consignment Received At Transit Point', location: 'Example Town, CN' },
      { description: 'The order information has been sent', location: 'Hong Kong' },
    ]);
  });

  it('reads the older template, its town bare before or after the words and its words misspelt', () => {
    const result = parseJetspeedPage(rowsPage([
      ['2026-05-10 09:00:00', 'Arrival Package Processing Example City,Example City,00000,sorting center'],
      ['2026-05-09 12:00:00', 'Arrived at overseas warehouse,Sorting in progress'],
      ['2026-05-08 12:00:00', 'About to be sent to the overseas warehouse'],
      ['2026-05-07 18:00:00', 'customs clearanceis in progress'],
      ['2026-05-07 12:00:00', 'The panel has been dismantled,During customs clearance DE'],
      ['2026-05-04 12:00:00', 'The shipment leaves the Intemational processing center Example Town'],
      ['2026-05-03 12:00:00', 'Export customs/release Example Town'],
      ['2026-05-02 12:00:00', 'Package leaves processing cente rExample Town'],
      ['2026-05-01 18:00:00', 'Example Town,NJ, Processing Center has received it'],
      ['2026-05-01 12:00:00', 'Example Town,NJ,00000,USA, Consianment Received At Transit Point'],
      ['2026-05-01 03:00:00', 'Example Town,NJ,00000,USA,The order infommation has been sent'],
    ]), NUMBER);
    expect(result.events?.map((event) => [event.stage, event.stage_source, event.location])).toEqual([
      ['in_transit', 'carrier_map', 'Example City'], ['in_transit', 'carrier_map', undefined], ['in_transit', 'carrier_map', undefined],
      ['customs', 'carrier_map', undefined], ['customs', 'carrier_map', undefined], ['in_transit', 'carrier_map', 'Example Town'],
      ['in_transit', 'carrier_map', 'Example Town'], ['in_transit', 'carrier_map', 'Example Town'], ['in_transit', 'carrier_map', 'Example Town, NJ'],
      ['accepted', 'carrier_map', 'Example Town, NJ, USA'], ['registered', 'carrier_map', 'Example Town, NJ, USA'],
    ]);
  });

  it('shows a row without the place written into its words, which is its place', () => {
    for (const [wording, description, location] of [
      ['1 Example Street, Example Town,NJ,usa,00000,Order information received by the carrier.', 'Order information received by the carrier.', 'Example Town, NJ, US'],
      ['Example Town,usa,Order information received by the carrier.', 'Order information received by the carrier.', 'Example Town, US'],
      ['Consignment received at the local warehouse in,usa,TX.', 'Consignment received at the local warehouse.', 'TX, US'],
      ['Consignment received at the local warehouse in NJ,usa,00000,1 Example Street, Example Town.', 'Consignment received at the local warehouse.', 'Example Town, NJ, US'],
      ['Parcel departed the processing facility 1 Example Street, Example Town.', 'Parcel departed the processing facility.', 'Example Town'],
      ['Shipment arrived at UNITED KINGDOM Airport', 'Shipment arrived at UNITED KINGDOM Airport', 'UNITED KINGDOM'],
      ['Shipment arrived at the ALL UNITED KINGDOM destination processing facility.', 'Shipment arrived at the UNITED KINGDOM destination processing facility.', 'UNITED KINGDOM'],
      ['Shipment information has been received for destination processing. ALL.', 'Shipment information has been received for destination processing.', undefined],
      ['Parcel arrived at the local delivery station, serving Example Town,AA1 1AA,ALL.', 'Parcel arrived at the local delivery station.', 'Example Town'],
      ['Arrived at the delivery station Example Town,Example Town,0000-000', 'Arrived at the delivery station', 'Example Town'],
      ['Out for delivery in Example Town,AA1 1AA ALL,UNITED KINGDOM', 'Out for delivery', 'Example Town, UNITED KINGDOM'],
      ['Out for delivery in Example Town,AA1 1AA Example County,UNITED KINGDOM', 'Out for delivery', 'Example Town, Example County, UNITED KINGDOM'],
      ['Shipment arrived at the local warehouse Example Town 00000; inbound processing is in progress.', 'Shipment arrived at the local warehouse; inbound processing is in progress.', 'Example Town'],
      ['Example Town,NJ,00000,Departed from Facility', 'Departed from Facility', 'Example Town, NJ, US'],
      // Without a country, a state or a postcode there, nothing says the words name a place.
      ['Example Town,Order information received by the carrier.', 'Example Town,Order information received by the carrier.', undefined],
      ['Example Town,EX,00000,Departed from Facility', 'Example Town,EX,00000,Departed from Facility', undefined],
      ['Arrived at the delivery station Example Town', 'Arrived at the delivery station Example Town', undefined],
    ] as const) {
      const row = jetspeedRow(wording);
      expect([row.description, row.location], wording).toEqual([description, location]);
      // The words mean the same with and without the place.
      if (row.description !== wording) {
        expect(statusMap.stage(null, normalizeStatusWording(row.description)), wording).toBe(jetspeedStage(normalizeStatusWording(wording)));
      }
    }
  });

  it('names a town alone with the state and country another row gives it', () => {
    const result = parseJetspeedPage(rowsPage([
      ['2026-05-08 12:00:00', 'Shipment information has been received for destination processing. Sampleville.'],
      ['2026-05-08 08:00:00', 'Shipment arrived at the Sampleville ES destination processing facility.'],
      ['2026-05-02 12:00:00', 'Origin processing completed [Example Town].'],
      ['2026-05-02 08:00:00', 'Parcel received at the processing facility Elsewhere.'],
      ['2026-05-01 03:00:00', 'Example Town,NJ,usa,00000,Order information received by the carrier.'],
    ]), NUMBER);
    expect(result.destination_country).toBe('ES');
    expect(result.events?.map((event) => event.location)).toEqual(['Sampleville, ES', 'Sampleville, ES', 'Example Town, NJ, US', 'Elsewhere', 'Example Town, NJ, US']);
  });

  it('reads the order data a line within the United States writes after its place as registered, and its facilities as in transit', () => {
    expect(jetspeedStage(normalizeStatusWording('Example Town,EX,00000,USA,THE ORDER INFORMATION HAS BEEN SENT'))).toBe('registered');
    expect(jetspeedStage(normalizeStatusWording('Example Town,EX,00000,Processing at Facility'))).toBe('in_transit');
    expect(jetspeedStage(normalizeStatusWording('EX,In Transit to Next Facility'))).toBe('in_transit');
    expect(jetspeedStage(normalizeStatusWording('Example Town,EX,00000,Synthetic wording'))).toBeUndefined();
    // The destination's warehouse, with or without its town and postcode.
    for (const wording of ['Shipment arrived at the local warehouse; inbound processing is in progress.',
      'Shipment arrived at the local warehouse example town 00000; inbound processing is in progress.']) {
      expect(jetspeedStage(normalizeStatusWording(wording)), wording).toBe('in_transit');
    }
    // The state alone is named with its country: 'CA' would read as another country.
    expect(jetspeedRow('CA,Arrived Regional Origin Facility')).toEqual({ description: 'Arrived Regional Origin Facility', location: 'CA, US' });
    expect(jetspeedPlace('EX,Arrived Regional Origin Facility')).toBeUndefined();
  });

  it('reads the last mile\'s round and delivery after their town, area and postcode', () => {
    // Synthetic rows in the shape of a French last mile's: the delivery names its country before the postcode, and the address after.
    const result = parseJetspeedPage(rowsPage([
      ['2026-05-10 16:46:00', 'Example Town,Example Area,France,00000,Delivered Example Residence, Esc 1 porte 2'],
      ['2026-05-10 14:45:25', 'Example Town,Example Area,00000 Out for Delivery'],
      ['2026-05-10 12:07:06', 'Arrived at the delivery station Example Town,Example Area,00000'],
    ]), NUMBER);
    // Both are the plan's, written at their planned times: held back as written ahead, the parcel stays at its last scan.
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'Arrived at the delivery station',
      written_ahead: ['2026-05-10T16:46:00+08:00', '2026-05-10T14:45:25+08:00'] });
    expect(result.events?.map((event) => [event.stage, event.stage_source, event.location])).toEqual([
      ['in_transit', 'carrier_map', 'Example Town, Example Area'],
    ]);
    expect(result.planned_events).toEqual([
      { time: '2026-05-10T14:45:25+08:00', description: 'Example Town,Example Area,00000 Out for Delivery', location: 'Example Town, Example Area', stage: 'out_for_delivery' },
      { time: '2026-05-10T16:46:00+08:00', description: 'Example Town,Example Area,France,00000,Delivered Example Residence, Esc 1 porte 2',
        location: 'Example Town, Example Area', stage: 'delivered' },
    ]);
    expect(jetspeedPlace('Example Town,Example Area,France,00000,Not delivered')).toBeUndefined();
    // The UK last mile's delivery has a British postcode, with or without its space.
    for (const postcode of ['AA1 1AA', 'AA11AA']) {
      const wording = `Example Town,Example County,UNITED KINGDOM,${postcode},Delivered 1 Example Road`;
      expect(jetspeedPlace(wording)).toBe('Example Town, Example County');
      expect(jetspeedStage(normalizeStatusWording(wording))).toBe('delivered');
    }
    expect(jetspeedStage('example town,example area,france,00000,delivery attempted')).toBeUndefined();
  });

  it('reads a round and a delivery that name the town and postcode without the area', () => {
    // Synthetic rows in the shape of a last mile that leaves the area out, its country as a code before the postcode.
    const result = parseJetspeedPage(rowsPage([
      ['2026-05-10 16:46:00', 'Example Town,EXA,00000,Delivered 1 Example Road'],
      ['2026-05-10 09:12:00', 'Example Town,00000 Out for Delivery'],
      ['2026-05-08 10:00:00', 'Customs clearance pending: required paperwork not received.'],
    ]), NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'customs', current_stage_source: 'carrier_map' });
    expect(result.events?.map((event) => [event.stage, event.stage_source, event.location])).toEqual([['customs', 'carrier_map', undefined]]);
    expect(result.planned_events?.map((step) => [step.stage, step.location])).toEqual([['out_for_delivery', 'Example Town'], ['delivered', 'Example Town']]);
    expect(jetspeedStage('example town,00000,delivery attempted')).toBeUndefined();
  });

  it('reads the brackets among the words too, and a country there gives the row its country', () => {
    // Synthetic rows of the other line, its countries in brackets after or among the words.
    const rows = ['About to be sent to the [France] warehouse', 'Arrived at [España] warehouse, Sorting in progress', 'Arrive at Airport [France]'];
    expect(rows.map((wording) => jetspeedPlace(wording))).toEqual(['France', 'España', 'France']);
    expect(rows.map((wording) => trackingPlace(jetspeedPlace(wording)!).country)).toEqual(['FR', 'ES', 'FR']);
    for (const wording of ['Package sorted [ready]x', 'Weight [kg]: 1', 'No brackets here']) expect(jetspeedPlace(wording)).toBeUndefined();
  });

  it('lets a row a release gives its place take over the row stored without one', () => {
    const policy = sameInstantIdentityPolicy('jetspeed', { supportsScanMatching: true })!;
    const stored = { stage: 'in_transit', description: 'About to be sent to the [Example] warehouse', location: '', providerCode: '' };
    expect(policy.matches!({ ...stored, location: 'Example' }, stored)).toBe(true);
    expect(policy.matches!({ ...stored, stage: '', location: 'Example' }, { ...stored, stage: '' })).toBe(true);
    expect(policy.matches!(stored, stored)).toBe(true);
    // Another place, another wording, or a place the stored row already had, is another scan.
    expect(policy.matches!({ ...stored, location: 'Elsewhere' }, stored)).toBe(false);
    expect(policy.matches!({ ...stored, location: 'Example' }, { ...stored, location: 'Elsewhere' })).toBe(false);
    expect(policy.matches!({ ...stored, description: 'Arrive at Airport [Example]', location: 'Example' }, stored)).toBe(false);
    // A hub stored in the words and in the place as its bracket writes it is the scan shown with its town.
    const hub = { ...stored, stage: 'accepted', description: '[Example Town CHN] Consignment Received At Transit Point', location: 'Example Town CHN' };
    const town = { ...hub, description: 'Consignment Received At Transit Point', location: 'Example Town, CN' };
    expect(policy.matches!(town, hub)).toBe(true);
    expect(policy.matches!({ ...town, location: 'Hong Kong' }, { ...hub, description: hub.description.replace('Example Town', 'HONGKONG'), location: 'HONGKONG CHN' })).toBe(true);
    expect(policy.matches!({ ...town, location: 'Elsewhere, CN' }, hub)).toBe(false);
    // A row stored with the place in its words is the scan shown without it.
    const whole = { ...stored, description: 'Parcel departed the processing facility 1 Example Street, Example Town.' };
    const shown = { ...stored, description: 'Parcel departed the processing facility.', location: 'Example Town, NJ, US' };
    expect(policy.matches!(shown, whole)).toBe(true);
    expect(policy.matches!(shown, { ...whole, location: '1 Example Street, Example Town' })).toBe(true);
    expect(policy.matches!({ ...shown, location: 'Elsewhere, NJ, US' }, whole)).toBe(false);
    expect(policy.matches!({ ...shown, description: 'Parcel received at the processing facility.' }, whole)).toBe(false);
  });

  it('reads a row the map does not know by the shared rules, so its answer shows the parcel moving', async () => {
    const page = rowsPage([['2026-05-03 12:00:00', 'Arrived at the sorting center'], ['2026-05-02 12:00:00', 'Synthetic wording'],
      ['2026-05-01 03:00:00', '[Example Hub] The order information has been sent']]);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(page));
    const registry = new AdapterRegistry({ factories: { jetspeed: adapter }, carriers: { jetspeed: 'jetspeed' } }, environment(fetcher));
    const result = await trackCarrier('jetspeed', { number: NUMBER }, { registry, universal: {} as UniversalTracker });
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'wording:language' });
    expect(result.events?.map((event) => event.stage_source)).toEqual(['wording:language', undefined, 'carrier_map']);
  });

  it('maps every row it has written, and the app reads the map', () => {
    for (const { wording, stage } of statuses.entries) {
      const row = wording.replace(/<postcode>/g, '00000').replace(/<[a-z]+>/g, 'Example');
      expect(statusMap.stage(null, normalizeStatusWording(row)), row).toBe(stage);
    }
    expect(statusMapAnswer({ carrier: 'jetspeed', providerCode: null, description: 'Origin processing completed [Example].' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'jetspeed', providerCode: null, description: 'Consignment received at the local warehouse in Example.' }))
      .toEqual({ kind: 'mapped', stage: 'accepted' });
    expect(statusMapAnswer({ carrier: 'jetspeed', providerCode: null, description: 'Synthetic wording' })).toEqual({ kind: 'unknown' });
  });
});
