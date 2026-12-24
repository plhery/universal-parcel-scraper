import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { InvalidInputError, NotFoundError } from '../../core/errors/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { pickuppSgAction } from '../pickupp-sg/status.js';
import { adapter, pickuppHkOrderUrl } from './adapter.js';
import { normalizePickuppHkNumber, parsePickuppHk } from './parser.js';
import { pickuppAction, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };
import { viewerText } from '../../testing/viewerText.js';

// The order is synthetic, in the shape the merchant portal reads; the not-found reply is the gateway's for an invented number.
const NUMBER = 'PU000000000043HK';
const UNKNOWN = 'PU000000000019HK';

type Order = { reference_numbers: { key: string; value: string }[]; old_order_timeline: Record<string, unknown>[] } & Record<string, unknown>;
const text = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const json = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'application/json; charset=utf-8', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const replying = (response: () => Response) => vi.fn<typeof fetch>().mockImplementation(async () => response());
const delivered = () => text('delivered.json');
const missing = () => text('not-found.json');
/** The delivered order, changed. */
function order(change: (order: Order) => void): string {
  const body = JSON.parse(delivered()) as { data: { order: Order } };
  change(body.data.order);
  return JSON.stringify(body);
}
const timeline = (change: (entries: Record<string, unknown>[]) => void) => order((value) => change(value.old_order_timeline));

