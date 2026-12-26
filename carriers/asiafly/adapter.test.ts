import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, ASIAFLY_LOOKUP } from './adapter.js';
import { normalizeAsiaflyNumber, parseAsiafly } from './parser.js';
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = 'C1100000000017';
type Row = Record<string, unknown>;
type Order = Row & { trackResponses: Row[] };
const received = () => JSON.parse(readFileSync(new URL('./fixtures/received.json', import.meta.url), 'utf8')) as Order[];
/** The reply with its one order changed in place by `change`. */
const changed = (change: (order: Order) => void): Order[] => {
  const orders = received();
  change(orders[0]!);
  return orders;
};
const reply = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { ...init, headers: { 'Content-Type': 'text/html; charset=UTF-8', ...init.headers } });
const replying = (response: () => Response) => vi.fn<typeof fetch>().mockImplementation(async () => response());
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Asiafly numbers', () => {
  it('takes C1 and twelve digits, and other letters and digits a reader names Asiafly for', () => {
    expect(normalizeAsiaflyNumber(' c1 1000-0000 0017 ')).toBe(NUMBER);
    expect(normalizeAsiaflyNumber('AF1000000017')).toBe('AF1000000017');
    for (const other of ['', 'C110000', 'ABCDEFGHIJ', '1'.repeat(41), 'C110/0000/0017']) {
      expect(() => normalizeAsiaflyNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('is suggested for C1 and twelve digits, never named for sure', () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['asiafly'] });
    for (const other of ['C4100000000017', 'C110000000001', 'C11000000000017', 'D1100000000017']) {
      expect(detectCarrierMatch(other).candidates ?? [], other).not.toContain('asiafly');
    }
  });
});

describe('Asiafly tracking', () => {
  it('posts the number as the order search does', async () => {
    const fetcher = replying(() => reply(received()));
    await carrier(fetcher).track({ number: NUMBER });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe(ASIAFLY_LOOKUP);
    expect(init).toMatchObject({ method: 'POST', body: `nos=${NUMBER}`, redirect: 'manual', headers: { 'X-Requested-With': 'XMLHttpRequest' } });
  });

  it('reads the scans on their wall clock, with the place, the code and the destination', () => {
    const map = { stage: 'accepted', stage_source: 'carrier_map' };
    expect(parseAsiafly(received(), NUMBER)).toEqual({
      status: 'in_transit', current_stage: 'accepted', current_stage_source: 'carrier_map', last_status_text: 'Shipment arrived at facility.',
      last_update: null, last_update_local: '2030-03-05T09:05:07', destination_country: 'AU',
      events: [{ local_time: '2030-03-05T09:05:07', location: 'Shanghai', description: 'Shipment arrived at facility.', provider_code: 'RTV', ...map }],
    });
  });

  it('reads the facility sending the parcel on', () => {
    const departed = changed((order) => order.trackResponses.unshift({ Date: '2030/3/6 20:10:30', Position: 'CN,Shanghai', Content: 'Departed Facility in Shanghai.', TrackCode: 'PIC' }));
    expect(parseAsiafly(departed, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      events: [{ location: 'CN,Shanghai', provider_code: 'PIC', stage: 'in_transit' }, { stage: 'accepted' }] });
  });

  it('stages a code it does not know by the shared wording rules, or not at all', () => {
    const newer = (row: Row) => parseAsiafly(changed((order) => order.trackResponses.unshift({ Date: '2030/3/9 10:00:00', Position: '', ...row })), NUMBER);
    expect(newer({ Content: 'Delivered', TrackCode: 'ZZZ' })).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language' });
    const unknown = newer({ Content: 'Sample note', TrackCode: 'ZZZ' });
    expect(unknown).toMatchObject({ status: 'unknown', last_status_text: 'Sample note' });
    expect(unknown).not.toHaveProperty('current_stage');
  });

  it('keeps an unknown number, an order without a scan and another order apart', () => {
    expect(() => parseAsiafly([], NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const rows of [[], null]) {
      expect(() => parseAsiafly(changed((order) => Object.assign(order, { trackResponses: rows })), NUMBER))
        .toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    }
    expect(() => parseAsiafly(changed((order) => Object.assign(order, { trackResponses: [], errorMsg: 'Sample error' })), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseAsiafly(changed((order) => Object.assign(order, { orderNo: 'C1100000000025' })), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses a reply that is not a list of orders with dated, worded scans', () => {
    const scan = (row: Row) => changed((order) => Object.assign(order.trackResponses[0]!, row));
    for (const payload of [null, {}, { data: [] }, ['text'], Array.from({ length: 21 }, () => received()[0]),
      changed((order) => Object.assign(order, { trackResponses: {} })), scan({ Date: '2030/2/30 09:00:00' }), scan({ Date: '' }), scan({ Content: ' ' })]) {
      expect(() => parseAsiafly(payload, NUMBER), JSON.stringify(payload)?.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('keeps a refusal, a moved route and a page apart', async () => {
    const cases: [Response, string][] = [
      [reply([]), 'not_found'],
      [reply('', { status: 302, headers: { Location: 'https://www.asiaflyexp.com/' } }), 'transport'],
      [reply('', { status: 404 }), 'transport'],
      [reply('', { status: 403 }), 'challenge'],
      [reply('<html><head><title>Just a moment...</title></head></html>'), 'challenge'],
      [reply('', { status: 429, headers: { 'Retry-After': '30' } }), 'rate_limited'],
      [reply('', { status: 503 }), 'maintenance'],
      [reply('<html><body>Waybill Tracking</body></html>'), 'schema'],
    ];
    for (const [response, kind] of cases) {
      await expect(carrier(replying(() => response.clone())).track({ number: NUMBER }), kind).rejects.toMatchObject({ kind });
    }
  });

  it('sends a request that fails to reach the site once more', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValue(reply(received()));
    await expect(carrier(fetcher).track({ number: NUMBER })).resolves.toMatchObject({ current_stage: 'accepted' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('recognizes a number its search holds, and not one it does not', async () => {
    await expect(carrier(replying(() => reply(received()))).recognize!(NUMBER))
      .resolves.toMatchObject({ known: true, lastActivityLocal: '2030-03-05T09:05:07' });
    await expect(carrier(replying(() => reply([]))).recognize!(NUMBER)).resolves.toEqual({ known: false });
    const fetcher = replying(() => reply(received()));
    await expect(carrier(fetcher).recognize!('C110')).resolves.toEqual({ known: false });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('stages every confirmed wording as recorded', () => {
    for (const { code, wording, stage } of statuses.entries) {
      expect(statusMapAnswer({ carrier: 'asiafly', providerCode: code, description: wording }), wording).toEqual({ kind: 'mapped', stage });
    }
  });
});
