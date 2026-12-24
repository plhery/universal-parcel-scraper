import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { normalizeOnlineWorldwideNumber, parseOnlineWorldwideReply } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
// The cargo tracking page's placeholder example, and an invented number.
const FOUND = '34392751282', UNKNOWN = '99990000017';
const record = JSON.parse(found) as Record<string, unknown>;
const withRecord = (changes: Record<string, unknown>) => JSON.stringify({ ...record, ...changes });
const json = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/html; charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Online Worldwide numbers', () => {
  it('takes waybill numbers without spaces', () => {
    expect(normalizeOnlineWorldwideNumber(' 3439 2751 282 ')).toBe(FOUND);
    for (const other of ['', '12345', '3439/2751282', '1'.repeat(31)]) {
      expect(() => normalizeOnlineWorldwideNumber(other), other).toThrow('6 to 30 letters');
    }
  });
});

describe('Online Worldwide replies', () => {
  it('reads the public waybill’s scans newest first with their wall clocks and places', () => {
    const result = parseOnlineWorldwideReply(found, FOUND);
    expect(result.events).toHaveLength(16);
    expect(result.events!.slice(0, 3).map(({ local_time, description, location, stage }) => [local_time, description, location, stage])).toEqual([
      ['2026-08-03T11:11:00', 'Delivered', 'Alquoz Branch, United Arab Emirates', 'delivered'],
      ['2026-08-03T10:12:00', 'Shipment trip planned - Out for delivery', 'Dubai, United Arab Emirates', 'out_for_delivery'],
      ['2026-08-03T09:20:00', 'Out for Delivery', 'Alquoz Branch, United Arab Emirates', 'out_for_delivery'],
    ]);
    expect(result.events!.at(-1)).toMatchObject({ local_time: '2026-07-27T15:11:33', description: 'Shipment picked up', location: 'Guangzhou OP center', stage: 'accepted' });
    expect(result.events!.every((event) => event.stage && !event.time)).toBe(true);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', provider_code: '2', last_status_text: 'Delivered',
      last_update: null, last_update_local: '2026-08-03T11:11:00', expected_delivery: null, destination_country: 'AE' });
    // Synthetic: other countries, one of them unknown to the reader, which keeps its name.
    expect(parseOnlineWorldwideReply(withRecord({ country: 'Qatar' }), FOUND)).toMatchObject({ destination_country: 'QA' });
    expect(parseOnlineWorldwideReply(withRecord({ country: 'Atlantis' }), FOUND)).toMatchObject({ destination_country_name: 'Atlantis' });
    expect(parseOnlineWorldwideReply(withRecord({ country: '' }), FOUND)).not.toHaveProperty('destination_country_name');
  });

  it('falls back on the record’s code when no scan is staged', () => {
    const result = parseOnlineWorldwideReply(withRecord({ status: 3, traces: [{ time: '2026-07-27 15:11:33', location: '', desc: 'Held for inspection' }] }), FOUND);
    expect(result).toMatchObject({ current_stage: 'exception', provider_code: '3', last_status_text: 'Held for inspection' });
    expect(result.events![0]).not.toHaveProperty('stage');
  });

  it('reads a record without scans as no history, since the tracker answers unknown numbers the same way', () => {
    expect(() => parseOnlineWorldwideReply(missing, UNKNOWN)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'no_history' }));
  });

  it('keeps a failed lookup and another number’s record apart from a missing parcel', () => {
    for (const body of [JSON.stringify({ code: 0, msg: 'Please enter waybill number' }), withRecord({ waybill_no: '34392751283', track_no: '34392751283' })]) {
      expect(() => parseOnlineWorldwideReply(body, FOUND), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', withRecord({ traces: {} }), withRecord({ traces: ['x'] }), withRecord({ status: '2' }),
      withRecord({ traces: [{ time: '2026/07/27 15:11', desc: 'Delivered' }] }), withRecord({ traces: [{ time: '2026-02-30 15:11:00', desc: 'Delivered' }] })]) {
      expect(() => parseOnlineWorldwideReply(body, FOUND), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });
});

describe('Online Worldwide tracking adapter', () => {
  it('asks the endpoint the page asks', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(found));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: FOUND })).resolves.toMatchObject({ current_stage: 'delivered' });
    await expect(tracker.recognize!(FOUND)).resolves.toMatchObject({ known: true });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`${LOOKUP}?bill_no=${FOUND}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', redirect: 'manual' });
    expect(tracker).toMatchObject({ id: 'online-worldwide-logistics', recordsSteps: true, steps: ['direct', 'retry'] });
    await expect(tracker.track({ number: '1' })).rejects.toMatchObject({ kind: 'invalid_input' });
  });

  it('keeps refusals, block pages and redirects apart from a missing parcel', async () => {
    const answer = async (response: () => Response) => adapter(environment(vi.fn<typeof fetch>().mockImplementation(async () => response())))
      .track({ number: FOUND }, { budgetMs: 2000 }).catch((error: unknown) => error);
    expect(await answer(() => json('{}', { status: 429 }))).toMatchObject({ kind: 'rate_limited' });
    expect(await answer(() => json('<html><title>Access denied</title></html>', { status: 403 }))).toMatchObject({ kind: 'challenge' });
    expect(await answer(() => json('<html><body>安全验证</body></html>'))).toMatchObject({ kind: 'challenge' });
    expect(await answer(() => new Response(null, { status: 302, headers: { Location: '/' } }))).toMatchObject({ kind: 'transport' });
    expect(await answer(() => json('Fatal error'))).toMatchObject({ kind: 'schema' });
    expect(await answer(() => json('{'))).toMatchObject({ kind: 'schema' });
    expect(await answer(() => json(missing))).toMatchObject({ kind: 'indeterminate' });
  });
});

describe('Online Worldwide statuses', () => {
  it('maps each code and scan', () => {
    for (const entry of statuses.entries as { code?: string; wording: string; stage?: string }[]) {
      expect(statusMap.stage(entry.code ?? null, entry.wording), entry.wording).toBe(entry.stage);
      expect(statusMapAnswer({ carrier: 'online-worldwide-logistics', providerCode: entry.code, description: entry.wording }))
        .toMatchObject(entry.stage ? { kind: 'mapped', stage: entry.stage } : { kind: 'intentional_gap' });
    }
  });
});
