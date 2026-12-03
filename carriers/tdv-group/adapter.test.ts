import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { isTdvNotFound, normalizeTdvNumber, parseTdvReply } from './parser.js';
import { statusMap, tdvStage } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.txt');
const reply = JSON.parse(found);
const NUMBER = '26000017';
const withReply = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, ...fields });
const withSteps = (...steps: Record<string, unknown>[]) => withReply({ TrackAndTrace: steps });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answering = (body: string, status = 200) => vi.fn<typeof fetch>().mockImplementation(async () => new Response(body, { status }));

describe('TDV Group', () => {
  it('reads the steps newest first at their wall clocks, once each, staged by their codes', () => {
    const result = parseTdvReply(found, ` ${NUMBER} `);
    expect(result.events!.map(({ local_time, description, provider_code, stage }) => [local_time, description, provider_code, stage])).toEqual([
      ['2026-03-09T16:02:00', 'Delivered', 'DEL', 'delivered'],
      ['2026-03-09T08:30:00', 'In Distribution', 'DIS', 'out_for_delivery'],
      ['2026-03-04T07:05:00', 'In Warehouse', 'WHS', 'in_transit'],
      ['2026-03-03T14:40:00', 'In Collection', 'REC', 'accepted'],
      ['2026-03-02T09:12:00', 'Created', 'CRE', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: null, last_update_local: '2026-03-09T16:02:00', expected_delivery: null });
    expect(result.events!.every((event) => !event.time)).toBe(true);
    // The attached documents, such as the proof of delivery, are not read.
    expect(JSON.stringify(result)).not.toContain('POD');
  });

  it('reads the date and time layouts a SAP portal can give, and a step without a time as its day', () => {
    const at = (Date: unknown, Time: unknown) => parseTdvReply(withSteps({ ClientStatus: 'WHS', ClientStatusDesc: 'In Warehouse', Date, Time }), NUMBER)
      .events![0]!.local_time;
    expect(at('2026-03-04', '07:05')).toBe('2026-03-04T07:05:00');
    expect(at('04-03-2026', '7:05:09')).toBe('2026-03-04T07:05:09');
    expect(at('04/03/2026', '0705')).toBe('2026-03-04T07:05:00');
    expect(at('4.3.2026', 705)).toBe('2026-03-04T07:05:00');
    expect(at('2026-03-04T00:00:00.000Z', '23:59')).toBe('2026-03-04T23:59:00');
    expect(at('2026-03-04', '')).toBe('2026-03-04');
    expect(at('2026-03-04', null)).toBe('2026-03-04');
    for (const [day, time] of [['2026-02-30', '07:05'], ['2026-03-04T10:00:00Z', '07:05'], ['03/2026', '07:05'], ['2026-03-04', '24:00'],
      ['2026-03-04', '07:65'], ['2026-03-04', '7h05'], [null, '07:05']]) {
      expect(() => at(day, time), `${day} ${time}`).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('stages a code it does not know by its wording, and keeps one neither reads without a stage', () => {
    const unknown = parseTdvReply(withSteps({ ClientStatus: 'XYZ', ClientStatusDesc: 'Out for delivery', Date: '2026-03-09', Time: '08:30' }), NUMBER);
    expect(unknown).toMatchObject({ current_stage: 'out_for_delivery', current_stage_source: expect.stringMatching(/^wording:/) });
    const unread = parseTdvReply(withSteps({ ClientStatus: 'XYZ', ClientStatusDesc: 'Xyzzy', Date: '2026-03-09', Time: '08:30' }), NUMBER);
    expect(unread).toMatchObject({ status: 'unknown', last_status_text: 'Xyzzy' });
    expect(unread).not.toHaveProperty('current_stage');
    // The page shows the wording; a step with a code and no wording keeps the code.
    expect(parseTdvReply(withSteps({ ClientStatus: 'CAN', ClientStatusDesc: '', Date: '2026-03-09', Time: '08:30' }), NUMBER))
      .toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'CAN' });
  });

  it('names the partner its link tracks the expedition with, only when the link carries the partner’s number', () => {
    const link = { trackingnumber: '199999999977', url: 'https://www.fedex.com/fedextrack/?trknbr=199999999977' };
    expect(parseTdvReply(withReply({ link }), NUMBER)).toMatchObject({ delivery_carrier: 'fedex', delivery_tracking_number: '199999999977' });
    for (const other of [{ ...link, url: 'https://www.fedex.com/fedextrack/' }, { ...link, trackingnumber: NUMBER, url: `https://www.fedex.com/fedextrack/?trknbr=${NUMBER}` },
      { ...link, url: 'https://example.com/track?n=199999999977' }, 'https://www.fedex.com/fedextrack/?trknbr=199999999977']) {
      expect(parseTdvReply(withReply({ link: other }), NUMBER), JSON.stringify(other)).not.toHaveProperty('delivery_carrier');
    }
    expect(() => parseTdvReply(withReply({ link, TrackAndTrace: [] }), NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed', deliveryCarrier: 'fedex', deliveryTrackingNumber: '199999999977' }));
  });

  it('reads only the tracker’s not-found text as not found, an expedition without steps as no history, and another one as inconclusive', () => {
    expect(isTdvNotFound(missing)).toBe(true);
    expect(isTdvNotFound(`${missing}\n`)).toBe(true);
    for (const body of ['body is null', 'Invalid Command: Localizar_ReservaExt', '', '"Expedição não encontrada"', 'Expedição não encontrada: TDVZZ00000001']) {
      expect(isTdvNotFound(body), body).toBe(false);
    }
    expect(() => parseTdvReply(withReply({ TrackAndTrace: [] }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    expect(() => parseTdvReply(withReply({ TrackAndTrace: null }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseTdvReply(found, '26000025')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseTdvReply('null', NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses a browser check and replies it cannot read', () => {
    expect(() => parseTdvReply('<html><title>Just a moment...</title></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', '[]', '{}', withReply({ DocNum: null }), withReply({ TrackAndTrace: {} }), withReply({ TrackAndTrace: ['x'] })]) {
      expect(() => parseTdvReply(body, NUMBER), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('posts the code as the tracking page does, and keeps other answers apart from a missing expedition', async () => {
    const fetcher = answering(missing, 500);
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'tdvzz 0000 0001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('TDVZZ00000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { 'Content-Type': 'application/json' } });
    expect(JSON.parse(String(init!.body))).toEqual({ userid: null, fiori_token: null, lang: 'en', Search: 'TDVZZ00000001' });
    await expect(adapter(environment(answering(found))).track({ number: NUMBER })).resolves.toMatchObject({ current_stage: 'delivered' });
    await expect(adapter(environment(answering(found))).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    await expect(adapter(environment(answering('body is null', 500))).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
    await expect(adapter(environment(answering('', 429))).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(adapter(environment(answering('', 404))).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
    await expect(adapter(environment(answering('', 302))).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
    const quiet = vi.fn<typeof fetch>();
    for (const number of ['', 'AB', 'ABCDEFGH', 'TDV;0000001', `T${'0'.repeat(20)}`]) {
      await expect(adapter(environment(quiet)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(quiet).not.toHaveBeenCalled();
    expect(normalizeTdvNumber('26-000.017')).toBe('26-000.017');
  });
});

describe('TDV Group status vocabulary', () => {
  it('records every code the map knows with the stage it gives', () => {
    for (const entry of statuses.entries) {
      expect(statusMap.stage(entry.code, entry.wording), entry.code).toBe(entry.stage);
      expect(tdvStage(entry.code, entry.wording), entry.code).toEqual({ stage: entry.stage, source: 'carrier_map' });
    }
    expect(statusMap.stage(null, 'delivered')).toBeUndefined();
  });
});
