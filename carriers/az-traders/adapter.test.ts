import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, AZ_API, AZ_PAGE, AzTradersTracker, normalizeAzNumber, parseAzNonce, parseAzTraders } from './adapter.js';

// The number the sample slip on the tracking page marks, and an invented one.
const SAMPLE = '1800168010';
const UNKNOWN = '1800999999';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const PAGE = fixture('page-excerpt.html');
const FOUND = fixture('found.json');
const NOT_FOUND = fixture('not-found.json');
const found = () => JSON.parse(FOUND) as { success: boolean; data: { output: string } };
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, ...init });
const answering = (lookup: string, init: ResponseInit = {}) => vi.fn<typeof fetch>()
  .mockImplementation(async (url) => (String(url) === AZ_PAGE ? reply(PAGE, { headers: { 'Content-Type': 'text/html' } }) : reply(lookup, init)));
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('AZ Traders', () => {
  it('takes the firm’s names', () => {
    for (const name of ['AZ Traders', 'AZ TRADERS', 'AZ Business Solution']) expect(carrierIdFromName(name), name).toBe('az-traders');
  });

  it('reads the page’s nonce, posts the number with it and reads the order’s statuses newest first on their wall clocks', async () => {
    expect(parseAzNonce(PAGE)).toBe('b9877545da');
    const fetcher = answering(FOUND);
    const result = await adapter(environment(fetcher)).track({ number: ` ${SAMPLE} ` });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([[AZ_PAGE, 'GET'], [AZ_API, 'POST']]);
    const sent = new URLSearchParams(fetcher.mock.calls[1]![1]!.body as string);
    expect(Object.fromEntries(sent)).toMatchObject({ action: 'ewd_otp_get_order', order_number: SAMPLE, nonce: 'b9877545da' });
    expect(fetcher.mock.calls[1]![1]!.headers).toMatchObject({ Cookie: 'hc_js_gate=1' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.location, event.stage])).toEqual([
      ['2025-12-10T05:06:39', 'Arrived in ISB warehouse', 'Islamabad', 'in_transit'],
      ['2025-12-04T16:14:55', 'In Pakistan Customs', 'Islamabad', 'customs'],
      ['2025-12-03T10:41:56', 'In Transit', 'Guangzhou', 'in_transit'],
      ['2025-12-02T12:46:07', 'At China customs clearance', 'Guangzhou Airport', 'in_transit'],
      ['2025-12-01T11:04:56', 'Shipment out from China warehouse', 'Guangzhou Airport', 'in_transit'],
    ]);
    expect(result.events!.every((event) => event.time === undefined)).toBe(true);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_update: null, last_update_local: '2025-12-10T05:06:39' });
  });

  it('reads the plugin’s sentence for the number asked as not found, and any other refusal as inconclusive', async () => {
    await expect(adapter(environment(answering(NOT_FOUND))).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(adapter(environment(answering(NOT_FOUND))).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    expect(() => parseAzTraders(JSON.parse(NOT_FOUND), '1800999998')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseAzTraders({ success: false, data: { output: 'Please enter an email address.' } }, UNKNOWN))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads nothing for another order, a row of another layout or an invalid date', () => {
    const answer = found();
    expect(() => parseAzTraders(answer, '1800168011')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const swap = (from: string, to: string) => ({ ...answer, data: { output: answer.data.output.replace(from, to) } });
    expect(() => parseAzTraders(swap('01-12-2025 11:04:56', '31-02-2025 11:04:56'), SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseAzTraders(swap("<div class='ewd-otp-statuses'>\n\t\t\tGuangzhou Airport", '<span>'), SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseAzTraders({ success: true, data: {} }, SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('never reads a browser check, a refused nonce or an outage as not found, and sends nothing for a bad number', async () => {
    const run = (fetcher: typeof fetch) => new AzTradersTracker({ fetcher }).fetch(SAMPLE, { budgetMs: 5000 });
    const gate = '<!DOCTYPE html><html><head><title>Checking your browser&hellip;</title></head><body><script>document.cookie=\'hc_js_gate=1\'</script></body></html>';
    await expect(run(answering(gate))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(run(vi.fn<typeof fetch>().mockResolvedValue(reply(gate)))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(run(answering('-1', { status: 403 }))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(run(answering('Bad Gateway', { status: 503 }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(run(answering('{"success":true'))).rejects.toMatchObject({ kind: 'schema' });
    const unused = vi.fn<typeof fetch>();
    for (const number of ['18', '1800/168010', 'ABCDEF']) await expect(adapter(environment(unused)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(unused).not.toHaveBeenCalled();
    expect(normalizeAzNumber('1800 168010')).toBe(SAMPLE);
  });
});
