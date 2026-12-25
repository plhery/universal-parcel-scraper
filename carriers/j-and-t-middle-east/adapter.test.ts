import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { returnTripOf, statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { scanTemplate } from '../../core/status/templates.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { delayedFetcher } from '../../core/testing/hang.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { createTracker } from '../../facade/index.js';
import { adapter, J_AND_T_MIDDLE_EAST_API, J_AND_T_MIDDLE_EAST_CAPTCHA_SWITCH, JAndTMiddleEastTracker } from './adapter.js';
import { normalizeJAndTMiddleEastNumber, parseJAndTMiddleEast } from './parser.js';
import { jAndTMiddleEastStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };
import { viewerText } from '../../testing/viewerText.js';

const DELIVERED = 'JTE399999999980';
const IN_TRANSIT = 'JTE300000000002';
const UNKNOWN = 'JTE300000000000';

type Row = Record<string, unknown>;
type Answer = Row & { details: Row[] };
type Reply = Row & { data: Answer[] };

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Reply;
const changed = (name: string, change: (answer: Answer, reply: Reply) => void) => {
  const reply = fixture(name);
  change(reply.data[0]!, reply);
  return reply;
};
const reply = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { ...init, headers: { 'Content-Type': 'application/json', ...init.headers } });
const OFF = { enabled: false };
/** A transport answering the captcha switch and the lookup, each from its own reply. */
const site = (lookup: () => Response | Promise<Response>, captchaSwitch: () => Response | Promise<Response> = () => reply(OFF)) =>
  vi.fn<typeof fetch>(async (input) => (String(input).startsWith(J_AND_T_MIDDLE_EAST_CAPTCHA_SWITCH) ? captchaSwitch() : lookup()));
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const lookups = (fetcher: ReturnType<typeof site>) => fetcher.mock.calls.filter(([url]) => String(url) === J_AND_T_MIDDLE_EAST_API);

