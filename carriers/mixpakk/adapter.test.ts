import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP, PAGE } from './adapter.js';
import { parseMixpakkReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const withStatuses = (data: unknown) => JSON.stringify({ success: true, data });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Mixpakk', () => {
  it('reads the statuses newest first at the instants they state, once each, leaving the Hungarian wording unstaged', () => {
    const result = parseMixpakkReply(found, ' test0000000001 ');
    expect(result.events!.map(({ time, description, stage }) => [time, description, stage])).toEqual([
      ['2026-10-13T10:16:55.000Z', 'Kézbesítve', undefined],
      ['2026-10-13T05:48:30.000Z', 'Kiszállítás alatt', undefined],
      ['2026-10-12T19:02:03.000Z', 'Raktárba érkezett', undefined],
      ['2026-10-12T13:20:47.000Z', 'Csomag átvéve a feladótól', undefined],
      ['2026-10-12T06:05:12.000Z', 'Csomag adatai rögzítve', undefined],
    ]);
    expect(result).toMatchObject({ status: 'unknown', last_status_text: 'Kézbesítve', last_update: '2026-10-13T10:16:55.000Z', expected_delivery: null });
    expect(result.events!.every((event) => !event.local_time && !event.location)).toBe(true);
  });

  it('reads the wording as the page shows it, and a time written as a string of digits', () => {
    const result = parseMixpakkReply(withStatuses([{ message: ' <b>Kézbesítve</b>&nbsp;', timestamp: '1791886615000' }, { message: '', timestamp: 1791886615000 }]), 'TEST0000000001');
    expect(result.events).toEqual([expect.objectContaining({ time: '2026-10-13T10:16:55.000Z', description: 'Kézbesítve' })]);
  });

  it('reads the tracker\'s message for an unknown number as not found, an empty list as no history, and another message as inconclusive', () => {
    expect(missing.startsWith('\r\n')).toBe(true);
    expect(() => parseMixpakkReply(missing, 'MXZZ00000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseMixpakkReply(withStatuses([]), 'TEST0000000001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseMixpakkReply('{"success":true}', 'TEST0000000001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const message of ['Adjon meg egy csomagazonosítót', '', null]) {
      expect(() => parseMixpakkReply(JSON.stringify({ success: false, error_message: message }), 'TEST0000000001'), String(message))
        .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', '{}', '{"success":"true"}', withStatuses({}), withStatuses(['x']),
      withStatuses([{ message: 'Kézbesítve', timestamp: 1791886615 }]), withStatuses([{ message: 'Kézbesítve', timestamp: '2026-10-13 12:16:55' }]),
      withStatuses([{ message: 'Kézbesítve', timestamp: null }]), withStatuses([{ message: 'Kézbesítve', timestamp: 1791886615000.5 }])]) {
      expect(() => parseMixpakkReply(body, 'TEST0000000001'), body.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseMixpakkReply('<title>Just a moment...</title>', 'TEST0000000001')).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('posts the number alone as the page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'mxzz 0000 0001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('MXZZ00000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST', body: 'packageID=MXZZ00000001' });
    expect(new Headers(init!.headers)).toSatisfy((headers: Headers) => headers.get('referer') === PAGE && headers.get('origin') === 'https://mixpakk.hu');
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('TEST0000000001')).resolves.toMatchObject({ known: true });
    for (const number of ['TEST;0001', 'ABCDEFGH', '1234', `${'A'.repeat(40)}1`]) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    for (const status of [302, 403, 404]) {
      const failing = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status, headers: status === 302 ? { location: '/' } : {} }));
      await expect(adapter(environment(failing)).track({ number: 'TEST0000000001' }), String(status)).rejects.toMatchObject({ kind: 'transport' });
    }
  });
});
