import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, normalizeSenpexNumber, parseSenpexReply, SENPEX_LOOKUP, SenpexTracker } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const GUID = 'A0000000-0000-4000-8000-000000000001';
const CODE = 'zz0001';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (...data: unknown[]) => JSON.stringify({ code: '0', msgtext: '', data });
// The service's answer to a request without the fields the page's script adds.
const failed = JSON.stringify({ code: '2', msgtext: 'Variable "log_device_id" not found on post.', short: 'DataVarNotFound', details: [] });

describe('Senpex replies', () => {
  it('reads the history newest first on its wall clocks, staged by the documented status codes', () => {
    for (const asked of [GUID.replace(/-/g, ''), CODE.toUpperCase()]) {
      const result = parseSenpexReply(found, asked);
      expect(result.events!.map(({ local_time, description, stage, provider_code }) => [local_time, description, stage, provider_code])).toEqual([
        ['2026-03-11T10:52:47', 'Item is delivered', 'delivered', '40'],
        ['2026-03-11T10:48:02', 'Arrived to drop-off location', 'out_for_delivery', '35'],
        ['2026-03-11T10:26:31', 'Item in transit', 'out_for_delivery', '30'],
        ['2026-03-11T10:20:05', 'Arrived to pickup location', 'registered', '25'],
        ['2026-03-11T10:01:40', 'Courier selected', 'registered', '20'],
        ['2026-03-11T10:00:12', 'Package paid', 'registered', '10'],
      ]);
      expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
        last_status_text: 'Item is delivered', last_update: null, last_update_local: '2026-03-11T10:52:47', expected_delivery: null });
      expect(result.summary_only).toBeUndefined();
      expect(result).toMatchObject({ sender_name: 'Test Sender', receiver_name: 'Test Receiver', receiver_address: '2 Test Avenue, Test City',
        courier_name: 'Test Courier', courier_phone: '0000000000' });
      expect(viewerText(result)).not.toMatch(/Test (?:Receiver|Avenue|Courier)|0000000000/);
      for (const cell of ['call the office', '12345']) {
        const other = parseSenpexReply(found.replace('"accepted_courier_cell": "0000000000"', `"accepted_courier_cell": "${cell}"`), asked);
        expect(other).toMatchObject({ courier_name: 'Test Courier' });
        expect(other, cell).not.toHaveProperty('courier_phone');
      }
      expect(JSON.stringify(result)).not.toMatch(/Test (?:Street|order|description)|image_list2|20\.00/);
    }
  });

  it('reads an order without history as its status alone, the status over the history', () => {
    expect(parseSenpexReply(answer({ pack_guid: GUID, pack_status: '22', status_sender: 'Started working' }), GUID)).toEqual({
      status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map', last_status_text: 'Started working',
      last_update: null, summary_only: true, provider_code: '22', expected_delivery: null, events: [] });
    expect(parseSenpexReply(answer({ pack_status: 200, status_sender: 'Cancelled order' }), CODE)).toMatchObject({ current_stage: 'exception' });
    expect(parseSenpexReply(answer({ pack_status: '30', history: [{ pack_status: '35', operation_date: '2026-03-11 10:48:02',
      operation_name: 'Arrived to drop-off location' }] }), CODE)).toMatchObject({ current_stage: 'out_for_delivery', last_status_text: 'Arrived to drop-off location' });
    expect(parseSenpexReply(answer({ pack_status: '999', status_sender: 'Item is delivered' }), CODE))
      .toMatchObject({ current_stage: 'delivered', provider_code: '999' });
  });

  it('reads the explicit not-found answers as not found, failures and other orders as inconclusive', () => {
    for (const body of [missing, answer()]) expect(() => parseSenpexReply(body, CODE), body).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of [failed, answer({ pack_guid: 'A0000000-0000-4000-8000-000000000002', pack_status: '40' }),
      answer({ tracking_code: 'zz0002', pack_status: '40' })]) {
      expect(() => parseSenpexReply(body, body.includes('zz0002') ? CODE : GUID), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    // A code and a GUID are different ids: an entry naming the other kind is not another order.
    expect(parseSenpexReply(answer({ pack_guid: GUID, pack_status: '40' }), CODE)).toMatchObject({ current_stage: 'delivered' });
  });

  it('reads an order with nothing to show as without history, and other replies as schema errors', () => {
    expect(() => parseSenpexReply(answer({ pack_guid: GUID }), GUID)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '{}', JSON.stringify({ code: '0', data: {} }), answer('x'), answer({ pack_status: 'x' }),
      answer({ pack_status: '40', history: {} }), answer({ pack_status: '40', history: ['x'] }),
      answer({ pack_status: '40', history: [{ operation_name: 'Package paid', operation_date: 'soon' }] }),
      answer({ pack_status: '40', history: [{ operation_name: 'Package paid', operation_date: '2026-02-30 10:00:00' }] })]) {
      expect(() => parseSenpexReply(body, CODE), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes a code in lower case and a GUID in capitals with its hyphens', () => {
    expect(normalizeSenpexNumber(` ${CODE.toUpperCase()} `)).toBe(CODE);
    expect(normalizeSenpexNumber(GUID.replace(/-/g, '').toLowerCase())).toBe(GUID);
    expect(normalizeSenpexNumber(`${GUID.replace(/-/g, '')}2026031110000`)).toBe(`${GUID}2026031110000`);
    for (const other of ['zz1', 'SENPEX', `${CODE},${CODE}`, `a${'1'.repeat(64)}`]) {
      expect(() => normalizeSenpexNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Senpex', 'Senpex Inc.']) expect(carrierIdFromName(name), name).toBe('senpex');
    expect(detectCarrierMatch(CODE).candidates ?? []).not.toContain('senpex');
    expect(detectCarrierMatch(GUID).candidates ?? []).not.toContain('senpex');
  });
});

describe('Senpex tracker', () => {
  const tracker = (...replies: (() => Response)[]) => {
    const markets: string[] = [];
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      expect([String(url), init?.method, headers.get('content-type'), headers.get('origin')])
        .toEqual([SENPEX_LOOKUP, 'POST', 'application/json', 'https://web.senpex.com']);
      expect(headers.get('pcountry')).toBe(headers.get('country'));
      const [body] = JSON.parse(String(init?.body)) as Record<string, unknown>[];
      expect(body).toMatchObject({ pack_guid: CODE, track_type: 2, include_history: true, log_device_id: 'Admin Panel', log_device_type: 'WEB_PAGE' });
      markets.push(headers.get('country')!);
      return replies[markets.length - 1]!();
    });
    return { fetcher, markets, tracker: new SenpexTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks the United States, then Canada for an id the first does not hold', async () => {
    const first = tracker(json(found));
    await expect(first.tracker.fetch(CODE.toUpperCase())).resolves.toMatchObject({ status: 'delivered' });
    expect(first.markets).toEqual(['us']);
    const second = tracker(json(missing), json(found));
    await expect(second.tracker.fetch(CODE)).resolves.toMatchObject({ status: 'delivered' });
    expect(second.markets).toEqual(['us', 'ca']);
    const neither = tracker(json(missing), json(answer()));
    await expect(neither.tracker.fetch(CODE)).rejects.toMatchObject({ kind: 'not_found' });
    expect(neither.markets).toEqual(['us', 'ca']);
    const refused = tracker(json(failed));
    await expect(refused.tracker.fetch(CODE)).rejects.toMatchObject({ kind: 'indeterminate' });
    expect(refused.markets).toEqual(['us']);
    await expect(adapter(environment(tracker(json(missing), json(missing)).fetcher)).recognize!(CODE)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(json('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(CODE)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('<html><title>403 Forbidden</title></html>', 403)).tracker.fetch(CODE)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('{}', 429)).tracker.fetch(CODE)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json('<html></html>', 404)).tracker.fetch(CODE)).rejects.toMatchObject({ kind: 'transport' });
    await expect(tracker(json(missing), json('<html></html>', 502)).tracker.fetch(CODE)).rejects.toMatchObject({ kind: 'transport' });
  });
});
