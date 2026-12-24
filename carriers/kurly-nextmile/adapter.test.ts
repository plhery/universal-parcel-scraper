import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, KURLY_NEXTMILE_SITE, kurlyLevelStage, kurlyNextmileLookup, KurlyNextmileTracker, kurlyStepStage, normalizeKurlyNextmileNumber,
  parseKurlyNextmileReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = '123456789012';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (data: unknown, code = 0) => JSON.stringify({ error_code: code, error_message: '정상적으로 처리되었습니다.', error_data: null, data });

describe('Kurly Next Mile replies', () => {
  it('reads the rows newest first on their wall clocks, staged by the page’s progress rail', () => {
    const result = parseKurlyNextmileReply(found, NUMBER);
    expect(result.events!.map(({ local_time, description, location, stage }) => [local_time, description, location ?? null, stage])).toEqual([
      ['2026-03-11T07:55:12', '배송완료', '송파TC', 'delivered'],
      ['2026-03-11T06:40:00', '배송출발', null, 'out_for_delivery'],
      ['2026-03-11T02:10:00', 'TC 도착', '송파TC', 'in_transit'],
      ['2026-03-10T15:30:00', '집화', '예시상점', 'accepted'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '배송완료', last_update: null, last_update_local: '2026-03-11T07:55:12', expected_delivery: null,
      courier_name: '홍길동', delivery_note: '문 앞 보관' });
    expect(viewerText(result)).not.toMatch(/홍길동|보관/);
    expect(JSON.stringify(result)).not.toMatch(/송파센터|FC/);
  });

  it('takes the stage from the level the page lights, else from the rows, and reads a clock with an offset as an instant', () => {
    expect([0, 1, 2, 3, 4, 5, '3', null].map(kurlyLevelStage)).toEqual([undefined, 'accepted', 'in_transit', 'out_for_delivery', 'delivered', undefined,
      'out_for_delivery', undefined]);
    expect(['집화', 'TC 도착', 'tc도착', '배송 출발', '배송완료', '배송중'].map(kurlyStepStage))
      .toEqual(['accepted', 'in_transit', 'in_transit', 'out_for_delivery', 'delivered', undefined]);
    const rows = [{ date_time: '2026-03-10 15:30', location: null, status: '집화' }, { date_time: '2026-03-11T09:00:00+09:00', location: '송파TC', status: '배송중' },
      { date_time: null, status: '배송완료' }, { date_time: '2026-03-11T10:00:00', status: null }];
    const unlit = parseKurlyNextmileReply(answer({ invoice_no: NUMBER, trace_infos: rows }), NUMBER);
    expect(unlit.events!.map(({ time, local_time, description }) => [time ?? local_time, description])).toEqual([
      ['2026-03-11T09:00:00+09:00', '배송중'],
      ['2026-03-10T15:30:00', '집화'],
    ]);
    expect(unlit).toMatchObject({ status: 'in_transit', current_stage: 'accepted', last_status_text: '배송중', last_update: '2026-03-11T09:00:00+09:00' });
    expect(unlit).not.toHaveProperty('last_update_local');
    expect(parseKurlyNextmileReply(answer({ invoice_no: NUMBER, level: 3, trace_infos: rows }), NUMBER))
      .toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'carrier_map' });
  });

  it('reads an empty answer as not found, failures and other numbers as inconclusive', () => {
    expect(() => parseKurlyNextmileReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of [answer(null, 500), answer({ invoice_no: '123456789013', level: 1, trace_infos: [] })]) {
      expect(() => parseKurlyNextmileReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    // The waybill named with or without its hyphens is the one asked.
    const hyphenated = { invoice_no: '210S0JA9R1K00111260001', level: 1, trace_infos: [{ date_time: '2026-03-10T15:30:00', location: '', status: '집화' }] };
    expect(parseKurlyNextmileReply(answer(hyphenated), '210-s0-ja9r1k0011126-0001')).toMatchObject({ current_stage: 'accepted' });
  });

  it('reads a waybill without rows as without history, and other replies as schema errors', () => {
    expect(() => parseKurlyNextmileReply(answer({ invoice_no: NUMBER, level: 1, trace_infos: null }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '{}', '[]', JSON.stringify({ error_code: 0 }), answer('x'), answer({ trace_infos: {} }), answer({ trace_infos: ['x'] }),
      answer({ trace_infos: [{ date_time: '10/03/2026 15:30', status: '집화' }] }), answer({ trace_infos: [{ date_time: '2026-02-30T15:30:00', status: '집화' }] })]) {
      expect(() => parseKurlyNextmileReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 8 to 40 letters, digits and hyphens with a digit', () => {
    expect(normalizeKurlyNextmileNumber(' 210-s0-ja9r1k0011126-0001 ')).toBe('210-S0-JA9R1K0011126-0001');
    expect(normalizeKurlyNextmileNumber('1234 5678 9012')).toBe(NUMBER);
    for (const other of ['1234567', 'KURLY-NEXTMILE', `${NUMBER},${NUMBER}`, '1'.repeat(41)]) {
      expect(() => normalizeKurlyNextmileNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Kurly Next Mile', 'Kurly Nextmile', '컬리넥스트마일']) expect(carrierIdFromName(name), name).toBe('kurly-nextmile');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('kurly-nextmile');
  });
});

describe('Kurly Next Mile tracker', () => {
  const tracker = (reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      expect([String(url), init?.method, headers.get('origin'), headers.get('referer')])
        .toEqual([kurlyNextmileLookup(NUMBER), 'GET', KURLY_NEXTMILE_SITE, `${KURLY_NEXTMILE_SITE}/`]);
      return reply();
    });
    return { fetcher, tracker: new KurlyNextmileTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks the service the page asks and reads its answers', async () => {
    expect(kurlyNextmileLookup(NUMBER)).toBe(`https://dos-app-api.kurly.com/la-tms/tracker/nextmile/${NUMBER}`);
    await expect(tracker(json(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(json(missing)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(json(missing));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(json('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json('{"code":404,"message":"No static resource","data":null}', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});
