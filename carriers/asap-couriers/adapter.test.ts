import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, AsapTracker, normalizeAsapNumber, parseAsapEvents, readAsapPage } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
// A made-up number. The not-found page and the unavailable events are the tracker's own; the found page and events are synthetic.
const UNKNOWN = 'AS00000001';
const NOT_FOUND = fixture('not-found.html');
const FOUND = fixture('found.html');
const EVENTS = fixture('events.json');
const UNAVAILABLE = fixture('events-unavailable.json');
const html = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=UTF-8' } });
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const events = (rows: unknown[]) => JSON.stringify({ ok: true, events: rows });

describe('ASAP Couriers', () => {
  it('takes the firm’s name and claims no shape', () => {
    expect(carrierIdFromName('ASAP Couriers')).toBe('asap-couriers');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('asap-couriers');
  });

  it('reads the tracking page’s notice as not found without asking for events', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => html(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0]![0])).toBe(`https://asapcouriers.gr/tracking?number=${UNKNOWN}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', redirect: 'manual' });
  });

  it('asks the events of the serial the card names and reads them newest first, leaving people and cash out', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementationOnce(async () => html(FOUND)).mockImplementationOnce(async () => json(EVENTS));
    const result = await adapter(environment(fetcher)).track({ number: UNKNOWN });
    expect(String(fetcher.mock.calls[1]![0])).toBe(`https://asapcouriers.gr/api/public/tracking-events.php?serial=${UNKNOWN}`);
    expect(result.events!.map((event) => [event.local_time, event.provider_code, event.description, event.stage])).toEqual([
      ['2026-11-19T13:22:05', '700', 'Παραδόθηκε', 'delivered'],
      // An event without a description takes the script's label for its code.
      ['2026-11-19T08:10:00', '600', 'Σε μεταφορά', 'in_transit'],
      ['2026-11-18T19:45:31', '1700', 'Παραδόθηκε στο Hub', 'in_transit'],
      ['2026-11-18T15:02:12', '500', 'Παρελήφθη από οδηγό', 'accepted'],
      ['2026-11-18T09:00:00', '100', 'Δημιουργήθηκε', 'registered'],
    ]);
    expect(JSON.stringify(result)).not.toMatch(/ΠΑΡΑΛΗΠΤΗΣ|ΟΔΟΣ|ΟΔΗΓΟΣ|25\.50/);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', provider_code: '700', last_update: null,
      last_update_local: '2026-11-19T13:22:05' });
  });

  it('reads unloadable events as an error, an empty list as no history and an unknown code without a stage', () => {
    expect(() => parseAsapEvents(UNAVAILABLE)).toThrow(expect.objectContaining({ kind: 'transport' }));
    expect(() => parseAsapEvents(events([]))).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    const odd = parseAsapEvents(events([{ reason_code: 999, description: '', event_datetime: '2026-11-18 10:00:00' }]));
    expect(odd.events![0]).toMatchObject({ provider_code: '999', description: 'Status 999' });
    expect(odd.events![0]).not.toHaveProperty('stage');
  });

  it('never reads a malformed or challenged reply as not found', () => {
    expect(() => readAsapPage('<html><body>Maintenance</body></html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => readAsapPage('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => readAsapPage('<div id="tracking-card" data-serial=""></div>')).toThrow(expect.objectContaining({ kind: 'schema' }));
    const read = (body: string) => () => parseAsapEvents(body);
    expect(read('{}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(events([{ reason_code: '700', event_datetime: 'yesterday' }]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(events([{ reason_code: '700', event_datetime: '2026-02-30 10:00:00' }]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html><h1>502 Bad Gateway</h1></html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads another status as the tracker being unavailable, and sends nothing for a bad number', async () => {
    const failing = vi.fn<typeof fetch>().mockImplementation(async () => html('<html>Error</html>', 500));
    await expect(new AsapTracker({ fetcher: failing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
    const unused = vi.fn<typeof fetch>();
    for (const number of ['A1', 'AS/0001', 'ABCDEFG', '1'.repeat(41)]) {
      await expect(adapter(environment(unused)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(unused).not.toHaveBeenCalled();
    expect(normalizeAsapNumber('as 00000001')).toBe(UNKNOWN);
  });
});
