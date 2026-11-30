import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LION_QUEEN_API, LionQueenTracker } from './adapter.js';
import { normalizeLionQueenNumber, parseLionQueen } from './parser.js';
import { lionQueenEnglish, lionQueenLeg, lionQueenStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// ParcelPanel's public sample, the Colissimo number Lion Queen handed the parcel to; its transfer number; a string it does not hold.
const NUMBER = '6A07057876114';
const TRANSFER = 'WEYFRAAC00010619P';
const UNKNOWN = 'QQZZ12345';
type Order = Record<string, unknown> & { items: { trackingDescription: string; trackingTime: string }[] };
const raw = (name: 'delivered' | 'not-found') => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const fixture = (name: 'delivered' | 'not-found') => JSON.parse(raw(name)) as { code: number; data: Order[] } & Record<string, unknown>;
const changed = (change: (order: Order, reply: { data: Order[] } & Record<string, unknown>) => void) => {
  const reply = fixture('delivered');
  change(reply.data[0]!, reply);
  return reply;
};
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'application/json' }, ...init });

describe('Lion Queen tracking lookup', () => {
  it('posts the whole number as the tracking page does, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(raw('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new LionQueenTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 6a 0705 7876 114 ', { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LION_QUEEN_API);
    expect(LION_QUEEN_API).toBe('http://120.77.151.112:16832/ws/track/api/for/company');
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), headers: {
      'Content-Type': 'application/json', 'User-Agent': 'SyntheticHost/1.0',
    } });
    expect(JSON.parse(String(init!.body))).toEqual({ orderNumberList: [NUMBER] });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'lion-queen', step: 'direct', outcome: 'ok' }));
  });

  it("reads the sample newest first, each row on the clock of where it happened, with Colissimo's number for La Poste", () => {
    const result = parseLionQueen(fixture('delivered'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Votre colis est livré à votre gardien ou à laccueil.', last_update: null, last_update_local: '2026-07-29T09:56:28',
      expected_delivery: null, destination_country: 'FR', delivery_carrier: 'la-poste', delivery_tracking_number: NUMBER });
    expect(result).not.toHaveProperty('canonical_tracking_number');
    expect(result.events!.map((event) => [event.local_time, event.time ?? null, event.location ?? null, event.stage, event.description]))
      .toEqual([
        ['2026-07-29T09:56:28', null, 'FR', 'delivered', 'Votre colis est livré à votre gardien ou à laccueil.'],
        ['2026-07-29T07:28:16', null, 'FR', 'out_for_delivery', 'Votre colis est sur son site de distribution. Nous le préparons pour le mettre en livraison.'],
        ['2026-07-29T05:15:30', null, 'FR', 'in_transit', 'Votre Colissimo est en cours de traitement sur le site de tri local.'],
        ['2026-07-28T18:03:12', null, 'FR', 'in_transit', 'Votre colis est en transit sur nos plateformes logistiques.'],
        ['2026-07-28T18:02:24', null, 'FR', 'in_transit', 'Votre Colissimo est en cours de traitement sur le site de tri local.'],
        ['2026-07-28T15:02:15', null, 'FR', 'in_transit', 'Votre colis est en transit sur nos plateformes logistiques.'],
        // On France's clock: on China's, the flight would land four and a half hours after taking off.
        ['2026-07-19T16:35:00', '2026-07-19T16:35:00+02:00', null, 'customs', 'Notified customs broker for pickup.'],
        ['2026-07-19T10:30:00', '2026-07-19T10:30:00+02:00', null, 'in_transit', 'Arrived at the airport.'],
        ['2026-07-19T05:55:00', null, 'CN', 'in_transit', 'Departed from the airport.'],
        ['2026-07-17T23:00:00', null, 'CN', 'in_transit', 'Receipt of goods at the cargo terminal.'],
        ['2026-07-17T21:00:00', null, 'CN', 'in_transit', 'Customs clearance has been released.'],
        ['2026-07-16T13:54:28', null, 'CN', 'in_transit', 'Delivery of warehouses for customs clearance.'],
        ['2026-07-16T11:54:28', null, 'CN', 'in_transit', 'Flight Manifested.'],
        ['2026-07-15T15:06:19', null, 'CN', 'in_transit', 'Warehouse operations completed and scheduled for shipment.'],
        ['2026-07-15T09:46:54', null, 'CN', 'accepted', 'Goods Receipt.'],
        ['2026-07-13T10:10:59', null, 'FR', 'registered', 'Votre Colissimo va bientôt nous être confié ! Il est en cours de préparation chez votre expéditeur.'],
      ]);
    expect(result.events![6]).toMatchObject({ time_zone: 'Europe/Paris', time_zone_basis: 'destination' });
  });

  it("never lets the customer's order number, the transfer number or the status code reach the result", () => {
    const result = parseLionQueen(changed((order) => {
      order.orderNumber = 'ORDERREF0000001';
      order.status = 987654;
    }), NUMBER);
    expect(JSON.stringify(result)).not.toMatch(/ORDERREF|987654|WEYF/);
    // Nor as the last mile's number when the record has none of its own.
    const bare = parseLionQueen(changed((order) => { order.orderNumber = 'ORDERREF0000001'; order.trackingNumber = 'ORDERREF0000001'; }), NUMBER);
    expect(bare).not.toHaveProperty('delivery_tracking_number');
    expect(JSON.stringify(bare)).not.toMatch(/ORDERREF/);
  });

  it('answers to the transfer number too, and names La Poste only for a Colissimo number', () => {
    expect(parseLionQueen(changed((order) => { order.searchNumber = TRANSFER; }), TRANSFER))
      .toMatchObject({ current_stage: 'delivered', delivery_carrier: 'la-poste', delivery_tracking_number: NUMBER });
    const partner = (trackingNumber: unknown) => {
      const result = parseLionQueen(changed((order) => { order.searchNumber = TRANSFER; order.trackingNumber = trackingNumber; }), TRANSFER);
      return [result.delivery_carrier, result.delivery_tracking_number];
    };
    expect(partner('LA123456785FR')).toEqual(['la-poste', 'LA123456785FR']);
    expect(partner('1Z0000000000000000')).toEqual([undefined, '1Z0000000000000000']);
    for (const value of ['', null, TRANSFER, 'https://example.invalid/x']) expect(partner(value), String(value)).toEqual([undefined, undefined]);
  });

  it('reads the unknown answer as not found, another order as inconclusive, and anything else as a failure', async () => {
    expect(() => parseLionQueen(fixture('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseLionQueen(fixture('delivered'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate', message: expect.stringContaining('another number') }));
    expect(() => parseLionQueen({ ...fixture('not-found'), message: '系统繁忙' }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseLionQueen({ code: 200, message: 'success', data: [], succeed: true }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseLionQueen(changed((order, reply) => { reply.data.push(order); }), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseLionQueen(changed((order) => { order.items = []; }), NUMBER)).toThrow(expect.objectContaining({
      name: 'NoHistoryError', deliveryCarrier: 'la-poste', deliveryTrackingNumber: NUMBER }));
    expect(() => parseLionQueen(changed((order) => { order.items[0]!.trackingTime = '2026-07-32 10:10:59'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: string, init?: ResponseInit) => new LionQueenTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(NUMBER, { budgetMs: 5000 });
    await expect(lookup(raw('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(raw('delivered'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', { status: 302, headers: { Location: 'http://120.77.151.112:16832/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html>maintenance</html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('retries only a request that fails to reach the tracker', async () => {
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('synthetic network'))
      .mockResolvedValueOnce(response(raw('delivered')));
    await expect(new LionQueenTracker({ fetcher: flaky }).fetch(NUMBER, { budgetMs: 5000 })).resolves.toMatchObject({ delivery_carrier: 'la-poste' });
    expect(flaky).toHaveBeenCalledTimes(2);
  });

  it('takes a number as letters and digits, without a request for anything else', async () => {
    expect(normalizeLionQueenNumber(' 6a07057876114 ')).toBe(NUMBER);
    for (const number of ['6A070', 'ABCDEFGHIJ', `6A${'1'.repeat(40)}`, '6A0705/7876114']) {
      expect(() => normalizeLionQueenNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new LionQueenTracker({ fetcher }).fetch('6A070')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    const controller = new AbortController();
    controller.abort();
    await expect(new LionQueenTracker({ fetcher }).fetch(NUMBER, { signal: controller.signal })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'lion-queen', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('records every wording of the sample and the page\'s steps in both languages', () => {
    const listed = new Set(statuses.entries.map((entry) => entry.wording));
    expect(fixture('delivered').data[0]!.items.map((item) => item.trackingDescription.replace(/^FR, /, ''))
      .filter((wording) => !listed.has(wording))).toEqual([]);
    expect(lionQueenEnglish('航班落地')).toBe('Arrived at the airport.');
    expect(parseLionQueen(changed((order) => { order.items[9]!.trackingDescription = '已通知清关行提货'; }), NUMBER).events![6])
      .toMatchObject({ description: 'Notified customs broker for pickup.', stage: 'customs', time_zone_basis: 'destination' });
    expect(lionQueenLeg('Goods Receipt.')).toBe('origin');
    expect(lionQueenLeg('Arrived at the airport.')).toBe('arrival');
    expect(lionQueenLeg('Votre colis est livré à votre gardien ou à laccueil.')).toBeUndefined();
    expect(lionQueenStage('Order Created.')).toEqual({ stage: 'registered', source: 'carrier_map' });
    expect(lionQueenStage('仓库操作完成')).toBeNull();
    expect(statusMap.stage(null, 'goods receipt.')).toBe('accepted');
    expect(statusMap.gaps).toEqual([]);
  });
});
