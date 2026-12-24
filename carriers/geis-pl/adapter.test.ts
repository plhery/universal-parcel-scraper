import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, geisPlTrackingUrl } from './adapter.js';
import { normalizeGeisPlNumber, parseGeisPl } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.html');
const missing = fixture('not-found.html');
// The public sample the found page answers, and the invented number the not-found page answers.
const SAMPLE = '2584500021846';
const UNKNOWN = '9999999999901';
const reply = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Geis PL', () => {
  it('reads the history newest first with the Geis Group status numbers, and the category as the service, and leaves the pieces out', () => {
    const result = parseGeisPl(found, SAMPLE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: null, last_update_local: '2025-02-13T12:27:00', expected_delivery: null, weight_kg: 9,
      service_name: 'Home Delivery Standard' });
    expect(result.events).toHaveLength(11);
    expect(result.events!.slice(0, 4).map((event) => [event.time ?? event.local_time, event.provider_code, event.description, event.location, event.stage])).toEqual([
      ['2025-02-13T12:27:00', '70', 'Delivered', 'Modletice', 'delivered'],
      ['2025-02-13T11:50:00+01:00', '50', 'Loading to delivery truck', 'Ilsfeld, DE', 'out_for_delivery'],
      ['2025-02-13T07:31:00', '215', 'Delivery scheduled on 2nd tour', undefined, 'in_transit'],
      ['2025-02-11T12:00:00', '213', 'Delivery requested on another day', 'Modletice', undefined],
    ]);
    expect(result.events!.at(-1)).toMatchObject({ time: '2025-02-06T14:48:41+01:00', provider_code: '10', location: 'Modletice, CZ', stage: 'accepted' });
    expect(JSON.stringify(result)).not.toMatch(/gportal|Standard pallet|Pick up of shipment/);
  });

  it('names who took delivery when the summary does', () => {
    const named = found.replace('<th>Delivered to</th><td></td>', '<th>Delivered to</th><td>Jane Example</td>');
    expect(parseGeisPl(named, SAMPLE)).toMatchObject({ status: 'delivered', signed_by: 'Jane Example' });
    expect(parseGeisPl(found, SAMPLE)).not.toHaveProperty('signed_by');
  });

  it('reads the notice for the number as not found, and a page for another number or without its heading as no answer', () => {
    expect(() => parseGeisPl(missing, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseGeisPl(missing, '9999999999902')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseGeisPl(found, '2584500021847')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseGeisPl('<html><body>Access denied</body></html>', SAMPLE)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('takes 6 to 30 letters and digits, as typed with spaces, dots or hyphens', () => {
    expect(normalizeGeisPlNumber(' 2584 5000-2184.6 ')).toBe(SAMPLE);
    expect(normalizeGeisPlNumber('pl123456')).toBe('PL123456');
    for (const number of ['12345', 'ABCDEFGH', '1'.repeat(31), '12345;678']) {
      expect(() => normalizeGeisPlNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('asks the English page with the number alone, and keeps refusals and moved pages apart from a missing consignment', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(missing));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(geisPlTrackingUrl(UNKNOWN));
    expect(String(url)).toBe(`https://www.geis.pl/en/detail-of-cargo?packNumber=${UNKNOWN}`);
    expect(init).toMatchObject({ redirect: 'manual' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => reply(found));
    await expect(adapter(environment(answered)).recognize!(SAMPLE)).resolves.toMatchObject({ known: true });
    await expect(tracker.track({ number: 'ABCDEFGH' })).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    for (const [status, kind] of [[429, 'rate_limited'], [466, 'challenge'], [404, 'transport'], [302, 'transport'], [500, 'indeterminate']] as const) {
      const refused = vi.fn<typeof fetch>().mockResolvedValue(reply('', status));
      await expect(adapter(environment(refused)).track({ number: SAMPLE }), String(status)).rejects.toMatchObject({ kind });
    }
  });
});