describe('Pickupp Hong Kong order numbers', () => {
  it('takes PU, twelve digits and HK, upper-cased', () => {
    expect(normalizePickuppHkNumber(' pu0000-0000-0043hk ')).toBe(NUMBER);
    for (const other of ['PU000000000043SG', 'PU00000000043HK', 'PU0000000000430HK', '']) {
      expect(() => normalizePickuppHkNumber(other), other).toThrow('PU, twelve digits and HK');
    }
  });

  it('refuses another shape before asking', async () => {
    const fetcher = replying(() => json(delivered()));
    await expect(carrier(fetcher).track({ number: 'PU000000000043SG' })).rejects.toThrow(InvalidInputError);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('Pickupp Hong Kong tracking', () => {
  it('asks the Hong Kong gateway’s public lookup for the one order, as the portal does', async () => {
    const fetcher = replying(() => json(delivered()));
    await carrier(fetcher).track({ number: NUMBER });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]![0]).toBe(`https://gateway.hk.pickupp.io/v2/public/backbone/order/?order_number=${NUMBER}&source=MP`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal),
      headers: { Origin: 'https://portal.hk.pickupp.io', Referer: 'https://portal.hk.pickupp.io/' } });
    expect(pickuppHkOrderUrl(NUMBER)).toBe(fetcher.mock.calls[0]![0]);
    expect(adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null }))
      .toMatchObject({ id: 'pickupp', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads the timeline newest first with the portal’s English labels, leaving the pick-up, the phones and the reason unread', async () => {
    const result = parsePickuppHk(delivered(), NUMBER);
    expect(result).toEqual({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Delivered',
      last_update: '2026-12-03T03:20:00Z', expected_delivery: null, timezone: 'Asia/Hong_Kong',
      receiver_name: 'Synthetic Recipient', receiver_address: '2 Synthetic Street\nHong Kong', courier_name: 'Synthetic Agent',
      events: [
        { time: '2026-12-03T03:20:00Z', description: 'Delivered', provider_code: 'deliver', stage: 'delivered', stage_source: 'carrier_map' },
        { time: '2026-12-03T01:45:00Z', description: 'Out For Delivery', provider_code: 'enrouted', stage: 'out_for_delivery', stage_source: 'carrier_map' },
        { time: '2026-12-02T04:30:00Z', description: 'Delivery Attempted', provider_code: 'attempt', stage: 'failed_attempt', stage_source: 'carrier_map' },
        { time: '2026-12-02T02:00:00Z', description: 'Out For Delivery', provider_code: 'enroute', stage: 'out_for_delivery', stage_source: 'carrier_map' },
        { time: '2026-12-01T08:40:00Z', description: 'Checked In', provider_code: 'checkin', stage: 'in_transit', stage_source: 'carrier_map' },
        { time: '2026-12-01T06:15:00Z', description: 'Assigned', provider_code: 'assign', stage: 'registered', stage_source: 'carrier_map' },
        // The payment and the creation share an instant: the later entry comes first.
        { time: '2026-12-01T03:00:00Z', description: 'Order Paid', provider_code: 'paid', stage: 'registered', stage_source: 'carrier_map' },
        { time: '2026-12-01T03:00:00Z', description: 'Order Created', provider_code: 'create', stage: 'registered', stage_source: 'carrier_map' },
      ],
    });
    await expect(carrier(replying(() => json(delivered()))).track({ number: NUMBER })).resolves.toEqual(result);
    expect(JSON.stringify(result)).not.toMatch(/Synthetic (?:Sender|Road)|\+852|L3_|22\.\d{4}|114\.\d{4}|agent-1|SYNTHETIC/);
  });

  it('names the recipient of the one drop-off, and the courier of the newest assignment', () => {
    const stops = (change: (stops: Record<string, unknown>[]) => void) => parsePickuppHk(order((value) => change(value.waypoints as Record<string, unknown>[])), NUMBER);
    const result = stops((all) => Object.assign(all[1]!, { contact_name: 'Ana Exemplu', address_line_1: '7 Exemplu Road' }));
    expect(result).toMatchObject({ receiver_name: 'Ana Exemplu', receiver_address: '7 Exemplu Road\nHong Kong' });
    for (const theirs of ['Ana Exemplu', 'Exemplu Road', 'Synthetic Agent']) expect(viewerText(result)).not.toContain(theirs);
    for (const unread of [stops((all) => { all.push(all[1]!); }), stops((all) => Object.assign(all[1]!, { contact_name: 5, address_line_1: null, city: '-' }))]) {
      expect(unread).not.toHaveProperty('receiver_name');
      expect(unread).not.toHaveProperty('receiver_address');
    }
    const again = parsePickuppHk(timeline((entries) => { entries.push({ ...entries.find(({ action }) => action === 'assign')!, time: '2026-12-04T01:00:00+00:00', object_name: 'Dan Exemplu' }); }), NUMBER);
    expect(again.courier_name).toBe('Dan Exemplu');
    expect(parsePickuppHk(timeline((entries) => { for (const entry of entries) entry.object_name = 7; }), NUMBER)).not.toHaveProperty('courier_name');
  });

  it('keeps the offset the gateway states and reads a pending pick-up as the portal does', () => {
    const offset = parsePickuppHk(timeline((entries) => { entries[7]!.time = '2026-12-03T11:20:00+08:00'; }), NUMBER);
    expect(offset.events?.[0]).toMatchObject({ time: '2026-12-03T11:20:00+08:00', provider_code: 'deliver' });
    const pending = parsePickuppHk(timeline((entries) => {
      entries.splice(3, 5, { time: '2026-12-01T08:40:00+00:00', subject: 'agent', action: 'pickup_attempt', object: '', object_id: '', details: {} });
    }), NUMBER);
    expect(pending).toMatchObject({ status: 'pending', current_stage: 'registered', last_status_text: 'Pending Pickup' });
    expect(pending.events?.[0]).toMatchObject({ provider_code: 'pickup_attempt', stage: 'registered' });
  });

  it('reads the gateway’s answer for an order it does not hold as not found', async () => {
    const fetcher = replying(() => json(missing(), { status: 400 }));
    await expect(carrier(fetcher).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(() => parsePickuppHk(missing(), UNKNOWN, 400)).toThrow(NotFoundError);
  });

  it('keeps a moved route, a refused request, a firewall page, a rate limit and another order apart from a missing order', async () => {
    const cases: [Response, string][] = [
      [json('', { status: 301, headers: { Location: 'https://gateway.hk.pickupp.io/v3/' } }), 'transport'],
      [json('{"meta":{"code":400,"error_type":"000001","error_message":"Invalid parameters"}}', { status: 400 }), 'transport'],
      [json('<html><head><title>ERROR: The request could not be satisfied</title></head><body>Request blocked.</body></html>', { status: 403 }), 'challenge'],
      [json('<html><body>Request blocked.</body></html>'), 'challenge'],
      [json('', { status: 429, headers: { 'Retry-After': '30' } }), 'rate_limited'],
      [json('', { status: 503 }), 'maintenance'],
      [json('{"meta":{"code":200},"data":{}}'), 'schema'],
      // The order names another number than the one asked.
      [json(order((value) => { value.reference_numbers[1]!.value = 'PU000000000051HK'; })), 'indeterminate'],
    ];
    for (const [response, kind] of cases) {
      await expect(carrier(replying(() => response.clone())).track({ number: NUMBER }), kind).rejects.toMatchObject({ kind });
    }
    expect(() => parsePickuppHk(order((value) => { value.reference_numbers[1]!.value = 'PU000000000043SG'; }), NUMBER)).toThrow('Pickupp Hong Kong answered for another order');
  });
});

describe('Pickupp Hong Kong status map', () => {
  it('stages every code and wording it lists, describes actions in English and the app reads them', () => {
    for (const { code, wording, stage, language } of statuses.entries as { code?: string; wording: string; stage: string; language: string }[]) {
      expect(statusMap.stage(code ?? null, normalizeStatusWording(wording)), wording).toBe(stage);
      expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe(stage);
      if (code) expect(pickuppAction(code), code).toMatchObject(language === 'en' ? { label: wording, stage } : { stage });
    }
    expect(statusMapAnswer({ carrier: 'pickupp', providerCode: 'attempt', description: 'Delivery Attempted' })).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    expect(statusMapAnswer({ carrier: 'pickupp', providerCode: null, description: '成功派送' })).toEqual({ kind: 'mapped', stage: 'delivered' });
    expect(statusMapAnswer({ carrier: 'pickupp', providerCode: null, description: 'At Warehouse' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'pickupp', providerCode: 'synthetic_step', description: 'synthetic_step' })).toEqual({ kind: 'unknown' });
  });

  it('labels the timeline’s actions as the Singapore portal does, the one script both portals load', () => {
    const codes = (statuses.entries as { code?: string; language: string }[]).flatMap(({ code, language }) => (code && language === 'en' ? [code] : []));
    expect(codes).toHaveLength(17);
    for (const code of codes) expect(pickuppAction(code), code).toEqual(pickuppSgAction(code));
  });
});
