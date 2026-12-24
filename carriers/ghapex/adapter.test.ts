import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP } from './adapter.js';
import { ghapexSpellings, normalizeGhapexNumber, parseGhapexReply } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const FOUND = 'GHX00000000025', UNKNOWN = 'GHX00000000017';
const order = (JSON.parse(found) as { data: Record<string, unknown> }).data;
const withOrder = (changes: Record<string, unknown>) => JSON.stringify({ data: { ...order, ...changes } });
const json = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Ghapex references', () => {
  it('keeps the letter case and asks the spellings the page asks first', () => {
    expect(normalizeGhapexNumber(' gh x-0001 ')).toBe('ghx-0001');
    expect(ghapexSpellings('Ghx-0001')).toEqual(['Ghx-0001', 'GHX-0001', 'ghx-0001', 'Ghx0001', 'GHX0001', 'ghx0001']);
    expect(ghapexSpellings(FOUND)).toEqual([FOUND, FOUND.toLowerCase()]);
    for (const other of ['', 'GH1', '-GHX0001', 'GHX/0001', 'G'.repeat(41)]) {
      expect(() => normalizeGhapexNumber(other), other).toThrow('4 to 40 letters');
    }
  });
});

describe('Ghapex replies', () => {
  it('reads the order’s status and its logs newest first, the sender and the receiver, without the staff or the phone', () => {
    const result = parseGhapexReply(found, FOUND);
    expect(result.events!.map(({ time, description }) => [time, description])).toEqual([
      ['2026-03-08T10:00:00.000Z', 'delivered'],
      ['2026-03-08T07:00:00.000Z', 'assigned to rider'],
      ['2026-03-07T16:00:00.000Z', 'at central hub'],
      ['2026-03-07T13:00:00.000Z', 'picked up'],
      ['2026-03-07T08:00:00.000Z', 'order created'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', provider_code: 'delivered', last_status_text: 'Delivered',
      last_update: '2026-03-08T10:00:00.000Z', expected_delivery: null });
    expect(result).toMatchObject({ sender_name: 'Synthetic Sender', receiver_name: 'Synthetic Receiver', receiver_address: 'Synthetic location' });
    expect(JSON.stringify(result)).not.toMatch(/Synthetic (?:Staff|Rider)|0000000000/);
    expect(viewerText(result)).not.toMatch(/Synthetic (?:Receiver|location)/);
  });

  it('reads an order without logs as its status alone, and an unknown status without a stage', () => {
    expect(parseGhapexReply(withOrder({ status: 'At Local Hub', logs: [] }), FOUND)).toMatchObject({ current_stage: 'in_transit', summary_only: true, events: [] });
    expect(parseGhapexReply(withOrder({ status: 'On hold' }), FOUND)).toMatchObject({ status: 'unknown', provider_code: 'on hold' });
    expect(parseGhapexReply(JSON.stringify(order), 'ghx-00000000025')).toMatchObject({ current_stage: 'delivered' });
  });

  it('keeps an empty answer and another reference’s order apart from a missing parcel', () => {
    for (const body of [JSON.stringify({ data: {} }), JSON.stringify({ data: null }), withOrder({ reference: 'GHX00000000033' }), withOrder({ reference: undefined })]) {
      expect(() => parseGhapexReply(body, FOUND), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', withOrder({ logs: {} }), withOrder({ logs: ['x'] }),
      withOrder({ logs: [{ event: 'picked up', date_created: '2026-03-07' }] }), withOrder({ logs: [{ event: 'picked up', date_created: { _seconds: 12 } }] })]) {
      expect(() => parseGhapexReply(body, FOUND), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });
});

describe('Ghapex tracking adapter', () => {
  it('asks each spelling in turn and reads not found only when none is known', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(missing, { status: 404 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'ghx-00000000017' })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url]) => String(url).slice(LOOKUP.length))).toEqual(
      ['ghx-00000000017', 'GHX-00000000017', 'ghx00000000017', 'GHX00000000017']);
    await expect(tracker.recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    expect(tracker).toMatchObject({ id: 'ghapex', recordsSteps: true, steps: ['direct', 'retry'] });
    await expect(tracker.track({ number: 'G1' })).rejects.toMatchObject({ kind: 'invalid_input' });
  });

  it('stops at the spelling the tracker knows', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) =>
      (String(url).endsWith(FOUND) ? json(found) : json(missing, { status: 404 })));
    await expect(adapter(environment(fetcher)).track({ number: FOUND.toLowerCase() })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('keeps refusals, block pages and missing routes apart from a missing parcel', async () => {
    const answer = async (response: () => Response) => adapter(environment(vi.fn<typeof fetch>().mockImplementation(async () => response())))
      .track({ number: FOUND }, { budgetMs: 2000 }).catch((error: unknown) => error);
    expect(await answer(() => json('{"code":"rate_limited"}', { status: 429 }))).toMatchObject({ kind: 'rate_limited' });
    expect(await answer(() => new Response('<html>Attention Required! | Cloudflare</html>', { status: 403, headers: { 'Content-Type': 'text/html' } }))).toMatchObject({ kind: 'challenge' });
    expect(await answer(() => new Response('<html>Just a moment...</html>', { headers: { 'Content-Type': 'text/html' } }))).toMatchObject({ kind: 'challenge' });
    expect(await answer(() => new Response('404 page not found', { status: 404, headers: { 'Content-Type': 'text/plain' } }))).toMatchObject({ kind: 'transport' });
    expect(await answer(() => json('{"code":"internal","status":500}', { status: 500 }))).not.toMatchObject({ kind: 'not_found' });
    expect(await answer(() => json('{'))).toMatchObject({ kind: 'schema' });
  });
});

describe('Ghapex statuses', () => {
  it('maps each status of the tracking page', () => {
    for (const entry of statuses.entries) {
      expect(statusMap.stage(entry.code, entry.wording), entry.code).toBe(entry.stage);
      expect(statusMapAnswer({ carrier: 'ghapex', providerCode: entry.code, description: entry.wording })).toMatchObject({ kind: 'mapped', stage: entry.stage });
    }
    expect(statusMap.stage('Out For Delivery', '')).toBe('out_for_delivery');
  });
});
