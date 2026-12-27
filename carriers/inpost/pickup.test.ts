import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, InpostTracker, parseInpostTrackingResponse } from './adapter.js';
import { needsInpostPickup, parseInpostPickup, parseInpostPoint, placeInpostWait } from './pickup.js';

const NUMBER = '649999999999999999999980';
const hub = () => JSON.parse(readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8'));
const shipx = () => JSON.parse(readFileSync(new URL('./fixtures/shipx-collected.json', import.meta.url), 'utf8'));
const HUB_URL = `https://inposteasy.com/api/tracking/${NUMBER}?language=en`;
const SHIPX_URL = `https://api-shipx-pl.easypack24.net/v1/tracking/${NUMBER}`;
const POINT = 'EXA001\nExample Street 1\n00-000 Exampletown';

describe('InPost ShipX pickup enrichment', () => {
  it('projects only the identity-bound target point for a confirmed collection', () => {
    const history = parseInpostTrackingResponse(hub(), NUMBER);
    expect(parseInpostPickup(shipx(), NUMBER, history)).toBe(POINT);
    const readyHub = hub(); readyHub.status = 'LMD.1004'; readyHub.trackingDetails.pop();
    const readyShipx = shipx(); readyShipx.status = 'ready_to_pickup'; readyShipx.tracking_details.shift();
    expect(parseInpostPickup(readyShipx, NUMBER, parseInpostTrackingResponse(readyHub, NUMBER))).toBe(POINT);
    const publicPoint = shipx(); publicPoint.service = 'inpost_locker_customer_service_point'; publicPoint.custom_attributes.target_machine_detail.type = ['pok', 'pop'];
    expect(parseInpostPickup(publicPoint, NUMBER, history)).toBe(POINT);
    expect(JSON.stringify({ pickup_point: parseInpostPickup(shipx(), NUMBER, history) })).not.toContain('PRIVATE');
    expect(history.expected_delivery).toBeNull();
    // An Italian point whose street holds the whole address, and the house number once more.
    const twice = shipx();
    twice.custom_attributes.target_machine_detail.address = { line1: 'Via Esempio, 1, 00999 Example, Metropolitan City of Example, Italy 1', line2: '00999 Esempio' };
    expect(parseInpostPickup(twice, NUMBER, history)).toBe('EXA001\nVia Esempio, 1\n00999 Esempio');
  });

  it('keeps the point once a reminder of the waiting parcel is sent, and after the collection that follows it', () => {
    const reminder = { status: 'pickup_reminder_sent', origin_status: 'PRS', datetime: '2026-05-03T21:00:00.000+02:00' };
    const waitingHub = hub(); waitingHub.trackingDetails.pop();
    Object.assign(waitingHub, { status: 'LMD.9001', statusTitle: 'Reminder of a waiting parcel' });
    waitingHub.trackingDetails.push({ status: 'LMD.9001', statusTitle: 'Reminder of a waiting parcel', datetime: '2026-05-03T21:00:00.951+02:00', place: 'Exampletown (DE)' });
    const waiting = shipx(); waiting.status = 'pickup_reminder_sent'; waiting.tracking_details.splice(0, 1, reminder);
    const history = parseInpostTrackingResponse(waitingHub, NUMBER);
    expect(history.current_stage).toBe('ready_for_pickup');
    expect(parseInpostPickup(waiting, NUMBER, history)).toBe(POINT);
    const collected = shipx(); collected.tracking_details.splice(1, 0, reminder);
    expect(parseInpostPickup(collected, NUMBER, parseInpostTrackingResponse(hub(), NUMBER))).toBe(POINT);
    // The reminder left at an address is a failed visit: nothing waits at a point.
    const visit = shipx(); visit.status = 'pickup_reminder_sent_address'; visit.tracking_details[0] = { ...reminder, status: 'pickup_reminder_sent_address' };
    expect(parseInpostPickup(visit, NUMBER, history)).toBeUndefined();
  });

  it("counts a locker's last moment from InPost's reminder", () => {
    const waiting = (country: string, ...scans: [string, string][]) => {
      const payload = hub();
      payload.destination = { countryCode: country };
      payload.status = scans.at(-1)![0];
      payload.trackingDetails = [['LMD.1001', '2026-05-01T07:00:00.000+02:00'], ...scans]
        .map(([status, datetime]) => ({ status, statusTitle: status, datetime, place: 'Exampletown (PL)' }));
      return parseInpostTrackingResponse(payload, NUMBER).pickup_deadline;
    };
    const locker: [string, string] = ['LMD.1005', '2026-05-01T09:33:00.000+02:00'];
    const reminder: [string, string] = ['LMD.9001', '2026-05-02T21:33:00.951+02:00'];
    expect(waiting('PL', locker, reminder)).toMatch(/^2026-05-03T09:33:00(?:\.951)?\+02:00$/);
    expect(waiting('GB', locker, ['LMD.9001', '2026-05-03T09:33:00.000+02:00'])).toBe('2026-05-04T09:33:00+02:00');
    // Two days after the parcel came, the reminder of a Polish locker with opening hours leaves a day too.
    expect(waiting('PL', locker, ['LMD.9001', '2026-05-03T09:33:00.000+02:00'])).toBe('2026-05-04T09:33:00+02:00');
    // A paid extension is reminded of again.
    expect(waiting('PL', locker, reminder, ['LMD.9001', '2026-05-03T21:33:00.000+02:00'])).toBe('2026-05-04T09:33:00+02:00');
    // Before a reminder, Poland's terms: 48 hours in a locker, none counted for a shop, a temporary locker or another country.
    expect(waiting('PL', locker)).toBe('2026-05-03T09:33:00+02:00');
    expect(waiting('GB', locker)).toBeUndefined();
    expect(waiting('IT', locker)).toBeUndefined();
    expect(waiting('PL', ['LMD.1004', locker[1]])).toBeUndefined();
    expect(waiting('PL', ['LMD.9012', locker[1]])).toBeUndefined();
    expect(waiting('PL', locker, ['LMD.9002', '2026-05-03T09:33:00.000+02:00'])).toBeUndefined();
    // A shop, a temporary locker, another country, and a wait that is over.
    expect(waiting('PL', ['LMD.1004', locker[1]], reminder)).toBeUndefined();
    expect(waiting('PL', ['LMD.9012', locker[1]], reminder)).toBeUndefined();
    expect(waiting('IT', locker, reminder)).toBeUndefined();
    expect(waiting('PL', locker, reminder, ['LMD.9002', '2026-05-03T09:33:00.000+02:00'])).toBeUndefined();
    expect(waiting('PL', locker, reminder, ['EOL.1001', '2026-05-03T08:00:00.000+02:00'])).toBeUndefined();
  });

  it('takes the whole second ShipX writes for the scan the hub times to the millisecond', () => {
    const history = parseInpostTrackingResponse(hub(), NUMBER);
    const at = (last_update: string) => parseInpostPickup(shipx(), NUMBER, { ...history, last_update });
    expect(at('2026-05-04T10:00:00.884+02:00')).toBe(POINT);
    // A second later it is another scan, which ShipX does not have yet.
    expect(at('2026-05-04T10:00:01.000+02:00')).toBeUndefined();
  });

  it("asks InPost Italy's ShipX about a parcel for Italy", async () => {
    const italian = hub(); italian.destination = { countryCode: 'IT' };
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async input => Response.json(String(input) === HUB_URL ? italian : shipx()));
    await expect(new InpostTracker({ fetcher }).fetch(NUMBER)).resolves.toMatchObject({ destination_country: 'IT', pickup_point: POINT });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([HUB_URL, `https://api-shipx-it.easypack24.net/v1/tracking/${NUMBER}`]);
  });

  it('rejects the whole wrong identity and suppresses stale or differently progressed points', () => {
    const history = parseInpostTrackingResponse(hub(), NUMBER);
    for (const returned of [undefined, {}, `${NUMBER}OTHER`, `${NUMBER}${' '.repeat(100)}OTHER`]) {
      const value = shipx(); value.tracking_number = returned;
      expect(() => parseInpostPickup(value, NUMBER, history)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    const wrong = shipx(); wrong.status = 'returned_to_sender'; wrong.tracking_details[0].status = 'returned_to_sender';
    expect(parseInpostPickup(wrong, NUMBER, history)).toBeUndefined();
    const stale = shipx(); stale.tracking_details[0].datetime = '2026-05-02T10:00:00+02:00';
    expect(parseInpostPickup(stale, NUMBER, history)).toBeUndefined();
    const noClock = shipx(); noClock.tracking_details[0].datetime = '2026-05-04T10:00:00';
    expect(parseInpostPickup(noClock, NUMBER, history)).toBeUndefined();
    const mismatchedPoint = shipx(); mismatchedPoint.custom_attributes.target_machine_id = 'OTHER';
    expect(parseInpostPickup(mismatchedPoint, NUMBER, history)).toBeUndefined();
  });

  it('excludes door deliveries, returns, future points and uncertain collection histories', () => {
    const history = parseInpostTrackingResponse(hub(), NUMBER);
    for (const stage of ['returned', 'return_started', 'in_transit', 'out_for_delivery', undefined]) {
      expect(needsInpostPickup({ ...history, current_stage: stage })).toBe(false);
      expect(parseInpostPickup(shipx(), NUMBER, { ...history, current_stage: stage })).toBeUndefined();
    }
    const door = { ...history, events: history.events?.map((event, index) => index === 1 ? { ...event, stage: 'out_for_delivery' } : event) };
    expect(needsInpostPickup(door)).toBe(false);
    const unknown = shipx(); unknown.tracking_details[1].status = 'new_unknown';
    expect(parseInpostPickup(unknown, NUMBER, history)).toBeUndefined();
    const courier = shipx(); courier.service = 'inpost_courier_standard';
    expect(parseInpostPickup(courier, NUMBER, history)).toBeUndefined();
    const sentOut = shipx(); sentOut.tracking_details[1].status = 'out_for_delivery';
    expect(parseInpostPickup(sentOut, NUMBER, history)).toBeUndefined();
  });

  it.each(['-99:00', '-02:99', '+14:01', '+24:00'])('rejects malformed offset %s in either freshness clock', offset => {
    const history = parseInpostTrackingResponse(hub(), NUMBER);
    const source = shipx(); source.tracking_details[0].datetime = `2026-05-04T10:00:00${offset}`;
    expect(parseInpostPickup(source, NUMBER, history)).toBeUndefined();
    expect(parseInpostPickup(shipx(), NUMBER, { ...history, last_update: `2026-05-04T10:00:00${offset}` })).toBeUndefined();
    const malformedHub = hub(); malformedHub.trackingDetails.at(-1).datetime = `2026-05-04T10:00:00${offset}`;
    const parsed = parseInpostTrackingResponse(malformedHub, NUMBER);
    expect(parsed.events?.some(event => event.stage === 'delivered')).toBe(false);
    expect(parsed.delivered_at).toBeUndefined();
    expect(needsInpostPickup(parsed)).toBe(false);
  });

  it('retains all hub scans while adding the optional point through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async input => Response.json(String(input) === HUB_URL ? hub() : shipx()));
    const result = await new InpostTracker({ fetcher, userAgent: 'Synthetic host' }).fetch(NUMBER);
    // The wait and the collection stand where the locker does; the scans before them keep their place alone.
    const history = parseInpostTrackingResponse(hub(), NUMBER);
    expect(result).toEqual({ ...history, pickup_point: POINT, events: history.events!.map((event) => (
      event.stage === 'ready_for_pickup' || event.stage === 'delivered' ? { ...event, point: { latitude: 50, longitude: 20 } } : event)) });
    expect(result.events!.filter((event) => event.point)).toHaveLength(2);
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([HUB_URL, SHIPX_URL]);
    for (const [, init] of fetcher.mock.calls) {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      expect(new Headers(init?.headers).get('User-Agent')).toBe('Synthetic host');
    }
  });

  it('places only the newest wait, and only with a usable position', () => {
    const scan = (stage: string, stage_source = 'carrier_map') => ({ stage, stage_source, description: stage });
    const history = { events: [scan('ready_for_pickup'), scan('in_transit', 'none'), scan('ready_for_pickup'), scan('in_transit'), scan('ready_for_pickup')] };
    const placed = structuredClone(history);
    placeInpostWait(shipx(), placed);
    expect(placed.events.map((event) => 'point' in event)).toEqual([true, false, true, false, false]);
    for (const location of [undefined, null, {}, { latitude: 0, longitude: 0 }, { latitude: 'north', longitude: 20 }]) {
      const reply = shipx(); reply.custom_attributes.target_machine_detail.location = location;
      const same = structuredClone(history);
      placeInpostWait(reply, same);
      expect(same).toEqual(history);
    }
  });

  it.each([404, 429, 503])('keeps the complete hub answer when ShipX returns HTTP %s', async status => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async input => String(input) === HUB_URL ? Response.json(hub()) : new Response('Unavailable', { status }));
    await expect(new InpostTracker({ fetcher }).fetch(NUMBER)).resolves.toEqual(parseInpostTrackingResponse(hub(), NUMBER));
  });

  it('keeps hub history for wrong identity and malformed ShipX bodies', async () => {
    const value = shipx(); value.tracking_number = '640000000000000000000002';
    for (const body of [JSON.stringify(value), '<html>Challenge</html>', '{}']) {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async input => String(input) === HUB_URL ? Response.json(hub()) : new Response(body));
      await expect(new InpostTracker({ fetcher }).fetch(NUMBER)).resolves.toEqual(parseInpostTrackingResponse(hub(), NUMBER));
    }
  });

  it('recognizes from hub history alone and skips pickup I/O on a small remaining budget', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json(hub()));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER, env: {} });
    await expect(instance.recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    await expect(instance.track({ number: NUMBER }, { budgetMs: 200 })).resolves.toEqual(parseInpostTrackingResponse(hub(), NUMBER));
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('stops optional retrieval on caller cancellation', async () => {
    const controller = new AbortController();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      if (String(input) === HUB_URL) return Response.json(hub());
      return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true }));
    });
    const task = new InpostTracker({ fetcher }).fetch(NUMBER, { signal: controller.signal });
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    controller.abort(new Error('Synthetic cancellation'));
    await expect(task).rejects.toThrow('Synthetic cancellation');
  });

  it('returns hub history within the budget when optional retrieval never answers', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      if (String(input) === HUB_URL) return Response.json(hub());
      return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true }));
    });
    await expect(new InpostTracker({ fetcher }).fetch(NUMBER, { budgetMs: 800 })).resolves.toEqual(parseInpostTrackingResponse(hub(), NUMBER));
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

