import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers, recognitionCandidates } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { ACS_PAGE, ACS_POINTS, ACS_SEARCH, AcsCourierTracker, adapter } from './adapter.js';
import { parseAcs, parseAcsPoints } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const DELIVERED = '9000000015';
const ATTEMPTED = '9000000026';
const COMPACT = '9000000030';
const UNKNOWN = '9000000041';
const KEY = `CfDJ8${'A1b2_C3d4-'.repeat(8)}`;
const NEW_KEY = `CfDJ8${'Z9y8_X7w6-'.repeat(8)}`;
const text = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
type Item = { trackingNumber: string; shipmentStatusId: number; statusHistory: Record<string, unknown>[]; notes: string; expectedDeliveryDate?: string };
const fixture = (name: string) => JSON.parse(text(name)) as { count: number; items: Item[] };
const page = (key = KEY) => new Response(`<html><body><div class="card"><div id="app-root" class="updates"
  apiBaseUrl="https://api.acscourier.net" recaptchaPublicKey="6LeSynthetic" lang="en-US"
  publicToken="${key}" country="CY" name="app-root" module="search-parcels"></div></div></body></html>`,
{ headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const reply = (name: string) => new Response(text(name), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const problem = (status: number) => new Response(`{"type":"https://httpstatuses.io/${status}","status":${status}}`,
  { status, headers: { 'Content-Type': 'application/problem+json; charset=utf-8', 'Retry-After': '120' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
/** A transport that serves the tracking page and the directory, and the given search replies in turn. */
const site = (...answers: (() => Response)[]) => vi.fn<typeof fetch>(async input => {
  if (String(input) === ACS_PAGE) return page();
  if (String(input) === ACS_POINTS) return reply('branches');
  const next = answers.length > 1 ? answers.shift()! : answers[0]!;
  return next();
});
const urls = (fetcher: ReturnType<typeof site>) => fetcher.mock.calls.map(([url]) => String(url));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('ACS Courier HTTP adapter', () => {
  it("takes the key from the Cypriot tracker's page, then asks the search API for the whole number", async () => {
    const fetcher = site(() => reply('delivered'));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new AcsCourierTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 900 000 0015 ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ status: 'delivered' });
    expect(urls(fetcher)).toEqual([ACS_PAGE, `${ACS_SEARCH}${DELIVERED}`]);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ signal: expect.any(AbortSignal), redirect: 'error',
      headers: { Accept: 'text/html', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(fetcher.mock.calls[1]![1]).toMatchObject({ signal: expect.any(AbortSignal), redirect: 'error', headers: {
      Accept: 'application/json', 'User-Agent': 'SyntheticHost/1.0', Origin: 'https://cyp.acscourier.net',
      'X-Encrypted-Key': KEY, 'X-Country': 'CY', 'Accept-Language': 'en-US' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'acs-courier', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('reuses the key for a few minutes, then loads the page again', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_900_000_000_000);
    const fetcher = site(() => reply('delivered'));
    const tracker = new AcsCourierTracker({ fetcher });
    await tracker.fetch(DELIVERED);
    await tracker.fetch(DELIVERED);
    expect(urls(fetcher).filter(url => url === ACS_PAGE)).toHaveLength(1);
    now.mockReturnValue(1_900_000_000_000 + 5 * 60_000);
    await tracker.fetch(DELIVERED);
    expect(urls(fetcher)).toEqual([ACS_PAGE, `${ACS_SEARCH}${DELIVERED}`, ACS_POINTS, `${ACS_SEARCH}${DELIVERED}`, ACS_PAGE, `${ACS_SEARCH}${DELIVERED}`]);
  });

  it('refreshes a kept key the API refuses as expired, once', async () => {
    const keys = [KEY, NEW_KEY];
    let valid = KEY;
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      if (String(input) === ACS_PAGE) return page(keys.shift() ?? 'CfDJ8SyntheticLaterKeyCfDJ8SyntheticLaterKey');
      if (String(input) === ACS_POINTS) return reply('branches');
      return new Headers(init?.headers).get('X-Encrypted-Key') === valid ? reply('delivered') : problem(406);
    });
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const tracker = new AcsCourierTracker({ fetcher, recorder });
    await expect(tracker.fetch(DELIVERED)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker.fetch(DELIVERED)).resolves.toMatchObject({ status: 'delivered' });
    expect(urls(fetcher)).toEqual([ACS_PAGE, `${ACS_SEARCH}${DELIVERED}`, ACS_POINTS, `${ACS_SEARCH}${DELIVERED}`]);
    valid = NEW_KEY;
    fetcher.mockClear();
    await expect(tracker.fetch(DELIVERED)).resolves.toMatchObject({ status: 'delivered' });
    expect(urls(fetcher)).toEqual([`${ACS_SEARCH}${DELIVERED}`, ACS_PAGE, `${ACS_SEARCH}${DELIVERED}`]);
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ step: 'refresh', outcome: 'ok', fallbackFrom: 'direct',
      fallbackReason: 'indeterminate' }));
    // A fresh key the API refuses is no expiry: the page or the gate changed.
    valid = 'none';
    fetcher.mockClear();
    await expect(tracker.fetch(DELIVERED)).rejects.toMatchObject({ kind: 'transport' });
    expect(urls(fetcher)).toEqual([`${ACS_SEARCH}${DELIVERED}`, ACS_PAGE, `${ACS_SEARCH}${DELIVERED}`]);
    fetcher.mockClear();
    await expect(tracker.fetch(DELIVERED)).rejects.toMatchObject({ kind: 'transport' });
    expect(urls(fetcher)).toEqual([ACS_PAGE, `${ACS_SEARCH}${DELIVERED}`]);
  });

  it('reads a parcel collected from a SmartPoint newest first, with its sender, without notes, reasons or phones', () => {
    const result = parseAcs(fixture('delivered'), DELIVERED);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivery via SmartPoint', last_update: null, last_update_local: '2030-03-07T15:55:24',
      expected_delivery: null, pickup_point: 'SMARTPOINT LOCKER SAMPLEVILLE',
      // The recipient and the signatory as ACS masks them.
      receiver_name: 'J*** D**', receiver_address: 'S*******', signed_by: 'J*** D**', sender_name: 'EXAMPLE SHOP LTD' });
    expect(viewerText(result)).not.toMatch(/J\*|S\*/);
    expect(result.delivered_at).toBeUndefined();
    expect(result.events!.map(event => [event.local_time, event.stage, event.stage_source, event.description, event.location])).toEqual([
      ['2030-03-07T15:55:24', 'delivered', 'carrier_map', 'Delivery via SmartPoint', 'SMARTPOINT LOCKER SAMPLEVILLE'],
      ['2030-03-07T15:55:24', 'delivered', 'carrier_map', 'Delivery to consignee', 'SMARTPOINT LOCKER SAMPLEVILLE'],
      ['2030-03-05T17:57:57', 'ready_for_pickup', 'none', 'SENT NOTIFICATION', 'SAMPLEVILLE'],
      ['2030-03-05T17:56:40', 'ready_for_pickup', 'none', 'SENT EMAIL NOTIFICATION', 'SAMPLEVILLE'],
      ['2030-03-05T17:46:39', 'ready_for_pickup', 'carrier_map', 'Shipment placed in SmartPoint', 'SMARTPOINT LOCKER SAMPLEVILLE'],
      ['2030-03-05T13:31:34', 'out_for_delivery', 'carrier_map', 'On delivery', 'SAMPLEVILLE'],
      ['2030-03-05T07:35:42', 'in_transit', 'carrier_map', 'Arrival to', 'SAMPLEVILLE'],
      ['2030-03-04T21:55:46', 'in_transit', 'carrier_map', 'Arrival-departure from HUB', 'HUB EXAMPLE'],
      ['2030-03-04T21:55:46', 'in_transit', 'carrier_map', 'Transit from HUB', 'HUB EXAMPLE'],
      ['2030-03-04T17:37:37', 'in_transit', 'carrier_map', 'Departure to destination SAMPLEVILLE', 'EXAMPLE NORTH'],
      ['2030-03-04T14:37:51', 'accepted', 'carrier_map', 'Pick-up from sender', 'EXAMPLE NORTH'],
      ['2030-03-04T14:35:00', 'registered', 'carrier_map', 'Print take delivery status', 'EXAMPLE NORTH'],
      ['2030-03-04T10:30:41', 'registered', 'carrier_map', 'Print ACSConnect/WebTools label', 'EXAMPLE NORTH'],
    ]);
    expect(result.events!.every(event => event.time === undefined && event.provider_code === undefined)).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/Recipient|2100000000|2600000000|EX-\d|PICK UP/);
  });

  it('keeps a failed attempt current through the notice after it, with its reason', () => {
    const result = parseAcs(fixture('failed-attempt'), ATTEMPTED);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'failed_attempt',
      last_status_text: 'Not delivered (DIFFICULT TO ACCESS AREA)', last_update_local: '2030-03-05T15:21:00', expected_delivery: null });
    expect(result.events![0]).toEqual({ local_time: '2030-03-05T15:21:00', description: 'SENT NOTIFICATION', location: 'SAMPLEVILLE',
      stage: 'failed_attempt', stage_source: 'none' });
    expect(result.events![1]).toMatchObject({ local_time: '2030-03-05T15:20:10', description: 'Not delivered (DIFFICULT TO ACCESS AREA)',
      stage: 'failed_attempt', stage_source: 'carrier_map' });
    expect(result.pickup_point).toBeUndefined();
    // Nobody signed for the parcel.
    expect(result).toMatchObject({ receiver_name: 'J*** D**', receiver_address: 'S*******', sender_name: 'EXAMPLE SHOP LTD' });
    expect(result).not.toHaveProperty('signed_by');
  });

  it('keeps a failed delivery\'s note as written, without an e-mail address', () => {
    for (const [info, description] of [['CALL 6900000000', 'Not delivered (CALL 6900000000)'], ['example@example.com', 'Not delivered'],
      ['-', 'Not delivered'], ['', 'Not delivered']] as const) {
      const payload = fixture('failed-attempt');
      payload.items[0]!.statusHistory[5]!.info = info;
      expect(parseAcs(payload, ATTEMPTED).events![1], info).toMatchObject({ description, stage: 'failed_attempt' });
    }
  });

  it('reads a refused parcel as a problem, not as a round that failed', () => {
    // The second reason is in ACS's Greek, from its web services document.
    for (const info of ['REFUSED BY J*** D**', 'ΑΡΝΗΣΗ ΧΡΕΩΣΗΣ']) {
      const payload = fixture('failed-attempt');
      payload.items[0]!.statusHistory[5]!.info = info;
      expect(parseAcs(payload, ATTEMPTED).events![1], info).toMatchObject({ description: `Not delivered (${info})`, stage: 'exception' });
    }
  });

  it('reads a parcel to be collected at the office as waiting there', () => {
    for (const info of ['ORDER FOR OFFICE PICKUP', 'ΕΝΤΟΛΗ ΠΑΡΑΛΑΒΗΣ ΑΠΟ ΓΡΑΦΕΙΟ']) {
      const payload = fixture('failed-attempt');
      payload.items[0]!.statusHistory[5]!.info = info;
      const result = parseAcs(payload, ATTEMPTED);
      expect(result, info).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: result.events![1]!.location,
        last_status_text: `Not delivered (${info})` });
      expect(result.pickup_point, info).toBeTruthy();
    }
  });

  it('reads a parcel its sender sends to a pickup point as on its way there', () => {
    const payload = fixture('failed-attempt');
    payload.items[0]!.statusHistory[5]!.info = "POINT PICKUP-SENDER'S REQUEST";
    const result = parseAcs(payload, ATTEMPTED);
    expect(result).toMatchObject({ current_stage: 'in_transit', last_status_text: "Not delivered (POINT PICKUP-SENDER'S REQUEST)" });
    expect(result).not.toHaveProperty('pickup_point');
  });

  it('keeps the estimated day only while the parcel moves and the day is still ahead', () => {
    const moving = fixture('failed-attempt');
    moving.items[0]!.statusHistory = moving.items[0]!.statusHistory.slice(0, 4);
    expect(parseAcs(moving, ATTEMPTED)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit',
      last_status_text: 'Arrival to', expected_delivery: '2030-03-06' });
    moving.items[0]!.expectedDeliveryDate = '2030-03-04T00:00:00';
    expect(parseAcs(moving, ATTEMPTED)).toMatchObject({ expected_delivery: null });
  });

  it("lets a delivery problem or return in the summary outrank the parcel's scans", () => {
    const returned = fixture('failed-attempt');
    returned.items[0]!.shipmentStatusId = 7;
    expect(parseAcs(returned, ATTEMPTED)).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Returned to sender' });
    const refused = fixture('failed-attempt');
    refused.items[0]!.shipmentStatusId = 1;
    refused.items[0]!.statusHistory = refused.items[0]!.statusHistory.slice(0, 5);
    expect(parseAcs(refused, ATTEMPTED)).toMatchObject({ current_stage: 'exception', last_status_text: 'Denial of delivery' });
  });

  it('leaves a summary awaiting resolution to the scan that says what went wrong', () => {
    const pending = fixture('failed-attempt');
    pending.items[0]!.shipmentStatusId = 9;
    expect(parseAcs(pending, ATTEMPTED)).toMatchObject({ current_stage: 'failed_attempt',
      last_status_text: 'Not delivered (DIFFICULT TO ACCESS AREA)' });
    pending.items[0]!.statusHistory = [];
    expect(parseAcs(pending, ATTEMPTED)).toMatchObject({ current_stage: 'exception', last_status_text: 'Pending', summary_only: true });
  });

  it('keeps a scan it cannot stage visible without moving the parcel', () => {
    const payload = fixture('failed-attempt');
    payload.items[0]!.statusHistory = [...payload.items[0]!.statusHistory.slice(0, 4),
      { controlPointDate: '2030-03-05T10:00:00', controlPoint: 'SAMPLEVILLE', description: 'Synthetic new scan', info: '-' }];
    const result = parseAcs(payload, ATTEMPTED);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Synthetic new scan' });
    expect(result.events![0]).toEqual({ local_time: '2030-03-05T10:00:00', description: 'Synthetic new scan', location: 'SAMPLEVILLE' });
  });

  it('names the recipient by the field that is not masked whole', () => {
    const named = (fields: Record<string, unknown>) => {
      const payload = fixture('compact');
      Object.assign(payload.items[0]!, fields);
      return parseAcs(payload, COMPACT);
    };
    const result = named({ recipientName: '*********', recipientAddress: '*********', recipient: 'JO*****NE EX****LE' });
    expect(result.receiver_name).toBe('JO*****NE EX****LE');
    expect(viewerText(result)).not.toMatch(/JO\*/);
    expect(named({ recipientName: 'J*** D**', recipient: 'JO*****NE' }).receiver_name).toBe('J*** D**');
    for (const recipient of ['-', '', '*********', null, true]) {
      expect(named({ recipientName: '*********', recipient }), JSON.stringify(recipient)).not.toHaveProperty('receiver_name');
    }
  });

  it('names the sender as the pickup scan does, unless it is masked or holds a contact', () => {
    const sent = (info: unknown) => {
      const payload = fixture('failed-attempt');
      Object.assign(payload.items[0]!, { sender: 'E*****E S***' });
      payload.items[0]!.statusHistory[0]!.info = info;
      return parseAcs(payload, ATTEMPTED);
    };
    expect(sent('EXAMPLE SHOP LTD').sender_name).toBe('EXAMPLE SHOP LTD');
    for (const info of ['E*****E S***', 'example@example.com', 'EXAMPLE 2100000000', '-', '', null]) {
      expect(sent(info), JSON.stringify(info)).not.toHaveProperty('sender_name');
    }
  });

  it("reads the shortened history without the steps still to come", () => {
    const result = parseAcs(fixture('compact'), COMPACT);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'At the ACS point',
      last_update_local: '2030-03-06T09:09:32', expected_delivery: '2030-03-06' });
    expect(result.events).toEqual([
      { local_time: '2030-03-06T09:09:32', description: 'At the ACS point', provider_code: '300', stage: 'in_transit', stage_source: 'carrier_map' },
      { local_time: '2030-03-04T19:23:00', description: 'At the ACS hub', provider_code: '200', stage: 'in_transit', stage_source: 'carrier_map' },
      // A pickup the history dates by day only.
      { local_time: '2030-03-04', description: 'Pick up', provider_code: '100', stage: 'accepted', stage_source: 'carrier_map' },
    ]);
  });

  it('reads a parcel collected from a locker in the shortened history, whose messages move nothing', () => {
    const payload = fixture('compact');
    Object.assign(payload.items[0]!, { shipmentStatusId: 4, statusHistory: [...payload.items[0]!.statusHistory.slice(0, 3),
      { controlPointDate: '2030-03-06T10:43:32', controlPoint: 'At the ACS Locker', controlPid: 400, info: 'The shipment was placed at ACS Locker, 36 SAMPLE STREET, SAMPLEVILLE.' },
      { controlPointDate: '2030-03-06T10:52:44', controlPoint: 'An update was sent via email, Viber, SMS', controlPid: 401, info: '' },
      { controlPointDate: '2030-03-07T20:46:51', controlPoint: 'Shipment delivery', controlPid: 500, info: 'J*** D**' },
      { controlPointDate: '2030-03-08T08:02:33', controlPoint: 'A service rating invitation was sent via Viber', controlPid: 501, info: '' }] });
    const result = parseAcs(payload, COMPACT);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', signed_by: 'J*** D**', last_status_text: 'Shipment delivery',
      pickup_point: 'ACS Locker, 36 SAMPLE STREET, SAMPLEVILLE' });
    expect(result.events!.slice(0, 4).map(({ provider_code, stage, stage_source, location }) => [provider_code, stage, stage_source, location])).toEqual([
      ['501', 'delivered', 'none', undefined], ['500', 'delivered', 'carrier_map', undefined], ['401', 'ready_for_pickup', 'none', undefined],
      ['400', 'ready_for_pickup', 'carrier_map', 'ACS Locker, 36 SAMPLE STREET, SAMPLEVILLE']]);
  });

  // The rows of a shortened history, by the day of March 2030 each came, with the summary's id.
  const steps = (summary: number, ...rows: (readonly [day: number, id: number, wording: string])[]) => {
    const payload = fixture('compact');
    Object.assign(payload.items[0]!, { shipmentStatusId: summary, statusHistory: rows.map(([day, controlPid, controlPoint]) =>
      ({ controlPointDate: `2030-03-${String(day).padStart(2, '0')}T10:20:30`, controlPoint, controlPid, info: '' })) });
    return parseAcs(payload, COMPACT);
  };
  const stages = (result: ReturnType<typeof steps>) => result.events!.map(({ stage, stage_source }) => [stage, stage_source]);

  it("reads a step by its wording, as its id only counts the parcel's steps", () => {
    const waiting = steps(8, [4, 100, 'Picked up from the sender'], [5, 200, 'At the Athens sorting hub'], [6, 300, 'At the responsible ACS store for delivery'],
      [7, 400, 'With the courier'], [7, 500, 'Delivery pending'], [8, 600, 'Ready for pickup']);
    expect(waiting).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', last_status_text: 'Ready for pickup' });
    expect(stages(waiting)).toEqual([['ready_for_pickup', 'carrier_map'], ['failed_attempt', 'carrier_map'], ['out_for_delivery', 'carrier_map'],
      ['in_transit', 'carrier_map'], ['in_transit', 'carrier_map'], ['accepted', 'carrier_map']]);
  });

  // The rows of a parcel the branch took to a locker, whose code is the branch's, and of its way back to the branch.
  const AT_BRANCH = { controlPointDate: '2030-03-06T07:35:42', controlPoint: 'At the delivery store', controlPid: 300,
    info: 'The shipment arrived at the ACS store and is being forwarded to the ACS Locker, Λεωφόρος Δοκιμής 109, Παράδειγμα.', controlPointCode: 'EX-2' };
  const AT_LOCKER = { controlPointDate: '2030-03-06T17:46:39', controlPoint: 'At the ACS Locker', controlPid: 400,
    info: 'The shipment was placed at ACS Locker, Λεωφόρος Δοκιμής 109, Παράδειγμα.', controlPointCode: '' };
  const BACK_AT_BRANCH = { controlPointDate: '2030-03-08T10:00:10', controlPoint: 'Ready for pickup', controlPid: 700,
    info: 'The shipment was returned from the ACS Locker to the ACS store and is available for collection.', controlPointCode: 'EX-2' };
  const HANDED_OVER = { controlPointDate: '2030-03-09T15:55:24', controlPoint: 'Shipment delivery', controlPid: 800, info: 'J*** D**', controlPointCode: '' };
  const LOCKER = 'ACS Locker Παράδειγμα\nΛεωφόρος Δοκιμής 109\n99902 Παράδειγμα';
  const BRANCH = 'ACS Παράδειγμα\nΟδός Δοκιμής 36 και Δείγματος 2\n99901 Παράδειγμα';
  const placed = (shipmentStatusId: number, ...statusHistory: Record<string, unknown>[]) => () => {
    const payload = fixture('compact');
    Object.assign(payload.items[0]!, { shipmentStatusId, statusHistory });
    return new Response(JSON.stringify(payload));
  };

  it("gives the address of the branch or locker a parcel waits at, or was collected from, by ACS's directory", async () => {
    for (const [answer, stage, point] of [
      [placed(8, AT_BRANCH, AT_LOCKER), 'ready_for_pickup', LOCKER], [placed(4, AT_BRANCH, AT_LOCKER, HANDED_OVER), 'delivered', LOCKER],
      [placed(8, AT_BRANCH, AT_LOCKER, BACK_AT_BRANCH), 'ready_for_pickup', BRANCH], [placed(4, AT_BRANCH, AT_LOCKER, BACK_AT_BRANCH, HANDED_OVER), 'delivered', BRANCH],
    ] as const) {
      await expect(carrier(site(answer)).track({ number: COMPACT })).resolves.toMatchObject({ current_stage: stage, pickup_point: point });
    }
    // The full history has the locker's own code.
    const fetcher = site(() => reply('delivered'));
    const instance = carrier(fetcher);
    await expect(instance.track({ number: DELIVERED })).resolves.toEqual({ ...parseAcs(fixture('delivered'), DELIVERED), pickup_point: LOCKER });
    expect(fetcher.mock.calls[2]).toMatchObject([ACS_POINTS, { headers: { 'X-Encrypted-Key': KEY, Origin: 'https://cyp.acscourier.net', 'Accept-Language': 'el-GR' } }]);
    // The directory is in hand for the next check, and recognition does not need it.
    await instance.track({ number: DELIVERED });
    await instance.recognize!(DELIVERED);
    expect(urls(fetcher).filter(url => url === ACS_POINTS)).toHaveLength(1);
  });

  it('asks the directory for no other parcel', async () => {
    for (const answer of [placed(8, AT_BRANCH), placed(8, AT_BRANCH, AT_LOCKER, { controlPointDate: '2030-03-07T09:00:00', controlPoint: 'With the courier', controlPid: 500 })]) {
      const fetcher = site(answer);
      expect(await carrier(fetcher).track({ number: COMPACT })).not.toHaveProperty('pickup_point');
      expect(urls(fetcher)).toEqual([ACS_PAGE, `${ACS_SEARCH}${COMPACT}`]);
    }
  });

  it('leaves the point as the history has it when the directory fails or does not hold it', async () => {
    const listed = (edit: (items: Record<string, unknown>[]) => void) => () => {
      const list = JSON.parse(text('branches')) as { items: Record<string, unknown>[] };
      edit(list.items);
      return new Response(JSON.stringify(list));
    };
    const others = [() => problem(429), () => new Response('{}'), () => new Response('<html>Maintenance</html>'),
      // Another code or address, and two lockers of one address that disagree about its postcode.
      listed(items => { items.splice(1, 4); }), listed(items => { items[1]!.stationId = 'EW'; items[3]!.storeAddress = 'Λεωφόρος Δοκιμής 109, 99903'; })];
    for (const [answer, point] of [[placed(8, AT_BRANCH, AT_LOCKER), 'ACS Locker, Λεωφόρος Δοκιμής 109, Παράδειγμα'], [placed(8, AT_LOCKER, BACK_AT_BRANCH), undefined]] as const) {
      for (const list of others) {
        const served = vi.fn<typeof fetch>(async input => String(input) === ACS_PAGE ? page() : String(input) === ACS_POINTS ? list() : answer());
        const result = await carrier(served).track({ number: COMPACT });
        expect(result.pickup_point).toBe(point);
        expect(result.current_stage).toBe('ready_for_pickup');
        expect(urls(served)).toContain(ACS_POINTS);
      }
    }
  });

  it("reads the directory's points by their codes and lockers by their lines, in Greece and Cyprus", () => {
    const points = parseAcsPoints(JSON.parse(text('branches')));
    expect(Object.fromEntries(points)).toEqual({
      'EX-1': 'ACS Παράδειγμα Βόρεια\nΟδός Δοκιμής 2\n99900 Παράδειγμα Βόρεια', 'EX-2': BRANCH,
      'EX-511': 'ACS Locker Παράδειγμα\nΟδός Δοκιμής 36 και Δείγματος 2\n99901 Παράδειγμα',
      'ACS Locker, Οδός Δοκιμής 36 και Δείγματος 2, Παράδειγμα': 'ACS Locker Παράδειγμα\nΟδός Δοκιμής 36 και Δείγματος 2\n99901 Παράδειγμα',
      'EX-512': LOCKER, 'EX-513': LOCKER, 'ACS Locker, Λεωφόρος Δοκιμής 109, Παράδειγμα': LOCKER,
      'EY-1': 'ACS EXAMPLE (Point)\nΛΕΩΦ. ΔΟΚΙΜΗΣ 7\n9901 EXAMPLE',
    });
  });

  it("places a step at a sorting hub in the hub's city", () => {
    const sorted = steps(8, [4, 100, 'Picked up from the sender'], [5, 200, 'At the Athens sorting hub'], [6, 201, 'At the Thessaloniki sorting hub'],
      [7, 300, 'At the responsible ACS store for delivery']);
    expect(sorted.events!.map((event) => event.location ?? null)).toEqual([null, 'Thessaloniki', 'Athens', null]);
  });

  it("reads a pending delivery as a failed one only after a courier's round", () => {
    const missed = [[6, 300, 'At the responsible ACS store for delivery'], [7, 400, 'With the courier'], [7, 500, 'Delivery pending']] as const;
    for (const summary of [8, 9]) {
      expect(steps(summary, ...missed), `${summary}`).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', last_status_text: 'Delivery pending' });
    }
    const early = [[6, 300, 'At the responsible ACS store for delivery'], [7, 400, 'Delivery pending']] as const;
    expect(stages(steps(8, ...early))[0]).toEqual(['in_transit', 'none']);
    expect(steps(8, ...early)).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Delivery pending' });
    // The summary says that the parcel awaits a resolution, and no scan says why.
    expect(steps(9, ...early)).toMatchObject({ current_stage: 'exception', last_status_text: 'Delivery pending' });
  });

  it("reads the steps after a return starts as the way back, and the delivery as the sender's", () => {
    const back = [[7, 400, 'With the courier'], [7, 500, 'Delivery pending'], [8, 600, 'Returning to the sender'], [9, 700, 'At the Athens sorting hub'],
      [10, 800, 'With the courier']] as const;
    const going = steps(6, ...back);
    expect(going).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Return in transit to sender' });
    expect(going.events!.slice(0, 3).map(({ stage, return_state }) => [stage, return_state])).toEqual([
      ['exception', 'under_way'], ['exception', 'under_way'], ['exception', undefined]]);
    expect(steps(6, ...back.slice(0, 3))).toMatchObject({ current_stage: 'exception', last_status_text: 'Returning to the sender' });
    const returned = steps(7, ...back, [11, 900, 'Shipment delivery'], [11, 901, 'A service rating invitation was sent via Viber']);
    expect(returned).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Returned to sender' });
    expect(stages(returned).slice(0, 2)).toEqual([['returned', 'none'], ['returned', 'carrier_map']]);
    expect(returned).not.toHaveProperty('signed_by');
    // The summary alone says whose delivery it was.
    expect(stages(steps(7, [7, 400, 'With the courier'], [8, 500, 'Shipment delivery']))[0]).toEqual(['returned', 'carrier_map']);
    const calledOff = steps(4, ...back, [11, 900, 'Shipment delivery']);
    expect(calledOff).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Shipment delivery' });
    expect(stages(calledOff).slice(0, 2)).toEqual([['delivered', 'carrier_map'], ['out_for_delivery', 'carrier_map']]);
  });

  it('names Skroutz Last Mile as the delivering carrier of a parcel handed to it, without a number', () => {
    const handed = [[4, 100, 'Picked up from the sender'], [5, 200, 'At the Athens sorting hub'], [6, 300, 'Handed over to Skroutz Last Mile']] as const;
    expect(steps(8, ...handed)).toMatchObject({ current_stage: 'in_transit', delivery_carrier: 'skroutz-last-mile' });
    const delivered = steps(4, ...handed, [7, 400, 'Delivered by Skroutz Last Mile']);
    expect(delivered).toMatchObject({ current_stage: 'delivered', delivery_carrier: 'skroutz-last-mile', last_status_text: 'Delivered by Skroutz Last Mile' });
    expect(delivered).not.toHaveProperty('delivery_tracking_number');
    expect(steps(8, handed[0], handed[1])).not.toHaveProperty('delivery_carrier');
  });

  it('answers a summary without scans, and reads an empty unknown reply as not found only with its note', () => {
    const summary = fixture('delivered');
    summary.items[0]!.statusHistory = [];
    expect(parseAcs(summary, DELIVERED)).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered',
      provider_code: '4', summary_only: true, last_update_local: null, events: [] });
    expect(() => parseAcs(fixture('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const greek = fixture('not-found');
    greek.items[0]!.notes = 'Η αποστολή δεν βρέθηκε';
    expect(() => parseAcs(greek, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const silent = fixture('not-found');
    silent.items[0]!.notes = '-';
    expect(() => parseAcs(silent, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('binds the reply to the whole requested number', () => {
    expect(() => parseAcs(fixture('delivered'), '9000000052')).toThrow(expect.objectContaining({ kind: 'schema' }));
    const twice = fixture('delivered');
    twice.items.push(twice.items[0]!);
    expect(() => parseAcs(twice, DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const undated = fixture('delivered');
    undated.items[0]!.statusHistory[3]!.controlPointDate = '04/03/2030 17:37';
    expect(() => parseAcs(undated, DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const unstated = fixture('delivered');
    delete (unstated.items[0] as Partial<Item>).shipmentStatusId;
    expect(() => parseAcs(unstated, DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseAcs({ items: {} }, DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('recognizes a known parcel and the explicit unknown reply with one lookup each', async () => {
    const fetcher = site(() => reply('delivered'), () => reply('not-found'));
    const instance = carrier(fetcher);
    await expect(instance.recognize!(DELIVERED)).resolves.toEqual({ known: true, lastActivityAt: null, lastActivityLocal: '2030-03-07T15:55:24', finished: true });
    await expect(instance.recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    await expect(instance.recognize!('900000001')).resolves.toEqual({ known: false });
    expect(urls(fetcher)).toEqual([ACS_PAGE, `${ACS_SEARCH}${DELIVERED}`, `${ACS_SEARCH}${UNKNOWN}`]);
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [404, 'transport'], [400, 'transport'], [503, 'maintenance']] as const)(
    'preserves HTTP %s from the search API as %s during retrieval and recognition', async (status, kind) => {
      const fetcher = site(() => problem(status));
      const instance = carrier(fetcher);
      await expect(instance.track({ number: DELIVERED })).rejects.toMatchObject({ kind });
      await expect(instance.recognize!(DELIVERED)).rejects.toMatchObject({ kind });
    });

  it('sends a throttled search once more a second and a half later, with the key it has', async () => {
    vi.useFakeTimers();
    const once = site(() => problem(429), () => reply('delivered'));
    const answer = carrier(once).track({ number: DELIVERED });
    await vi.advanceTimersByTimeAsync(1_499);
    expect(once).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await expect(answer).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(urls(once)).toEqual([ACS_PAGE, `${ACS_SEARCH}${DELIVERED}`, `${ACS_SEARCH}${DELIVERED}`, ACS_POINTS]);
    // Throttled again, it stays so; without time for the wait and a search, it is not sent again.
    const twice = site(() => problem(429));
    const failure = expect(carrier(twice).track({ number: DELIVERED })).rejects.toMatchObject({ kind: 'rate_limited' });
    await vi.advanceTimersByTimeAsync(1_500);
    await failure;
    expect(twice).toHaveBeenCalledTimes(3);
    const short = site(() => problem(429));
    await expect(carrier(short).track({ number: DELIVERED }, { budgetMs: 2_000 })).rejects.toMatchObject({ kind: 'rate_limited' });
    expect(short).toHaveBeenCalledTimes(2);
  });

  it('keeps a refused or changed tracking page apart from a missing parcel', async () => {
    const denied = '<HTML><HEAD><TITLE>Access Denied</TITLE></HEAD><BODY>Reference&#32;&#35;18&#46;0 https&#58;&#47;&#47;errors&#46;edgesuite&#46;net</BODY></HTML>';
    for (const [answer, kind] of [[() => new Response(denied, { status: 403 }), 'challenge'], [() => new Response(denied), 'challenge'],
      [() => new Response('<html><div id="app-root" publicToken=""></div></html>'), 'schema'], [() => problem(404), 'transport']] as const) {
      const fetcher = vi.fn<typeof fetch>(async () => answer());
      await expect(carrier(fetcher).track({ number: DELIVERED })).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(1);
    }
  });

  it('keeps blocked HTTP 200 replies and malformed JSON apart from missing parcels', async () => {
    for (const [body, kind] of [['<html><title>Access Denied</title></html>', 'challenge'], ['<html>Maintenance</html>', 'schema'],
      ['{"count":0,"items":[]}', 'schema']]) {
      const fetcher = site(() => new Response(body));
      await expect(carrier(fetcher).recognize!(DELIVERED)).rejects.toMatchObject({ kind });
    }
  });

  it('is asked about ten checked digits only for a lookup from Greece or Cyprus, or when a provider names it', () => {
    // The first nine digits modulo 7 give the tenth, as on Geniki Taxydromiki vouchers and DHL Express waybills.
    const number = '1234567891';
    for (const countryHint of ['GR', 'CY']) expect(recognitionAskedCarriers(number, { countryHint }), countryHint).toContain('acs-courier');
    expect(recognitionAskedCarriers(number, { countryHint: 'DE', hint: 'acs-courier' })).toContain('acs-courier');
    for (const countryHint of [undefined, 'DE', 'US']) {
      expect(recognitionCandidates(number, { countryHint }).map(({ carrier }) => carrier), `${countryHint}`).not.toContain('acs-courier');
    }
  });

  it('rejects numbers ACS does not issue and pre-aborted lookups without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['900000001', '90000000155', 'AB90000001']) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: DELIVERED }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('ends a hanging read inside the caller’s budget', async () => {
    const fetcher = vi.fn<typeof fetch>((_input, init) => new Promise((_resolve, reject) => {
      const signal = init?.signal;
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    await expect(carrier(fetcher).track({ number: DELIVERED }, { budgetMs: 20.5 })).rejects.toThrow();
    // A busy runner can spend the budget before the request starts; a request that did start was aborted.
    expect(fetcher.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('routes a parcel filed under ACS Courier to the adapter and keeps its wall clocks', async () => {
    const fetcher = site(() => reply('delivered'));
    const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: DELIVERED, carrier: 'acs-courier' }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: 'acs-courier', source: 'acs-courier', result: { current_stage: 'delivered' } });
    expect(answer.result.events[0]).toMatchObject({ local_time: '2030-03-07T15:55:24' });
    expect(urls(fetcher)).toEqual([ACS_PAGE, `${ACS_SEARCH}${DELIVERED}`, ACS_POINTS]);
  });
});

describe('ACS Courier status vocabulary', () => {
  it('records every wording and code the map knows with the stage the adapter gives it', () => {
    for (const entry of statuses.entries) {
      const code = 'code' in entry && entry.code ? entry.code : null;
      expect(statusMap.stage(code, entry.wording.toLowerCase()), entry.wording).toBe('stage' in entry ? entry.stage : undefined);
    }
    expect(statusMapAnswer({ carrier: 'acs-courier', providerCode: null, description: 'Departure to destination EXAMPLE 2' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'acs-courier', providerCode: null, description: 'Pick-up' })).toEqual({ kind: 'mapped', stage: 'accepted' });
    expect(statusMapAnswer({ carrier: 'acs-courier', providerCode: null, description: 'SENT NOTIFICATION' })).toMatchObject({ kind: 'intentional_gap' });
    expect(statusMapAnswer({ carrier: 'acs-courier', providerCode: '400', description: 'Out for delivery' })).toMatchObject({ kind: 'intentional_gap' });
    // The shortened history gives its round, its second hub and its messages an id too.
    expect(statusMapAnswer({ carrier: 'acs-courier', providerCode: '400', description: 'With the courier' })).toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
    expect(statusMapAnswer({ carrier: 'acs-courier', providerCode: '201', description: 'Synthetic hub' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // The id only counts steps, so it stages no wording from the fourth on.
    expect(statusMap.stage('600', 'ready for pickup')).toBe('ready_for_pickup');
    expect(statusMap.stage('600', 'synthetic step')).toBeUndefined();
    expect(statusMap.startsReturn!('700', 'returning to the sender')).toBe(true);
    expect(statusMap.startsReturn!('500', 'shipment delivery')).toBe(false);
    expect(statusMapAnswer({ carrier: 'acs-courier', providerCode: '401', description: 'An update was sent via Viber' })).toMatchObject({ kind: 'intentional_gap' });
    expect(statusMapAnswer({ carrier: 'acs-courier', providerCode: '8', description: 'In Transit' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'acs-courier', providerCode: null, description: 'Synthetic scan' })).toEqual({ kind: 'unknown' });
  });
});
