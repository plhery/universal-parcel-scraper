import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizePotatoshipNumber, parsePotatoshipReply, PotatoshipTracker } from './adapter.js';

// A made-up order number, and the web app's answer for an order the firm does not hold, as it gave it.
const UNKNOWN = 'B00000';
const NOT_FOUND = '{"ok":false,"error":"NOT_FOUND"}';
const SCRIPT = 'https://script.google.com/macros/s/AKfycbz9WRznW7k8lPONAmuF7QBPnTH8QLzpYs80jbMO6Ypv1lP2k5UWgrG5o0sS1gqxzf8P/exec';
const OUTPUT = 'https://script.googleusercontent.com/macros/echo?user_content_key=TESTKEY&lib=TESTLIB';
// A synthetic order in the layout of the page's own demo data: days only, newest first, the local carrier once in customs.
const order = (result: Record<string, unknown>) => JSON.stringify({ ok: true, result: { order: UNKNOWN, ...result } });
const CUSTOMS = order({ stage: 'CUSTOMS', clearanceDays: '2–5', overdue: false, carrier: 'Australia Post', tracking: 'TEST0000000001',
  events: [{ code: 'CUSTOMS', date: '2026-09-30' }, { code: 'FLIGHT', date: '2026-09-28' }, { code: 'LEFT', date: '2026-09-27' }] });
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const redirect = (location: string) => new Response('', { status: 302, headers: { Location: location } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('PotatoShip', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['PotatoShip', '小薯物流']) expect(carrierIdFromName(name), name).toBe('potatoship');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('potatoship');
  });

  it('asks the web app, follows Google’s redirect to its output, and reads NOT_FOUND as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementationOnce(async () => redirect(OUTPUT)).mockImplementationOnce(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([`${SCRIPT}?order=${UNKNOWN}`, OUTPUT]);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', redirect: 'manual' });
  });

  it('reads the order’s days, its stage and the local carrier it hands over to', () => {
    const result = parsePotatoshipReply(CUSTOMS, UNKNOWN);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'customs', current_stage_source: 'carrier_map', last_update: null,
      last_update_local: '2026-09-30', delivery_carrier: 'australia-post', delivery_tracking_number: 'TEST0000000001' });
    expect(result.events!.map((event) => [event.local_time, event.provider_code, event.stage])).toEqual([
      ['2026-09-30', 'CUSTOMS', 'customs'], ['2026-09-28', 'FLIGHT', 'in_transit'], ['2026-09-27', 'LEFT', 'in_transit']]);
    expect(parsePotatoshipReply(order({ stage: 'CUSTOMS', carrier: 'Somebody Else', tracking: '',
      events: [{ code: 'CUSTOMS', date: '2026-09-20' }] }), UNKNOWN)).not.toHaveProperty('delivery_carrier');
  });

  it('lists an order still in processing without a history', () => {
    expect(() => parsePotatoshipReply(order({ stage: 'PROCESSING', events: [] }), UNKNOWN)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('never reads another refusal, another order, a foreign redirect or a malformed reply as not found', async () => {
    const read = (body: string) => () => parsePotatoshipReply(body, UNKNOWN);
    expect(read('{"ok":false,"error":"BUSY"}')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read(CUSTOMS.replace(`"order":"${UNKNOWN}"`, '"order":"B00001"'))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(order({ stage: 'LOST', events: [] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(order({ stage: 'FLIGHT', events: [{ code: 'FLIGHT', date: 'soon' }] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    const away = vi.fn<typeof fetch>().mockImplementation(async () => redirect('https://example.com/elsewhere'));
    await expect(new PotatoshipTracker({ fetcher: away }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
    expect(away).toHaveBeenCalledTimes(1);
  });

  it('sends nothing for a number the page would not take', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', '17655', 'B17655X', 'B1,B2']) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizePotatoshipNumber('ｂ 17655')).toBe('B17655');
  });
});
