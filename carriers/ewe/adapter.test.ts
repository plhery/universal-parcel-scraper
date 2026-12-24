import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter, EWE_LOOKUP, eweLookupUrl, EweTracker } from './adapter.js';
import { eweWording, normalizeEweNumber, parseEweLookup } from './parser.js';
import { eweStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { viewerText } from '../../testing/viewerText.js';

const DELIVERED = 'AMZ0000000001';
const EMETRO = 'EMC00000000001';
const UNKNOWN = 'AMZ0000000000';
const ORDER = 'EWED000000000001';

type Row = Record<string, unknown>;
type Lookup = Row & { Payload: (Row & { Details: Row[] })[] };

const fixture = <T = Row>(name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as T;
const lookup = (name: string, change: (entry: Lookup['Payload'][number], body: Lookup) => void = () => undefined) => {
  const body = fixture<Lookup>(name);
  change(body.Payload[0]!, body);
  return body;
};
const reply = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { ...init, headers: { 'Content-Type': 'application/json', ...init.headers } });
const answering = (body: unknown) => vi.fn<typeof fetch>(async () => reply(body));
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const status = (code: number, body = '', headers: Record<string, string> = {}) =>
  vi.fn<typeof fetch>(async () => new Response(body, { status: code, headers }));

describe('EWE HTTP adapter', () => {
  it('asks the tracking page’s lookup for the whole number in capitals once, through the supplied transport', async () => {
    const fetcher = answering(lookup('lookup-relayed'));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new EweTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' amz 0000-000001 ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0]![0])).toBe(`${EWE_LOOKUP}${DELIVERED}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { Accept: 'application/json', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'ewe', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
    expect(eweLookupUrl('A/B')).toBe(`${EWE_LOOKUP}A%2FB`);
  });

  it('reads an eMetro consignment with its wall clocks and places', async () => {
    const result = await carrier(answering(lookup('lookup-delivered'))).track({ number: EMETRO });
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Fully Complete', last_update: null, last_update_local: '2026-09-04T00:12:00', expected_delivery: null });
    expect(result.events!.map((event) => [event.local_time, event.stage ?? null, event.location])).toEqual([
      // eMetro closes the consignment after its delivery; that moves nothing.
      ['2026-09-04T00:12:00', null, 'Australia'],
      ['2026-09-03T15:47:00', 'delivered', 'Australia'],
      ['2026-09-03T11:05:00', 'out_for_delivery', 'Australia'],
      ['2026-09-03T10:31:00', 'in_transit', 'Australia'],
      ['2026-09-02T18:20:00', 'in_transit', 'Australia'],
      ['2026-09-01T14:02:00', 'in_transit', 'Sydney NSW Australia'],
      ['2026-09-01T12:44:00', 'accepted', 'Sydney NSW Australia'],
    ]);
    expect(result.events![5]!.description).toBe('Pick-up by eMetro.');
    expect(result.events!.every((event) => event.time === undefined && event.provider_code === undefined)).toBe(true);
    expect(result.receiver_address).toBe('SAMPLE PARK NSW 0000');
    expect(viewerText(result)).not.toMatch(/SAMPLE PARK/);
    expect(JSON.stringify(result)).not.toMatch(/Sampleton|EMA0/);
  });

  it('reads the scans relayed from the delivery system, listed oldest first', async () => {
    const result = await carrier(answering(lookup('lookup-relayed'))).track({ number: DELIVERED });
    expect(result).toMatchObject({ current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Your parcel has been delivered.', last_update: null, last_update_local: '2026-08-11T13:40:00' });
    expect(result.courier_name).toBe('Sample Driver');
    expect(result).not.toHaveProperty('receiver_address');
    expect(viewerText(result)).not.toContain('Sample Driver');
    // The warehouse's name stays, the driver's goes.
    expect(result.events!.map((event) => [event.local_time, event.stage, event.description])).toEqual([
      ['2026-08-11T13:40:00', 'delivered', 'Your parcel has been delivered.'],
      ['2026-08-11T13:38:00', 'delivered', 'The parcel has been delivered. If not, please contact amazon.delivery@ewe.com.au and we will deal with it as soon as possible.'],
      ['2026-08-11T08:05:00', 'out_for_delivery', 'Parcel has left warehouse BNEDC-1. Our driver will deliver your parcel to you.'],
      ['2026-08-11T02:12:00', 'accepted', 'Parcel arrived at warehouse BNEDC-1.'],
      ['2026-08-10T22:30:00', 'registered', 'Order created by BNE1 to be collected'],
    ]);
    expect(result.events!.every((event) => event.location === undefined)).toBe(true);
  });

  it('reads an order to China under its own number, with the courier that takes it over', () => {
    const result = parseEweLookup(lookup('lookup-order'), ORDER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: '您的快件已投递',
      destination_country: 'CN', delivery_carrier: 'yto', delivery_tracking_number: 'G00000000001' });
    expect(result.events!.map((event) => event.stage ?? null).reverse()).toEqual(['registered', 'in_transit', 'accepted', 'in_transit',
      'in_transit', 'in_transit', 'in_transit', 'customs', 'customs', null, 'accepted', 'in_transit', 'in_transit', 'in_transit', 'in_transit',
      'in_transit', 'out_for_delivery', 'delivered']);
    // The courier's staff, their phones, the hotline and the signer are not in the scans.
    expect(JSON.stringify(result.events)).not.toMatch(/某|1380000|95554|DPL/);
    expect(result).toMatchObject({ courier_name: '某乙', courier_phone: '13800000002', signed_by: '某店', receiver_address: '重庆市' });
    expect(viewerText(result)).not.toMatch(/某|1380000|95554|DPL/);
    // The consignment stands for the order alone.
    expect(() => parseEweLookup(lookup('lookup-order'), EMETRO)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseEweLookup(lookup('lookup-order', (entry) => { entry.ConsignmentNo = 'EMC00000000009'; entry.ArticleNos = ''; }), ORDER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(detectCarrierMatch(ORDER)).toMatchObject({ carrier: 'ewe', confidence: 'high' });
  });

  it('leaves out the number a row to China opens with', () => {
    expect(eweWording('订单 (426500000001) 已签收，已完成')).toBe('订单已签收，已完成');
    expect(eweWording('订单（426500000001）已登上（中国南方航空公司）航班，飞往中国')).toBe('订单已登上（中国南方航空公司）航班，飞往中国');
  });

  it('keeps scans of one clock in the order of a reply listed oldest first', () => {
    const result = parseEweLookup(lookup('lookup-relayed', (entry) => {
      entry.Details.splice(2, 0, { DateString: '2026-08-11 02:12', Place: '', Message: 'Parcel sorted at warehouse BNEDC-1.', PositionCode: 4 });
    }), DELIVERED);
    expect(result.events!.slice(2, 5).map((event) => event.description)).toEqual(['Parcel has left warehouse BNEDC-1. Our driver will deliver your parcel to you.',
      'Parcel sorted at warehouse BNEDC-1.', 'Parcel arrived at warehouse BNEDC-1.']);
  });

  it('reads the answer for an unknown number as not found, and one without scans as no history', async () => {
    await expect(carrier(answering(lookup('lookup-not-found'))).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    // A consignment without scans that the reply does not call unknown.
    expect(() => parseEweLookup(lookup('lookup-not-found', (entry) => { entry.Status = 'Booked'; }), UNKNOWN))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError' }));
    expect(() => parseEweLookup(lookup('lookup-not-found', (entry) => { entry.Details = null as never; }), UNKNOWN))
      .toThrow(expect.objectContaining({ kind: 'not_found' }));
  });

  it('keeps refusals, rate limits, failures and moved routes apart from a missing parcel', async () => {
    const track = (fetcher: typeof fetch) => carrier(fetcher).track({ number: UNKNOWN });
    await expect(track(status(403))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(track(status(429, '', { 'Retry-After': '30' }))).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(track(status(500))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(track(status(503))).rejects.toMatchObject({ kind: 'maintenance' });
    await expect(track(status(404))).rejects.toMatchObject({ kind: 'transport' });
    await expect(track(status(302, '', { Location: 'https://www.ewe.com.au/' }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(track(answering('<html><script src="https://sample.awswaf.com/challenge.js"></script></html>'))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(track(answering('<html><title>EWE</title></html>'))).rejects.toMatchObject({ kind: 'schema' });
    await expect(track(answering({ Payload: [], Total: 0, Status: 0, Message: '', Error: '' }))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(track(answering(lookup('lookup-not-found', (_entry, body) => { body.Error = 'Sample failure'; }))))
      .rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('counts a consignment only when it is the number asked or lists it among its articles', () => {
    expect(() => parseEweLookup(lookup('lookup-delivered'), DELIVERED))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'EWE answered for another shipment' }));
    expect(parseEweLookup(lookup('lookup-delivered'), 'EMA0000000002')).toMatchObject({ current_stage: 'delivered' });
    expect(() => parseEweLookup(lookup('lookup-delivered'), 'EMA000000000')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseEweLookup(lookup('lookup-delivered', (entry) => { entry.ConsignmentNo = EMETRO.toLowerCase(); }), EMETRO).events).toHaveLength(7);
  });

  it('rejects a changed reply', () => {
    for (const change of [
      (_entry: Row, body: Row) => { delete body.Payload; },
      (_entry: Row, body: Row) => { body.Payload = ['consignment']; },
      (entry: Row) => { delete entry.ConsignmentNo; },
      (entry: Row) => { entry.Details = 'scans'; },
      (entry: Row & { Details: Row[] }) => { entry.Details = Array.from({ length: 501 }, () => entry.Details[0]!); },
      (entry: Row & { Details: Row[] }) => { entry.Details[0] = 'scan' as never; },
      (entry: Row & { Details: Row[] }) => { entry.Details[0]!.DateString = '04/09/2026 00:12'; },
      (entry: Row & { Details: Row[] }) => { entry.Details[0]!.DateString = '2026-02-30 00:12'; },
      (entry: Row & { Details: Row[] }) => { entry.Details[0]!.DateString = '2026-09-04 24:00'; },
      (entry: Row & { Details: Row[] }) => { entry.Details[0]!.Message = ['Delivered']; },
      (entry: Row & { Details: Row[] }) => { entry.Details[0]!.Message = ' '; },
    ]) {
      expect(() => parseEweLookup(lookup('lookup-delivered', change as never), EMETRO)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes drivers’ names and phone numbers out of the wording', () => {
    expect(eweWording('Parcel has left warehouse SYDDC-1. Our driver Sample will deliver your parcel to you.'))
      .toBe('Parcel has left warehouse SYDDC-1. Our driver will deliver your parcel to you.');
    expect(eweWording('Delivered by driver Sample Person.')).toBe('Delivered by driver.');
    expect(eweWording('Our driver will deliver your parcel to you.')).toBe('Our driver will deliver your parcel to you.');
    expect(eweWording('Please call 0000 000 000 or +00 0 0000 0000.')).toBe('Please call or.');
    expect(eweWording('Parcel arrived at warehouse BNEDC-1. ')).toBe('Parcel arrived at warehouse BNEDC-1.');
  });

  it('rejects numbers EWE does not issue and pre-aborted lookups without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['AMZ0000', 'SAMPLETRACKING', `AMZ${'0'.repeat(28)}`, 'AMZ0000000001,AMZ0000000002']) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: DELIVERED }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeEweNumber('emc 0000 000 0001')).toBe(EMETRO);
  });

  it('ends hanging reads inside the budget and tries once more after a network failure', async () => {
    const clock = fakeBudgetClock();
    const signals: AbortSignal[] = [];
    const hanging = vi.fn<typeof fetch>((_input, init) => new Promise((_resolve, reject) => {
      const signal = init!.signal!;
      signals.push(signal);
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    const started = Date.now();
    await clock.settle(expect(carrier(hanging).track({ number: DELIVERED }, { budgetMs: 80 })).rejects.toThrow());
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(Date.now() - started).toBeGreaterThanOrEqual(70);
    let calls = 0;
    const flaky = vi.fn<typeof fetch>(async () => {
      calls += 1;
      if (calls === 1) throw new TypeError('fetch failed');
      return reply(lookup('lookup-delivered'));
    });
    await clock.settle(expect(carrier(flaky).track({ number: EMETRO }, { budgetMs: 3000 })).resolves.toMatchObject({ current_stage: 'delivered' }));
    expect(flaky).toHaveBeenCalledTimes(2);
  });

  it('routes a number filed under EWE to the adapter', async () => {
    const fetcher = answering(lookup('lookup-relayed'));
    const tracker = createTracker({ fetcher, providers: [], env: {} });
    await expect(tracker.track({ number: DELIVERED, carrier: 'ewe' }, { budgetMs: 3000 }))
      .resolves.toMatchObject({ carrier: 'ewe', source: 'ewe', result: { current_stage: 'delivered' } });
    expect(fetcher.mock.calls.some(([url]) => String(url).startsWith(EWE_LOOKUP))).toBe(true);
  });
});

describe('EWE numbers', () => {
  it('leaves its layouts to the carrier the user names', () => {
    for (const number of [DELIVERED, EMETRO, 'E000000000E']) expect(detectCarrierMatch(number).carrier, number).not.toBe('ewe');
  });
});

describe('EWE status vocabulary', () => {
  it('records every code and wording the map knows with the stage it gives', () => {
    for (const entry of statuses.entries as { code?: string; wording: string; stage?: string; unmapped?: boolean }[]) {
      const code = entry.code ?? '';
      if (entry.unmapped) {
        expect(statusMap.stage(entry.code ?? null, entry.wording.toLowerCase()), entry.wording).toBeUndefined();
        expect(eweStage(code, entry.wording), entry.wording).toBeNull();
        expect(statusMapAnswer({ carrier: 'ewe', providerCode: entry.code ?? null, description: entry.wording }), entry.wording)
          .toMatchObject({ kind: 'intentional_gap' });
        continue;
      }
      expect(statusMap.stage(entry.code ?? null, entry.wording.toLowerCase()), entry.wording).toBe(entry.stage);
      expect(eweStage(code, entry.wording), entry.wording).toEqual({ stage: entry.stage, source: 'carrier_map' });
      // The tracking page's lookup relays the delivery system's wording without its code.
      if (entry.code) expect(eweStage('', eweWording(entry.wording))?.stage, entry.wording).toBe(entry.stage);
    }
    expect(statusMapAnswer({ carrier: 'ewe', providerCode: 'sign_in', description: 'Synthetic wording' }))
      .toEqual({ kind: 'mapped', stage: 'delivered' });
    expect(statusMapAnswer({ carrier: 'ewe', providerCode: 'zz_sample', description: 'Synthetic note' })).toEqual({ kind: 'unknown' });
    // A code or wording the map does not know falls to the shared wording rules.
    expect(eweStage('zz_sample', 'Your parcel was returned to the sender')).toMatchObject({ source: expect.stringMatching(/^wording:/) });
    expect(eweStage('', 'Synthetic note')).toBeNull();
    expect(eweStage('SIGN_IN', 'Synthetic note')).toEqual({ stage: 'delivered', source: 'carrier_map' });
  });
});
