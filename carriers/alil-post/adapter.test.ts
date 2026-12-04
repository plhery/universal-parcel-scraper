import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, ALIL_POST_LOOKUP, ALIL_POST_PAGE, alilPostRequest, alilPostResult, AlilPostTracker, normalizeAlilPostNumber,
  parseAlilPostCarrier, parseAlilPostOps } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const ops = fixture('found-ops.json');
const scans = fixture('found-carrier.json');
const missing = fixture('not-found.json');
const failed = fixture('carrier-error.json');
const NUMBER = 'AP1000000001';
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const row = (datetime: string, message: string) => ({ datetime, message, country: 'ISRAEL', city: 'Haifa', source: 'ops' });

describe('Alil Post replies', () => {
  it('reads Alil Post’s steps and the carrier’s scans newest first on their wall clocks', () => {
    const { rows, carrier } = parseAlilPostOps(ops, NUMBER.toLowerCase());
    expect(carrier).toBe(true);
    const result = alilPostResult([...rows, ...parseAlilPostCarrier(scans)]);
    expect(result.events!.map(({ local_time, description, location }) => [local_time, description, location ?? null])).toEqual([
      ['2026-03-11T17:48:30', 'Delivered', 'Lviv, UKRAINE'],
      ['2026-03-10T13:27:05', 'Arrived at the branch', 'Lviv, UKRAINE'],
      ['2026-03-09T08:12:44', 'In transit', 'UKRAINE'],
      ['2026-03-05T10:02:11', 'Shipment created but not submitted for delivery', 'Kyiv, UKRAINE'],
      ['2026-03-05T09:15:00', 'Parcel sent to Ukraine', 'Tel Aviv, ISRAEL'],
      ['2026-03-03T16:40:00', 'Parcel accepted at the warehouse', 'Tel Aviv, ISRAEL'],
      ['2026-03-02T11:05:00', 'Order received', 'Haifa, ISRAEL'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update: null,
      last_update_local: '2026-03-11T17:48:30', expected_delivery: null });
    expect(result).not.toHaveProperty('history_truncated');
  });

  it('reads an order still in Israel by its steps alone, and one whose carrier scans failed as partial', () => {
    const inIsrael = JSON.stringify({ events: [row('10.03.2026 09:00', 'Order received')], carrier: false });
    const { rows, carrier } = parseAlilPostOps(inIsrael, NUMBER);
    expect(carrier).toBe(false);
    expect(alilPostResult(rows).events).toEqual([expect.objectContaining({ local_time: '2026-03-10T09:00:00', location: 'Haifa, ISRAEL' })]);
    expect(alilPostResult(parseAlilPostOps(ops, NUMBER).rows, true)).toMatchObject({ history_truncated: true, last_status_text: 'Parcel sent to Ukraine' });
  });

  it('reads no step with the carriers to ask as not found, and no step without them as an order without history', () => {
    expect(() => parseAlilPostOps(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseAlilPostOps(JSON.stringify({ events: [], carrier: false }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseAlilPostOps(JSON.stringify({ error: 'x' }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseAlilPostCarrier(failed)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads other replies as schema errors', () => {
    for (const body of ['<html></html>', '[]', '{}', JSON.stringify({ events: {} }), JSON.stringify({ events: [], carrier: 'yes' })]) {
      expect(() => parseAlilPostOps(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    for (const rows of [['x'], [row('soon', 'Order received')], [row('2026-02-30 10:00:00', 'Order received')]]) {
      expect(() => alilPostResult(rows), JSON.stringify(rows)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => alilPostResult([row('', 'Order received'), row('2026-03-02 11:05', '')])).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('takes 5 to 40 letters, digits and hyphens with a digit', () => {
    expect(normalizeAlilPostNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['AP12', 'ALILPOST', `${NUMBER},${NUMBER}`, '1'.repeat(41)]) {
      expect(() => normalizeAlilPostNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Alil Post', 'AlilPost']) expect(carrierIdFromName(name), name).toBe('alil-post');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('alil-post');
  });
});

describe('Alil Post tracker', () => {
  const tracker = (...replies: Response[]) => {
    const scopes: string[] = [];
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      expect([String(url), init?.method, headers.get('referer'), headers.get('content-type')])
        .toEqual([ALIL_POST_LOOKUP, 'POST', ALIL_POST_PAGE, 'application/json']);
      const body = JSON.parse(String(init?.body)) as { number: string; lang: string; scope: string };
      expect([body.number, body.lang]).toEqual([NUMBER, 'en']);
      scopes.push(body.scope);
      return replies.shift()!;
    });
    return { fetcher, scopes, tracker: new AlilPostTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks for Alil Post’s steps, then the carrier’s scans, as the page does', async () => {
    expect(alilPostRequest(NUMBER, 'ops')).toBe(`{"number":"${NUMBER}","lang":"en","scope":"ops"}`);
    const found = tracker(json(ops), json(scans));
    await expect(found.tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    expect(found.scopes).toEqual(['ops', 'carrier']);
    const partial = tracker(json(ops), json(failed, 502));
    await expect(partial.tracker.fetch(NUMBER)).resolves.toMatchObject({ history_truncated: true, events: expect.any(Array) });
    const unknown = tracker(json(missing));
    await expect(unknown.tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    expect(unknown.scopes).toEqual(['ops']);
    await expect(adapter(environment(tracker(json(missing)).fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited, failed and moved answers', async () => {
    await expect(tracker(json('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json(failed, 502)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(tracker(json('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    await expect(tracker(json(ops), json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json(ops), json('<html></html>', 502)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});