describe('When the locker or shop a parcel waits at is open', () => {
  const POINTS_URL = 'https://api-pl-points.easypack24.net/v1/points/POP-EXA1';
  const WHOLE_DAY = [['00:00', '24:00']];
  const waitingHub = (country = 'PL') => {
    const payload = hub(); payload.status = 'LMD.1004'; payload.trackingDetails.pop(); payload.destination = { countryCode: country };
    return payload;
  };
  const waitingAt = (point: Record<string, unknown> = {}) => {
    const payload = shipx(); payload.status = 'ready_to_pickup'; payload.tracking_details.shift();
    Object.assign(payload.custom_attributes.target_machine_detail, point);
    if (point.name) payload.custom_attributes.target_machine_id = point.name;
    return payload;
  };
  const listed = (more: Record<string, unknown> = {}) => ({ name: 'POP-EXA1', status: 'Operating', opening_hours: 'PN-PT 08-18 WT 08-12 14-18 SB 08-00', location_247: false,
    operating_hours_extended: { customer: { monday: [{ start: 480, end: 1080 }], tuesday: [{ start: 480, end: 720 }, { start: 840, end: 1080 }],
      wednesday: [{ start: 480, end: 1080 }], thursday: [{ start: 480, end: 1080 }], friday: [{ start: 480, end: 1080 }], saturday: [{ start: 480, end: 1440 }], sunday: [] } }, ...more });
  const DAY = [['08:00', '18:00']];
  const WEEK = [DAY, [['08:00', '12:00'], ['14:00', '18:00']], DAY, DAY, DAY, [['08:00', '24:00']], []];
  const answering = (replies: { hub?: unknown; shipx: unknown; point?: (signal?: AbortSignal | null) => Response | Promise<Response> }) => vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
    if (String(input) === HUB_URL) return Response.json(replies.hub ?? waitingHub());
    return String(input).includes('-points.') ? replies.point!(init?.signal) : Response.json(replies.shipx);
  });

  it('is told by the reply itself for a locker that never closes', async () => {
    const fetcher = answering({ shipx: waitingAt() });
    const result = await new InpostTracker({ fetcher }).fetch(NUMBER);
    expect(result.pickup_hours).toEqual({ time_zone: 'Europe/Warsaw', read_at: expect.any(String), week: Array(7).fill(WHOLE_DAY) });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("is read by the point's name from the public list for any other, once a day", async () => {
    const fetcher = answering({ shipx: waitingAt({ name: 'POP-EXA1', opening_hours: 'PN-PT 08-18 SB 08-00' }), point: () => Response.json(listed()) });
    const tracker = new InpostTracker({ fetcher });
    const result = await tracker.fetch(NUMBER);
    expect(result).toMatchObject({ pickup_point: 'POP-EXA1\nExample Street 1\n00-000 Exampletown', pickup_hours: { time_zone: 'Europe/Warsaw', week: WEEK } });
    await tracker.fetch(NUMBER);
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([HUB_URL, SHIPX_URL, POINTS_URL, HUB_URL, SHIPX_URL]);
  });

  it("asks InPost Italy's list about a point there, whose clock it keeps, and no list about another country's", async () => {
    const at = { name: 'POP-EXA1', opening_hours: null };
    const italian = answering({ hub: waitingHub('IT'), shipx: waitingAt(at), point: () => Response.json(listed({ opening_hours: null, location_247: true, operating_hours_extended: { customer: null } })) });
    await expect(new InpostTracker({ fetcher: italian }).fetch(NUMBER)).resolves.toMatchObject({ pickup_hours: { time_zone: 'Europe/Rome', week: Array(7).fill(WHOLE_DAY) } });
    expect(String(italian.mock.calls.at(-1)![0])).toBe('https://api-it-points.easypack24.net/v1/points/POP-EXA1');
    const abroad = answering({ hub: waitingHub('NL'), shipx: waitingAt(at) });
    expect((await new InpostTracker({ fetcher: abroad }).fetch(NUMBER)).pickup_hours).toBeUndefined();
    expect(abroad).toHaveBeenCalledTimes(2);
  });

  it('is not asked for a collected parcel, nor in recognition', async () => {
    const collected = shipx(); Object.assign(collected.custom_attributes, { target_machine_id: 'POP-EXA1' }); Object.assign(collected.custom_attributes.target_machine_detail, { name: 'POP-EXA1', opening_hours: null });
    const fetcher = answering({ hub: hub(), shipx: collected });
    const result = await new InpostTracker({ fetcher }).fetch(NUMBER);
    expect(result.pickup_point).toContain('POP-EXA1');
    expect(result.pickup_hours).toBeUndefined();
    expect(fetcher).toHaveBeenCalledTimes(2);
    const waiting = answering({ shipx: waitingAt({ name: 'POP-EXA1', opening_hours: null }) });
    await adapter({ fetcher: waiting, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER, env: {} }).recognize!(NUMBER);
    expect(waiting).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an unknown point', () => new Response('{"status":404,"key":"point_not_found"}', { status: 404 })],
    ['a refusal', () => new Response('Unavailable', { status: 503 })],
    ['a page', () => new Response('<html>Challenge</html>')],
    ['another point', () => Response.json(listed({ name: 'POP-EXA10' }))],
    ['a list that never answers', (signal?: AbortSignal | null) => new Promise<Response>((_resolve, reject) => signal?.addEventListener('abort', () => reject(signal.reason as Error), { once: true }))],
  ])('leaves the history and the point as they are after %s', async (_name, point) => {
    const fetcher = answering({ shipx: waitingAt({ name: 'POP-EXA1', opening_hours: 'PN-PT 08-18' }), point });
    const result = await new InpostTracker({ fetcher }).fetch(NUMBER, { budgetMs: 1_200 });
    expect(result.pickup_point).toBe('POP-EXA1\nExample Street 1\n00-000 Exampletown');
    expect(result.pickup_hours).toBeUndefined();
    expect(result.events).toHaveLength(parseInpostTrackingResponse(waitingHub(), NUMBER).events!.length);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('tells nothing the list leaves in doubt', () => {
    const read = (more: Record<string, unknown>) => parseInpostPoint(listed(more), 'POP-EXA1');
    expect(read({})).toEqual(WEEK);
    expect(read({ location_247: true, opening_hours: 'PN-ND CZYNNE 24H' })).toEqual(Array(7).fill(WHOLE_DAY));
    // Marked as never closing, with other hours or a note in words.
    expect(read({ location_247: true, opening_hours: 'Lun-Dom: 9:00-20:30' })).toBeNull();
    expect(read({ location_247: true, opening_hours: 'orario ridotto' })).toBeNull();
    expect(read({ status: 'Disabled' })).toBeNull();
    // An Italian shop's words, the same as its list, none, other times, and those of the summer.
    expect(read({ opening_hours: 'Lun-Ven: 8:00 - 18:00 Mar: 08.00 - 12.00 - 14:00 - 18:00 Sab: 08:00 - 23:59' })).toEqual(WEEK);
    expect(read({ opening_hours: null })).toEqual(WEEK);
    expect(read({ opening_hours: 'Lun-Sab: 08:30 - 18:00' })).toBeNull();
    expect(read({ opening_hours: 'orario estivo 08-18 08-12 14-18 08-24' })).toBeNull();
    // Days that contradict the words, though each of the times stands on another day.
    const [open, morning, afternoon] = [{ start: 450, end: 1170 }, { start: 450, end: 750 }, { start: 870, end: 1170 }];
    const [noon, through] = [[morning, afternoon], [open]];
    const days = { monday: through, tuesday: through, wednesday: through, thursday: through, friday: through, saturday: noon, sunday: [] };
    expect(read({ opening_hours: 'Lun-Sab: 7:30 - 12:30 - 14:30 - 19:30', operating_hours_extended: { customer: days } })).toBeNull();
    expect(read({ opening_hours: 'Lun-Ven: 7:30 - 19:30 Sab: 7:30 - 12:30 - 14:30 - 19:30', operating_hours_extended: { customer: days } })).toHaveLength(7);
    // A day the words leave out, listed with the times of another, and days named one by one.
    const [closed, short] = [[], [{ start: 540, end: 780 }]];
    const all = (...customer: unknown[]) => ({ customer: Object.fromEntries(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map((day, index) => [day, customer[index]])) });
    expect(read({ opening_hours: 'Lun-Ven: 7:30 - 19:30', operating_hours_extended: all(through, through, through, through, through, through, closed) })).toBeNull();
    expect(read({ opening_hours: 'Lun-Ven: 7:30 - 19:30 Sab: 9:00 - 13:00', operating_hours_extended: all(through, through, through, through, through, short, short) })).toBeNull();
    expect(read({ opening_hours: 'Lun-Mar-Mer-Gio-Ven: 7:30 - 19:30 Sab: 9:00 - 13:00', operating_hours_extended: all(through, through, through, through, through, short, closed) })).toHaveLength(7);
    const none = { opening_hours: null };
    for (const operating_hours_extended of [null, [], {}, { customer: null }, { customer: [] }, { customer: {} }, { customer: { monday: [], sunday: [] } }, { customer: { monday: 'open' } }]) {
      expect(read({ ...none, operating_hours_extended })).toBeNull();
    }
    // A day in another form is not told; the others stand.
    expect(read({ ...none, operating_hours_extended: { customer: { monday: [{ start: 480, end: 1080 }], tuesday: [{ start: '8', end: 1080 }], wednesday: [null], thursday: [{ start: 1080, end: 480 }], friday: null, saturday: [] } } }))
      .toEqual([DAY, null, null, null, null, [], null]);
  });
});
