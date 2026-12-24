import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { normalizeVelociteNumber, parseVelociteReply } from './parser.js';
import { viewerText } from '../../testing/viewerText.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.txt');
const reply = (fields: Record<string, unknown>) => JSON.stringify({ ...JSON.parse(found), ...fields });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Vélocité', () => {
  it('reads the status at its date as a wall clock, staged by the shared wording rules', () => {
    expect(parseVelociteReply(found, '1231234567')).toEqual({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language', last_status_text: 'Livré',
      last_update: null, last_update_local: '2026-03-14T10:32:05', expected_delivery: null, summary_only: true,
      events: [{ local_time: '2026-03-14T10:32:05', description: 'Livré', stage: 'delivered', stage_source: 'wording:language' }],
    });
  });

  it('reads who signed for a delivery where the signature is a name, and never a picture', () => {
    const signed = parseVelociteReply(reply({ signature: 'Inventée Signataire' }), '123-1234567');
    expect(signed).toMatchObject({ signed_by: 'Inventée Signataire' });
    expect(viewerText(signed)).not.toContain('Inventée Signataire');
    for (const signature of ['', null, 'Nom <img src="data:image/png;base64,AAAA">', 'data:image/png;base64,AAAA', 'https://example.invalid/signature.png', '12']) {
      const result = parseVelociteReply(reply({ signature }), '123-1234567');
      expect(result, String(signature)).not.toHaveProperty('signed_by');
      expect(JSON.stringify(result)).not.toMatch(/base64|example\.invalid/);
    }
    expect(parseVelociteReply(reply({ status: 'En cours', signature: 'Inventée Signataire' }), '123-1234567')).not.toHaveProperty('signed_by');
  });

  it('reads the dates the dispatch may write, a day alone as a day, and a status without a date as a summary', () => {
    const at = (date: string) => parseVelociteReply(reply({ date }), '123-1234567').last_update_local;
    expect(at('14.03.2026 10:32')).toBe('2026-03-14T10:32:00');
    expect(at('4.3.2026, 9h05')).toBe('2026-03-04T09:05:00');
    expect(at('14/03/2026')).toBe('2026-03-14');
    expect(at('2026-03-14T10:32')).toBe('2026-03-14T10:32:00');
    const waiting = parseVelociteReply(reply({ status: 'En cours', date: '' }), '123-1234567');
    expect(waiting).toMatchObject({ status: 'unknown', last_status_text: 'En cours', last_update: null, summary_only: true, events: [] });
    expect(waiting).not.toHaveProperty('last_update_local');
    expect(parseVelociteReply(reply({ date: '0000-00-00 00:00:00' }), '123-1234567').events).toEqual([]);
  });

  it('reads the unknown-code wording as not found, and a refused layout or an empty status as inconclusive', () => {
    expect(() => parseVelociteReply(missing, '999-9999999')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const mistyped = '{"status":"Votre num\\u00e9ro semble mal saisi, il doit \\u00eatre de la forme 123-1234567.","date":"","signature":""}';
    expect(() => parseVelociteReply(mistyped, '123-1234567')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseVelociteReply(reply({ status: '', date: '' }), '123-1234567')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read, and reads a page in place of the object as an unavailable tracker', () => {
    for (const body of ['', 'null', '[]', '{"status":null,"date":"","signature":""}', reply({ date: null }), reply({ date: '14 mars 2026' }),
      reply({ date: '2026-02-30 10:00:00' }), reply({ date: '31.04.2026' }), reply({ date: '2026-03-14 24:10' })]) {
      expect(() => parseVelociteReply(body, '123-1234567'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseVelociteReply('<!DOCTYPE html><html><body>Access denied</body></html>', '123-1234567'))
      .toThrow(expect.objectContaining({ kind: 'transport' }));
  });

  it('takes a code with or without its hyphen, and refuses another layout', () => {
    expect(normalizeVelociteNumber(' 123 1234567 ')).toBe('123-1234567');
    expect(normalizeVelociteNumber('123–1234567')).toBe('123-1234567');
    for (const number of ['12-31234567', '123-123456', '1234-1234567', 'ABC-1234567', '']) {
      expect(() => normalizeVelociteNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('asks for the code with its hyphen in French, as the tracking box does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: '9999999999' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('9999999999')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    const asked = new URL(String(url));
    expect(`${asked.origin}${asked.pathname}`).toBe(LOOKUP);
    expect(Object.fromEntries(asked.searchParams)).toEqual({ nb: '999-9999999', lang: 'fr-FR' });
    expect(init).toMatchObject({ method: 'GET' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('1231234567')).resolves.toMatchObject({ known: true });
    for (const number of ['123-12345', 'ABC1234567']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: '1231234567' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 404 }));
    await expect(adapter(environment(moved)).track({ number: '1231234567' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
