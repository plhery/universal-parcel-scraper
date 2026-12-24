import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { InvalidInputError, NotFoundError } from '../../core/errors/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, pickuppSgOrderUrl } from './adapter.js';
import { normalizePickuppSgNumber, parsePickuppSg } from './parser.js';
import { pickuppSgAction, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };
import { viewerText } from '../../testing/viewerText.js';

// The order is synthetic, in the shape the merchant portal reads; the not-found reply is the gateway's for an invented number.
const NUMBER = 'PU000000000027SG';
const UNKNOWN = 'PU000000000019SG';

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

describe('Pickupp Singapore order numbers', () => {
  it('takes PU, twelve digits and SG, upper-cased', () => {
    expect(normalizePickuppSgNumber(' pu0000-0000-0027sg ')).toBe(NUMBER);
    for (const other of ['PU000000000027HK', 'PU00000000027SG', 'PU0000000000270SG', '']) {
      expect(() => normalizePickuppSgNumber(other), other).toThrow('PU, twelve digits and SG');
    }
  });

  it('refuses another shape before asking', async () => {
    const fetcher = replying(() => json(delivered()));
    await expect(carrier(fetcher).track({ number: 'PU000000000027HK' })).rejects.toThrow(InvalidInputError);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('Pickupp Singapore tracking', () => {
  it('asks the gateway’s public lookup for the one order, as the portal does', async () => {
    const fetcher = replying(() => json(delivered()));
    await carrier(fetcher).track({ number: NUMBER });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]![0]).toBe(`https://gateway.sg.pickupp.io/v2/public/backbone/order/?order_number=${NUMBER}&source=MP`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal), headers: { Origin: 'https://portal.sg.pickupp.io' } });
    expect(pickuppSgOrderUrl(NUMBER)).toBe(fetcher.mock.calls[0]![0]);
    expect(adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null }))
      .toMatchObject({ id: 'pickupp-sg', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads the timeline newest first with the portal’s labels, leaving the pick-up and the phones unread', async () => {
    const result = parsePickuppSg(delivered(), NUMBER);
    expect(result).toEqual({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Delivered',
      last_update: '2026-12-02T05:05:00Z', expected_delivery: null, timezone: 'Asia/Singapore',
      receiver_name: 'Synthetic Recipient', receiver_address: '2 Synthetic Avenue\nSingapore', courier_name: 'Synthetic Agent',
      events: [
        { time: '2026-12-02T05:05:00Z', description: 'Delivered', provider_code: 'deliver', stage: 'delivered', stage_source: 'carrier_map' },
        { time: '2026-12-02T01:30:00Z', description: 'Out For Delivery', provider_code: 'enroute', stage: 'out_for_delivery', stage_source: 'carrier_map' },
        { time: '2026-11-30T09:45:00Z', description: 'Checked In', provider_code: 'checkin', stage: 'in_transit', stage_source: 'carrier_map' },
        { time: '2026-11-30T06:20:00Z', description: 'Assigned', provider_code: 'assign', stage: 'registered', stage_source: 'carrier_map' },
        { time: '2026-11-30T02:10:00Z', description: 'Order Created', provider_code: 'create', stage: 'registered', stage_source: 'carrier_map' },
      ],
    });
    await expect(carrier(replying(() => json(delivered()))).track({ number: NUMBER })).resolves.toEqual(result);
    expect(JSON.stringify(result)).not.toMatch(/Synthetic (?:Sender|Road)|\+65|L3_|103\.|agent-1|SYNTHETIC/);
  });

  it('names the recipient of the one drop-off, and the courier of the newest assignment', () => {
    const stops = (change: (stops: Record<string, unknown>[]) => void) => parsePickuppSg(order((value) => change(value.waypoints as Record<string, unknown>[])), NUMBER);
    const result = stops((all) => Object.assign(all[1]!, { contact_name: 'Ana Exemplu', address_line_1: '7 Exemplu Road' }));
    expect(result).toMatchObject({ receiver_name: 'Ana Exemplu', receiver_address: '7 Exemplu Road\nSingapore' });
    for (const theirs of ['Ana Exemplu', 'Exemplu Road', 'Synthetic Agent']) expect(viewerText(result)).not.toContain(theirs);
    for (const unread of [stops((all) => { all.push(all[1]!); }), stops((all) => Object.assign(all[1]!, { contact_name: 5, address_line_1: null, city: '-' }))]) {
      expect(unread).not.toHaveProperty('receiver_name');
      expect(unread).not.toHaveProperty('receiver_address');
    }
    const again = parsePickuppSg(timeline((entries) => { entries.push({ ...entries.find(({ action }) => action === 'assign')!, time: '2026-12-04T01:00:00+00:00', object_name: 'Dan Exemplu' }); }), NUMBER);
    expect(again.courier_name).toBe('Dan Exemplu');
    expect(parsePickuppSg(timeline((entries) => { for (const entry of entries) entry.object_name = 7; }), NUMBER)).not.toHaveProperty('courier_name');
  });

  it('keeps the offset the gateway states and orders entries by their instant', () => {
    const result = parsePickuppSg(timeline((entries) => {
      entries.reverse();
      entries[0]!.time = '2026-12-02T13:05:00+08:00';
    }), NUMBER);
    expect(result.events?.map((event) => [event.time, event.provider_code])).toEqual([
      ['2026-12-02T13:05:00+08:00', 'deliver'], ['2026-12-02T01:30:00Z', 'enroute'], ['2026-11-30T09:45:00Z', 'checkin'],
      ['2026-11-30T06:20:00Z', 'assign'], ['2026-11-30T02:10:00Z', 'create'],
    ]);
  });

  it('reads a failed attempt, a pending pick-up, a return and an action it does not label', () => {
    const attempted = parsePickuppSg(timeline((entries) => {
      entries[4] = { time: '2026-12-02T05:05:00+00:00', subject: 'agent', action: 'attempt', object: 'recipient', object_id: 'agent-1', details: { reason: 'NO_ANSWER' } };
    }), NUMBER);
    expect(attempted).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', last_status_text: 'Delivery Attempted' });
    const pending = parsePickuppSg(timeline((entries) => {
      entries.splice(2, 3, { time: '2026-11-30T09:45:00+00:00', subject: 'agent', action: 'pickup_attempt', object: '', object_id: '', details: {} });
    }), NUMBER);
    expect(pending).toMatchObject({ status: 'pending', current_stage: 'registered', last_status_text: 'Pending Pickup' });
    expect(pending.events?.[0]).toMatchObject({ provider_code: 'pickup_attempt', stage: 'registered' });
    const attemptedPickup = parsePickuppSg(timeline((entries) => {
      entries.splice(2, 3, { time: '2026-11-30T09:45:00+00:00', subject: 'agent', action: 'pickup_attempt', object: 'sender', object_id: 'sender-1', details: {} });
    }), NUMBER);
    expect(attemptedPickup).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Pickup Attempted' });
    const returning = parsePickuppSg(timeline((entries) => {
      entries.push({ time: '2026-12-03T05:05:00+00:00', subject: 'agent', action: 'back_to_merchant', object: '', object_id: '', details: {} });
    }), NUMBER);
    expect(returning).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Back to merchant' });
    const unlabelled = parsePickuppSg(timeline((entries) => {
      entries.push({ time: '2026-12-03T05:05:00+00:00', subject: 'system', action: 'synthetic_step', object: '', details: {} });
    }), NUMBER);
    expect(unlabelled).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'synthetic_step' });
    expect(unlabelled.events?.[0]).toEqual({ time: '2026-12-03T05:05:00Z', description: 'synthetic_step', provider_code: 'synthetic_step' });
    expect(pickuppSgAction('synthetic_step')).toBeUndefined();
  });

  it('reads an order without timeline entries as pending without events', () => {
    expect(parsePickuppSg(timeline((entries) => entries.splice(0)), NUMBER)).toEqual({
      status: 'pending', last_status_text: null, last_update: null, expected_delivery: null, timezone: 'Asia/Singapore', summary_only: true, events: [],
      receiver_name: 'Synthetic Recipient', receiver_address: '2 Synthetic Avenue\nSingapore',
    });
  });

  it('reads the gateway’s answer for an order it does not hold as not found', async () => {
    const fetcher = replying(() => json(missing(), { status: 400 }));
    await expect(carrier(fetcher).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(() => parsePickuppSg(missing(), UNKNOWN, 400)).toThrow(NotFoundError);
  });

  it('keeps a moved route, a refused request, a firewall page, a rate limit and an outage apart from a missing order', async () => {
    const cases: [Response, string][] = [
      [json('', { status: 301, headers: { Location: 'https://gateway.sg.pickupp.io/v3/' } }), 'transport'],
      [json('{"message":"Not Found"}', { status: 404 }), 'transport'],
      [json('{"meta":{"code":400,"error_type":"000001","error_message":"Invalid parameters"}}', { status: 400 }), 'transport'],
      [json('<html><head><title>ERROR: The request could not be satisfied</title></head><body>Request blocked.</body></html>', { status: 403 }), 'challenge'],
      [json('', { status: 429, headers: { 'Retry-After': '30' } }), 'rate_limited'],
      [json('', { status: 500 }), 'indeterminate'],
      [json('', { status: 503 }), 'maintenance'],
      [json('<html><body>Request blocked.</body></html>'), 'challenge'],
      [json('{"meta":{"code":200},"data":{}}'), 'schema'],
      [json('not json'), 'schema'],
      [json(''), 'schema'],
      // The order names another number than the one asked.
      [json(order((value) => { value.reference_numbers[0]!.value = 'PU000000000035SG'; })), 'indeterminate'],
    ];
    for (const [response, kind] of cases) {
      await expect(carrier(replying(() => response.clone())).track({ number: NUMBER }), kind).rejects.toMatchObject({ kind });
    }
  });

  it('leaves another order and a changed reply open or failed, never found', () => {
    expect(() => parsePickuppSg(order((value) => { value.reference_numbers[0]!.value = 'PU000000000035SG'; }), NUMBER)).toThrow('another order');
    expect(() => parsePickuppSg(order((value) => { value.reference_numbers.splice(0, 1); }), NUMBER)).toThrow('without the number asked');
    expect(() => parsePickuppSg(order((value) => { value.reference_numbers.push({ key: 'PICKUPP', value: NUMBER }); }), NUMBER)).toThrow('two Pickupp numbers');
    expect(() => parsePickuppSg(order((value) => { delete (value as Record<string, unknown>).reference_numbers; }), NUMBER)).toThrow('without its references');
    expect(() => parsePickuppSg(order((value) => { delete (value as Record<string, unknown>).old_order_timeline; }), NUMBER)).toThrow('without its timeline');
    expect(() => parsePickuppSg(timeline((entries) => { entries[0]!.time = '2026-11-30T02:10:00'; }), NUMBER)).toThrow('invalid timeline entry');
    expect(() => parsePickuppSg(timeline((entries) => { entries[0]!.time = '2026-02-30T02:10:00+00:00'; }), NUMBER)).toThrow('invalid timeline entry');
    expect(() => parsePickuppSg(timeline((entries) => { entries[0]!.action = 'Order Created'; }), NUMBER)).toThrow('invalid timeline entry');
    expect(() => parsePickuppSg(timeline((entries) => { entries[0] = 'create' as unknown as Record<string, unknown>; }), NUMBER)).toThrow('invalid timeline entry');
    expect(() => parsePickuppSg(delivered(), NUMBER, 400)).toThrow('refused');
    expect(() => parsePickuppSg(missing(), UNKNOWN, 200)).toThrow('unexpected reply');
  });
});

describe('Pickupp Singapore status map', () => {
  it('stages every code and wording it lists, and the app reads them', () => {
    for (const { code, wording, stage } of statuses.entries as { code?: string; wording: string; stage: string }[]) {
      expect(statusMap.stage(code ?? null, normalizeStatusWording(wording)), wording).toBe(stage);
      if (code) expect(pickuppSgAction(code), code).toEqual({ label: wording, stage });
    }
    expect(statusMapAnswer({ carrier: 'pickupp-sg', providerCode: 'attempt', description: 'Delivery Attempted' })).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    expect(statusMapAnswer({ carrier: 'pickupp-sg', providerCode: null, description: 'At Warehouse' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'pickupp-sg', providerCode: 'synthetic_step', description: 'synthetic_step' })).toEqual({ kind: 'unknown' });
  });
});