describe('J&T Express Middle East HTTP adapter', () => {
  it('reads the captcha switch, then posts the whole waybill with the page’s placeholder ticket, through the supplied transport', async () => {
    const fetcher = site(() => reply(fixture('in-transit')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new JAndTMiddleEastTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' jte 3000-0000-0002 ', { budgetMs: 3000.5 }))
      .resolves.toMatchObject({ current_stage: 'in_transit' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [[switchUrl, switchInit], [url, init]] = fetcher.mock.calls as [[string, RequestInit], [string, RequestInit]];
    expect(switchUrl).toMatch(new RegExp(`^${J_AND_T_MIDDLE_EAST_CAPTCHA_SWITCH.replaceAll('.', '\\.')}\\?t=\\d+$`));
    expect(switchInit).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(url).toBe(J_AND_T_MIDDLE_EAST_API);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), headers: {
      'Content-Type': 'application/json;charset=UTF-8', 'User-Agent': 'SyntheticHost/1.0', langType: 'EN', timezone: 'GMT+0300', countryId: '1',
    } });
    expect(JSON.parse(String(init.body))).toEqual({ waybillNo: [IN_TRANSIT], langType: 'EN', ticket: 'captcha-close', randstr: 'captcha-close' });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'j-and-t-middle-east', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('reads each scan’s time as an instant in the zone asked, its label and its branch’s town, once, with the round’s courier', () => {
    const result = parseJAndTMiddleEast(fixture('delivered'), DELIVERED);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_status_text: 'Delivered', last_update: '2026-05-14T16:42:10+03:00', delivered_at: '2026-05-14T16:42:10+03:00', expected_delivery: null });
    expect(result).not.toHaveProperty('last_update_local');
    expect(result.events!.map((event) => [event.time, event.provider_code, event.description, event.location, event.stage, event.stage_source])).toEqual([
      ['2026-05-14T16:42:10+03:00', '6', 'Delivered', 'Sample City, Sample Province', 'delivered', 'wording:language'],
      ['2026-05-14T09:05:33+03:00', '4', 'Out for delivery (Sample Courier, 0500000000)', 'Sample City, Sample Province', 'out_for_delivery', 'wording:language'],
      // The repeated arrival is kept once.
      ['2026-05-13T22:18:02+03:00', '3', 'Arrived', 'Sample City, Sample Province', 'in_transit', 'wording:language'],
      ['2026-05-12T19:47:51+03:00', '2', 'Departed', 'Origin Town, Sample Province', 'in_transit', 'wording:language'],
      ['2026-05-12T11:30:00+03:00', '2', 'Picked up', 'Origin Town, Sample Province', 'accepted', 'wording:language'],
      ['2026-05-11T08:00:15+03:00', '1', 'Order creation', undefined, 'registered', 'carrier_map'],
    ]);
    expect(result.events!.every((event) => event.local_time === undefined)).toBe(true);
    // The branch's phone and the pictures stay out.
    expect(JSON.stringify(result)).not.toMatch(/0110000000|synthetic/);
  });

  it('keeps the sentence under each label and who signed for the parcel', () => {
    const result = parseJAndTMiddleEast(fixture('delivered'), DELIVERED);
    expect(result.signed_by).toBe('Sample Recipient');
    expect(viewerText(result)).not.toContain('Sample Recipient');
    expect(result.events!.map((event) => event.original_description)).toEqual([
      '【Sample City】Your parcel was signed for by Sample Recipient. Courier [Sample Courier] [0500000000]',
      '【Sample City】Courier [Sample Courier] [0500000000] is delivering your parcel',
      '【Sample City】Your parcel arrived at [Sample City Branch]',
      '【Origin Town】Your parcel left [Origin Town Branch] for [Sample City Branch]',
      '【Origin Town】Courier [Sample Collector] [0511111111] picked up your parcel',
      'order created',
    ]);
    // The sentence names the signer when the fields do not.
    const worded = changed('delivered', (answer) => { Object.assign(answer.details[0]!, { signer: null, signName: null }); });
    expect(parseJAndTMiddleEast(worded, DELIVERED).signed_by).toBe('Sample Recipient');
    const moving = changed('delivered', (answer) => { answer.details.shift(); });
    expect(parseJAndTMiddleEast(moving, DELIVERED)).not.toHaveProperty('signed_by');
  });

  it('tells the move J&T heads In transit by the sentence under it', () => {
    const moved = (customerTracking: string, status = 'In transit') => {
      const { events } = parseJAndTMiddleEast(changed('delivered', (answer) => { Object.assign(answer.details[1]!, { status, statusCode: '5', deliveryName: null, deliveryMobile: null, customerTracking }); }), DELIVERED);
      const { description, stage } = events![1]!;
      return { description, stage, template: scanTemplate('j-and-t-middle-east', { providerCode: '5', description: description! })?.id };
    };
    for (const [sentence, description, stage, template] of [
      ['The parcel has arrived at [Sample DC] sorting center', 'Arrived at a sorting center (Sample DC)', 'in_transit', 'arrived_sorting_center'],
      ['The parcel left [Sample DC] sorting center and was sent to [Sample Station]', 'Left the sorting center for Sample Station', 'in_transit', 'departed_sorting_center'],
      ['The parcel has arrived at [Sample Station] station', 'Arrived at a carrier facility (Sample Station)', 'in_transit', 'arrived_facility'],
      ['The parcel left [Sample International] station and was sent to [Sample DC]', 'Left a carrier facility for Sample DC', 'in_transit', 'departed_facility'],
      ['The parcel had been transported to the last-mile delivery party', 'Handed over to the local delivery company', 'in_transit', 'handed_to_local_carrier'],
      ['The parcel has arrived customs warehouse', 'Arrived at the customs warehouse', 'customs', 'customs_warehouse'],
      ['A synthetic sentence', 'In transit', 'in_transit', 'on_the_way'],
    ] as const) expect(moved(sentence), sentence).toEqual({ description, stage, template });
    // The sentence tells a move alone: under another label, the label stands.
    expect(moved('The parcel has arrived at [Sample DC] sorting center', 'Changed Add.').description).toBe('Changed Add.');
  });

  it('reads the round’s courier and their phone, without the station J&T writes after the name', () => {
    const courier = (edit: (details: Record<string, unknown>[]) => void) => parseJAndTMiddleEast(changed('delivered', (answer) => { edit(answer.details); }), DELIVERED);
    const result = courier((details) => { details.shift(); Object.assign(details[0]!, { deliveryName: 'Sample Courier - Sample Station' }); });
    expect(result).toMatchObject({ current_stage: 'out_for_delivery', courier_name: 'Sample Courier', courier_phone: '0500000000' });
    expect(viewerText(result)).not.toMatch(/Sample Courier|0500000000/);
    // Not who picked the parcel up.
    const collected = courier((details) => { details.splice(0, 5); Object.assign(details[0]!, { deliveryName: 'Sample Collector', deliveryMobile: '0511111111' }); });
    expect(collected.current_stage).toBe('accepted');
    expect(collected).not.toHaveProperty('courier_name');
  });

  it('takes the current stage from the newest scan with one', () => {
    const result = parseJAndTMiddleEast(fixture('in-transit'), IN_TRANSIT);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Problem shipment (Recipient unreachable, Sample remark)', receiver_name: 'Sample Recipient',
      last_update: '2026-07-03T10:21:45+03:00' });
    expect(result).not.toHaveProperty('delivered_at');
    expect(result.events![0]).toEqual({ time: '2026-07-03T10:21:45+03:00', description: 'Problem shipment (Recipient unreachable, Sample remark)',
      original_description: '【Sample Town】The recipient [Sample Recipient] could not be reached at [0522222222]', location: 'Sample Town, Sample Province',
      provider_code: '7' });
    expect(result).not.toHaveProperty('signed_by');
    expect(JSON.stringify(result)).not.toMatch(/0110000000|synthetic/);
  });

  it('orders the scans by their instants, newest first, as the page shows them', () => {
    const result = parseJAndTMiddleEast(changed('in-transit', (answer) => answer.details.reverse()), IN_TRANSIT);
    expect(result.events!.map((event) => event.time)).toEqual(['2026-07-03T10:21:45+03:00', '2026-07-02T23:59:59+03:00',
      '2026-07-02T06:12:40+03:00', '2026-07-01T17:03:09+03:00', '2026-07-01T09:00:00+03:00']);
    // An order that has only just been created.
    const created = parseJAndTMiddleEast(changed('in-transit', (answer) => { answer.details = answer.details.slice(-1); }), IN_TRANSIT);
    expect(created).toMatchObject({ status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map',
      last_status_text: 'Order creation', last_update: '2026-07-01T09:00:00+03:00' });
  });

  it('reads an import’s pickup after its clearance and transit as J&T’s collection in transit, and a first pickup as the acceptance', () => {
    const scans = (labels: [string, string][]) => changed('in-transit', (answer) => {
      const first = answer.details.at(-1)!;
      answer.details = labels.map(([scanTime, status]) => ({ ...first, scanTime, status, statusCode: status === 'Order creation' ? 1 : 5 })).reverse();
    });
    const imported = parseJAndTMiddleEast(scans([['2026-07-01 09:00:00', 'Order creation'], ['2026-07-04 10:40:48', 'Customs Declaration'],
      ['2026-07-04 15:40:48', 'Customs Clearance'], ['2026-07-04 18:25:48', 'In transit'], ['2026-07-04 18:30:48', 'Picked-up'],
      ['2026-07-04 18:35:48', 'In transit']]), IN_TRANSIT);
    expect(imported.events!.map((event) => [event.description, event.stage])).toEqual([['In transit', 'in_transit'], ['Picked-up', 'in_transit'],
      ['In transit', 'in_transit'], ['Customs Clearance', 'customs'], ['Customs Declaration', 'customs'], ['Order creation', 'registered']]);
    const collected = parseJAndTMiddleEast(scans([['2026-07-01 09:00:00', 'Order creation'], ['2026-07-01 16:00:00', 'Picked-up']]), IN_TRANSIT);
    expect(collected).toMatchObject({ current_stage: 'accepted', current_stage_source: 'carrier_map' });
  });

  it('reads the clearance an import into the Emirates has headed as signed as customs, and scans there on their own clock', () => {
    const result = parseJAndTMiddleEast(changed('in-transit', (answer) => {
      const first = answer.details.at(-1)!;
      const branch = (scanNetworkCity: string, scanNetworkProvince: string) => ({ ...first, statusCode: 5, scanNetworkCity, scanNetworkProvince });
      answer.details = [
        { ...branch('Riyadh', 'Riyadh Province'), scanTime: '2026-07-06 19:20:00', status: 'In transit', customerTracking: 'The parcel left [Sample 01]' },
        { ...branch('Sample District', 'Al Ain'), scanNetworkCountryCode: 'UAE', scanTime: '2026-07-06 10:20:00', status: 'In transit', customerTracking: 'The parcel left [Sample 02]' },
        { ...branch('Jabal Ali', 'Dubai'), scanTime: '2026-07-05 23:10:30', status: 'In transit', customerTracking: 'The parcel had been transported to the last-mile delivery party' },
        { ...branch('Jabal Ali', 'Dubai'), scanTime: '2026-07-05 13:10:30', status: 'Signed', customerTracking: 'The parcel has completed customs clearance' },
      ];
    }), IN_TRANSIT);
    expect(result.events!.map((event) => [event.time, event.description, event.stage])).toEqual([
      ['2026-07-06T19:20:00+03:00', 'In transit', 'in_transit'], ['2026-07-06T11:20:00+04:00', 'In transit', 'in_transit'],
      ['2026-07-06T00:10:30+04:00', 'Handed over to the local delivery company', 'in_transit'],
      ['2026-07-05T14:10:30+04:00', 'Customs Clearance', 'customs']]);
    expect(result).toMatchObject({ current_stage: 'in_transit' });
    expect(result).not.toHaveProperty('delivered_at');
  });

  it('reads the signed scan after the courier’s rounds as the delivery, and the problem parcel after a round as its failed attempt', () => {
    const result = parseJAndTMiddleEast(changed('in-transit', (answer) => {
      const first = answer.details.at(-1)!;
      answer.details = ([['2026-07-01 09:00:00', 'Order creation', 1], ['2026-07-02 10:08:40', 'Delivering', 5],
        ['2026-07-02 12:30:50', 'Abnormal Parcel', 6], ['2026-07-03 10:24:49', 'Delivering', 5], ['2026-07-03 15:28:56', 'Signed', 5]] as const)
        .map(([scanTime, status, statusCode]) => ({ ...first, scanTime, status, statusCode })).reverse();
    }), IN_TRANSIT);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Signed',
      delivered_at: '2026-07-03T15:28:56+03:00' });
    expect(result.events!.map((event) => event.stage)).toEqual(['delivered', 'out_for_delivery', 'failed_attempt', 'out_for_delivery', 'registered']);
    // With its reason and the round's courier too, which the map reads past.
    const told = parseJAndTMiddleEast(changed('in-transit', (answer) => {
      const first = answer.details.at(-1)!;
      answer.details = [{ ...first, scanTime: '2026-07-02 12:30:50', status: 'Abnormal Parcel', statusCode: 6, failReason: 'Recipient unreachable' },
        { ...first, scanTime: '2026-07-02 10:08:40', status: 'Delivering', statusCode: 5, deliveryName: 'Sample Courier (2)', deliveryMobile: '0500000000' }];
    }), IN_TRANSIT);
    expect(told.events!.map((event) => [event.stage, event.description])).toEqual([['failed_attempt', 'Abnormal Parcel (Recipient unreachable)'],
      ['out_for_delivery', 'Delivering (Sample Courier (2), 0500000000)']]);
    expect(told.events!.map((event) => statusMap.stage(null, event.description!.toLowerCase()))).toEqual(['exception', 'out_for_delivery']);
    // A parcel on the station's shelf is headed like the round and isn't one; the round before it still failed.
    const shelved = parseJAndTMiddleEast(changed('in-transit', (answer) => {
      const first = answer.details.at(-1)!;
      answer.details = ([['2026-07-02 09:00:00', 'Delivering', 'Shelf Scan', 5], ['2026-07-02 10:08:40', 'Delivering', 'Delivery scan', 5],
        ['2026-07-02 12:10:00', 'Delivering', 'Shelf Scan', 5], ['2026-07-02 12:30:50', 'Abnormal Parcel', 'Abnormal Parcel Scan', 6],
        ['2026-07-02 21:15:00', 'Delivering', 'Shelf Scan', 5], ['2026-07-02 21:20:00', 'Abnormal Parcel', 'Abnormal Parcel Scan', 6],
        ['2026-07-03 01:09:07', 'Delivering', 'Shelf Scan', 5]] as const)
        .map(([scanTime, status, scanTypeName, statusCode]) => ({ ...first, scanTime, status, scanTypeName, statusCode })).reverse();
    }), IN_TRANSIT);
    expect(shelved).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Shelf Scan' });
    expect(shelved.events!.map((event) => [event.description, event.stage])).toEqual([['Shelf Scan', 'in_transit'], ['Abnormal Parcel', 'exception'],
      ['Shelf Scan', 'in_transit'], ['Abnormal Parcel', 'failed_attempt'], ['Shelf Scan', 'in_transit'], ['Delivering', 'out_for_delivery'], ['Shelf Scan', 'in_transit']]);
    // Before any round, the problem parcel stays an exception.
    const early = parseJAndTMiddleEast(changed('in-transit', (answer) => {
      const first = answer.details.at(-1)!;
      answer.details = ([['2026-07-01 09:00:00', 'Order creation', 1], ['2026-07-02 12:30:50', 'Abnormal Parcel', 6]] as const)
        .map(([scanTime, status, statusCode]) => ({ ...first, scanTime, status, statusCode })).reverse();
    }), IN_TRANSIT);
    expect(early.current_stage).toBe('exception');
    // The order cancelled, once nothing more was tried.
    expect(statusMap.stage('5', 'cancel the order')).toBe('exception');
  });

  it('reads a problem parcel’s reason from the sentence under it, and the day its delivery was put off to', () => {
    const told = (rows: readonly (readonly [string, string, string?])[]) => parseJAndTMiddleEast(changed('in-transit', (answer) => {
      const first = answer.details.at(-1)!;
      answer.details = rows.map(([scanTime, status, sentence]) => ({ ...first, scanTime, status, statusCode: status === 'Abnormal Parcel' ? 6 : 5,
        customerTracking: sentence ?? status })).reverse();
    }), IN_TRANSIT);
    const problem = (reason: string, opening = '') => `${opening}[Sample Station 1] has operated an abnormal parcel scan, abnormal reason is ${reason}.`
      + 'If you have any queries, please contact J&T Express customer service [920000000].';
    const round = ['2026-07-02 10:08:40', 'Delivering'] as const;
    const reasons = (['[No answer]-[]', '[Cancel Order.]-[]', '[Customer not home]', '[Unclear address]-[Sample remark]', '[]-[]'] as const)
      .map((reason) => told([round, ['2026-07-02 18:30:50', 'Abnormal Parcel', problem(reason)]]));
    expect(reasons.map((result) => result.last_status_text)).toEqual(['Abnormal Parcel (No answer)', 'Abnormal Parcel (Cancel Order)',
      'Abnormal Parcel (Customer not home)', 'Abnormal Parcel (Unclear address, Sample remark)', 'Abnormal Parcel']);
    expect(reasons.map((result) => [result.current_stage, result.expected_delivery])).toEqual(reasons.map(() => ['failed_attempt', null]));

    // The courier's next try without a new round is a failed attempt too where nobody was met; another problem is one with the parcel.
    const again = (['[No answer]-[]', '[Customer not home]', '[Unclear address]', '[]-[]'] as const).map((reason) =>
      told([round, ['2026-07-02 14:30:50', 'Abnormal Parcel', problem('[No answer]-[]')], ['2026-07-02 18:30:50', 'Abnormal Parcel', problem(reason)]]).current_stage);
    expect(again).toEqual(['failed_attempt', 'failed_attempt', 'exception', 'exception']);

    const putOff = ['2026-07-02 18:30:50', 'Abnormal Parcel', problem('[Customer not home]', 'Scheduled to [2026-07-03 09:00-12:00，')] as const;
    expect(told([round, putOff])).toMatchObject({ last_status_text: 'Abnormal Parcel (Customer not home)', expected_delivery_from: '2026-07-03T09:00:00+03:00',
      expected_delivery: '2026-07-03T12:00:00+03:00' });
    expect(told([round, putOff, ['2026-07-03 08:30:00', 'Delivering']]).expected_delivery).toBe('2026-07-03T12:00:00+03:00');
    // Put off to another day for its collection from the sender: no day for the recipient.
    expect(told([['2026-07-01 09:00:00', 'Order creation'], ['2026-07-02 18:30:50', 'Abnormal Parcel', problem('[Pickup-No answer]', 'Scheduled to [2026-07-03 09:00-12:00，')]]))
      .toMatchObject({ current_stage: 'exception', last_status_text: 'Abnormal Parcel (Pickup-No answer)', expected_delivery: null });
    // The day alone, where the sentence gives no hours or some that are no window.
    for (const slot of ['', ' 12:00-09:00', ' 09:00-25:00']) {
      const day = told([round, ['2026-07-02 18:30:50', 'Abnormal Parcel', problem('[Customer not home]', `Scheduled to [2026-07-03${slot}，`)]]);
      expect(day.expected_delivery).toBe('2026-07-03');
      expect(day).not.toHaveProperty('expected_delivery_from');
    }
    // A later day's scan, another problem, the delivery and the return each end it.
    for (const next of [['2026-07-04 08:30:00', 'Delivering'], ['2026-07-03 14:00:00', 'Abnormal Parcel', problem('[No answer]-[]')],
      ['2026-07-03 11:00:00', 'Signed'], ['2026-07-03 11:00:00', 'Return']] as const) {
      expect(told([round, putOff, next]).expected_delivery).toBeNull();
    }
  });

  it('names the branch’s country, and why the order was cancelled', () => {
    const scan = (fields: Record<string, unknown>) => parseJAndTMiddleEast(changed('in-transit', (answer) => {
      answer.details = [{ ...answer.details.at(-1)!, statusCode: 5, status: 'In transit', ...fields }];
    }), IN_TRANSIT).events![0]!;
    const branch = (scanNetworkCity: string | null, scanNetworkProvince: string | null, scanNetworkCountryCode: string | null) =>
      scan({ scanNetworkCity, scanNetworkProvince, scanNetworkCountryCode }).location;
    expect([branch('Amman', 'Amman', 'JOR'), branch('Riyadh', 'Riyadh Province', 'KSA'), branch('Jabal Ali', 'Dubai', 'UAE'), branch('SAFAT', 'CAPITAL GOVERNATE', 'KWT'),
      branch('Riyadh', 'Riyadh Province', null), branch('Riyadh', 'Riyadh Province', '???'), branch(null, null, 'KSA')])
      .toEqual(['Amman, JO', 'Riyadh, Riyadh Province, SA', 'Jabal Ali, Dubai, AE', 'SAFAT, CAPITAL GOVERNATE, KW', 'Riyadh, Riyadh Province', 'Riyadh, Riyadh Province', undefined]);
    const cancelled = scan({ status: 'Cancel the order', customerTracking: 'Order cancelled', remark4: '客户取消订单' });
    expect(cancelled).toMatchObject({ description: 'Cancel the order (customer cancelled the order)', original_description: 'Order cancelled', stage: 'exception' });
    // What the field holds on other rows, a means of transport or a reason's number, is not read.
    for (const remark4 of ['Road transport', '110079']) expect(scan({ remark4 }).description).toBe('In transit');
  });

  it('reads the scans after the return as the way back to the sender, the signature as the parcel back with its sender', () => {
    const rows = [['2026-07-01 09:00:00', 'Order creation', 1], ['2026-07-02 10:08:40', 'Delivering', 5], ['2026-07-02 12:30:50', 'Abnormal Parcel', 6],
      ['2026-07-03 09:00:00', 'Changed Add.', 5], ['2026-07-04 08:00:00', 'Return', 5], ['2026-07-04 20:00:00', 'In transit', 5],
      ['2026-07-06 10:00:00', 'Delivering', 5]] as const;
    const result = parseJAndTMiddleEast(changed('in-transit', (answer) => {
      const first = answer.details.at(-1)!;
      answer.details = rows.map(([scanTime, status, statusCode]) => ({ ...first, scanTime, status, statusCode })).reverse();
    }), IN_TRANSIT);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception', current_stage_source: 'carrier_map', last_status_text: 'Delivering' });
    expect(result.events!.map((event) => [event.stage, event.provider_leg ?? null])).toEqual([['exception', 'return'], ['exception', 'return'],
      ['exception', 'return'], ['in_transit', null], ['failed_attempt', null], ['out_for_delivery', null], ['registered', null]]);
    const back = parseJAndTMiddleEast(changed('in-transit', (answer) => {
      const first = answer.details.at(-1)!;
      answer.details = [...rows, ['2026-07-06 15:00:00', 'Signed', 5] as const]
        .map(([scanTime, status, statusCode]) => ({ ...first, scanTime, status, statusCode, customerTracking: null })).reverse();
    }), IN_TRANSIT);
    expect(back).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Returned to the sender' });
    expect(back.delivered_at).toBeUndefined();
    expect(back.events![0]).toMatchObject({ stage: 'returned', description: 'Returned to the sender', original_description: 'Signed', provider_leg: 'return' });
    // The station's request for the return starts it too.
    const asked = parseJAndTMiddleEast(changed('in-transit', (answer) => {
      const first = answer.details.at(-1)!;
      answer.details = [...rows.slice(0, 3), ['2026-07-04 08:00:00', 'Returned parcel registration', 5] as const, ['2026-07-04 20:00:00', 'Returned signed', 5] as const]
        .map(([scanTime, status, statusCode]) => ({ ...first, scanTime, status, statusCode })).reverse();
    }), IN_TRANSIT);
    expect(asked.events!.slice(0, 3).map((event) => [event.stage, event.provider_leg ?? null])).toEqual([['returned', 'return'], ['exception', 'return'], ['failed_attempt', null]]);
    // A universal provider's copy reads the trip back from the same label.
    const trip = returnTripOf('j-and-t-middle-east')!;
    expect([trip.stage, trip.starts('Return'), trip.starts('In transit')]).toEqual(['exception', true, false]);
  });

  it('reads an order that waits for its pickup as registered, without the lookup’s own clock', () => {
    const result = parseJAndTMiddleEast(fixture('waiting'), 'JTE300000000004');
    expect(result).toMatchObject({ status: 'pending', current_stage: 'registered', last_status_text: 'Waiting for pick up', last_update: null,
      events: [{ description: 'Waiting for pick up', stage: 'registered' }] });
    expect(result.events![0]).not.toHaveProperty('time');
  });

  it('reads the unknown-waybill code as not found, a captcha request as a challenge and a waybill without scans as listed with no history', () => {
    expect(() => parseJAndTMiddleEast(fixture('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const refusal = (code: number, msg: string) => ({ code, msg, data: null, succ: false, fail: true });
    expect(() => parseJAndTMiddleEast(refusal(1350200260, 'Verification failed'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseJAndTMiddleEast(refusal(999009999, 'Requests too frequent'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'rate_limited' }));
    expect(() => parseJAndTMiddleEast(refusal(999001010, 'Incomplete parameters'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseJAndTMiddleEast(refusal(999006020, 'Something wrong. Please Contact Tech for support.'), UNKNOWN))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const listed = expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError', reason: 'listed' });
    expect(() => parseJAndTMiddleEast(fixture('listed'), 'JTE300000000003')).toThrow(listed);
    for (const details of [[], null]) {
      expect(() => parseJAndTMiddleEast(changed('delivered', (answer) => { answer.details = details as Row[]; }), DELIVERED)).toThrow(listed);
    }
  });

  it('counts an answer only when every waybill it names is the one asked', () => {
    for (const change of [
      (answer: Answer) => { answer.waybillNo = 'JTE300000000009'; },
      (answer: Answer) => { answer.keyword = 'JTE300000000009'; },
      (answer: Answer) => { answer.details[2]!.billCode = 'JTE300000000009'; },
    ]) {
      expect(() => parseJAndTMiddleEast(changed('delivered', change), DELIVERED)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    expect(parseJAndTMiddleEast(changed('delivered', (answer) => { answer.keyword = 'jte399999999980'; }), DELIVERED).events).toHaveLength(6);
  });

  it('rejects a changed reply', () => {
    for (const change of [
      (_answer: Answer, reply: Reply) => { delete reply.succ; },
      (_answer: Answer, reply: Reply) => { reply.data = []; },
      (_answer: Answer, reply: Reply) => { reply.data.push(reply.data[0]!); },
      (answer: Answer) => { answer.details = 'none' as unknown as Row[]; },
      (answer: Answer) => { answer.details[0] = 'scan' as unknown as Row; },
      (answer: Answer) => { answer.details[0]!.scanTime = '2026-05-14T16:42:10Z'; },
      (answer: Answer) => { answer.details[0]!.scanTime = '2026-02-30 10:00:00'; },
      (answer: Answer) => { answer.details[0]!.scanTime = '2026-05-14 24:00:00'; },
      (answer: Answer) => { answer.details[0]!.status = ''; },
      (answer: Answer) => { answer.details[0]!.status = { en: 'Delivered' }; },
      (answer: Answer) => { answer.waybillNo = 300000000001; },
      (answer: Answer) => { delete answer.keyword; },
      (answer: Answer) => { answer.keyword = ''; },
    ]) {
      expect(() => parseJAndTMiddleEast(changed('delivered', change), DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('keeps an unknown waybill, a moved route, a refusal, a browser check and a broken reply apart', async () => {
    const lookup = (body: unknown, init?: ResponseInit) => carrier(site(() => reply(body, init))).track({ number: UNKNOWN });
    await expect(lookup(fixture('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    // The lookup answers every waybill with HTTP 200: a 404 or a redirect is a moved route.
    await expect(lookup(fixture('not-found'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', { status: 302, headers: { Location: 'https://www.jtexpress.me/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><script>var arg1 = "0"; acw_sc__v2 = "";</script></html>', { headers: { 'Content-Type': 'text/html' } }))
      .rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<!DOCTYPE html><html><title>Request blocked</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('{"code":1,')).rejects.toMatchObject({ kind: 'schema' });
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [500, 'indeterminate'], [503, 'maintenance']] as const)(
    'preserves HTTP %s as %s', async (status, kind) => {
      const fetcher = site(() => new Response('', { status }));
      await expect(carrier(fetcher).track({ number: IN_TRANSIT })).rejects.toMatchObject({ kind });
      expect(lookups(fetcher)).toHaveLength(1);
    });

  it('does not look a waybill up while J&T’s captcha switch is on, and reads the switch once for several lookups', async () => {
    for (const on of [{ enabled: true }, {}, null, { enabled: 'false' }]) {
      const fetcher = site(() => reply(fixture('in-transit')), () => reply(on));
      const tracker = carrier(fetcher);
      await expect(tracker.track({ number: IN_TRANSIT })).rejects.toMatchObject({ kind: 'challenge' });
      await expect(tracker.track({ number: IN_TRANSIT })).rejects.toMatchObject({ kind: 'challenge' });
      expect(lookups(fetcher)).toHaveLength(0);
      expect(fetcher).toHaveBeenCalledTimes(1);
    }
    const fetcher = site(() => reply(fixture('in-transit')));
    const tracker = carrier(fetcher);
    await tracker.track({ number: IN_TRANSIT });
    await tracker.track({ number: IN_TRANSIT });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('looks a waybill up when the switch cannot be read, as the page’s captcha script does', async () => {
    for (const unreadable of [() => new Response('', { status: 500 }), () => reply('<html></html>'), () => Promise.reject(new TypeError('fetch failed'))]) {
      const fetcher = site(() => reply(fixture('in-transit')), unreadable);
      await expect(carrier(fetcher).track({ number: IN_TRANSIT })).resolves.toMatchObject({ current_stage: 'in_transit' });
      expect(lookups(fetcher)).toHaveLength(1);
    }
  });

  it('rejects waybills J&T Express Middle East does not issue and pre-aborted lookups without a request', async () => {
    const fetcher = site(() => reply(fixture('in-transit')));
    for (const number of ['JTE30000000000', 'JTE3000000000011', 'JMX300000000001', 'TTE300000000001', '300000000001']) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: IN_TRANSIT }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeJAndTMiddleEastNumber('jte 3999 9999 9980')).toBe(DELIVERED);
  });

  it('tries a lookup that does not reach the site once more inside the budget', async () => {
    let calls = 0;
    const fetcher = site(() => {
      calls += 1;
      return calls === 1 ? Promise.reject(new TypeError('fetch failed')) : reply(fixture('delivered'));
    });
    await expect(carrier(fetcher).track({ number: DELIVERED }, { budgetMs: 3000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(lookups(fetcher)).toHaveLength(2);
  });

  it('ends a hanging lookup and its one retry inside the budget', async () => {
    fakeBudgetClock();
    // The switch answers first; both tries of the lookup hang.
    const { fetcher, ended } = delayedFetcher([{ afterMs: 0, reply: () => reply(OFF) }, { afterMs: Infinity }, { afterMs: Infinity }]);
    const spent = expect(carrier(fetcher).track({ number: IN_TRANSIT }, { budgetMs: 300 })).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(300);
    await spent;
    expect(lookups(fetcher)).toHaveLength(2);
    // The switch was read once, for both tries.
    expect(fetcher).toHaveBeenCalledTimes(3);
    // Half of the budget, then the retry until it ends.
    expect(ended).toEqual([0, 150, 300]);
  });

  it('routes a waybill filed under J&T Express Middle East, or detected as one, to the adapter', async () => {
    const fetcher = site(() => reply(fixture('delivered')));
    const tracker = createTracker({ fetcher, providers: [], env: {} });
    await expect(tracker.track({ number: DELIVERED, carrier: 'j-and-t-middle-east' }, { budgetMs: 3000 }))
      .resolves.toMatchObject({ carrier: 'j-and-t-middle-east', source: 'j-and-t-middle-east', result: { current_stage: 'delivered' } });
    await expect(tracker.track({ number: DELIVERED }, { budgetMs: 3000 }))
      .resolves.toMatchObject({ carrier: 'j-and-t-middle-east', source: 'j-and-t-middle-east' });
    expect(detectCarrierMatch(DELIVERED)).toMatchObject({ carrier: 'j-and-t-middle-east', confidence: 'high' });
  });

  it('stages every label recorded live, and leaves the rest to the shared wording rules', () => {
    for (const entry of statuses.entries) {
      expect(statusMap.stage(entry.code ?? null, entry.wording.toLowerCase()), entry.wording).toBe(entry.stage);
      expect(jAndTMiddleEastStage(entry.wording), entry.wording).toEqual({ stage: entry.stage, source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'j-and-t-middle-east', providerCode: entry.code, description: entry.wording }))
        .toEqual({ kind: 'mapped', stage: entry.stage });
    }
    // The return to the sender after failed rounds, under the code of the transit labels.
    expect(statusMapAnswer({ carrier: 'j-and-t-middle-east', providerCode: '5', description: 'Return' })).toEqual({ kind: 'mapped', stage: 'exception' });
    expect(statusMapAnswer({ carrier: 'j-and-t-middle-east', providerCode: '9', description: 'Synthetic note' })).toEqual({ kind: 'unknown' });
    expect(jAndTMiddleEastStage('Delivered')).toEqual({ stage: 'delivered', source: 'wording:language' });
    expect(jAndTMiddleEastStage('Problem shipment')).toBeNull();
  });
});
