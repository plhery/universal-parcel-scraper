import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, PAGE } from './adapter.js';
import { parseMailExpressReply, searchForm } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.html');
const missing = fixture('not-found.html');
const ROW = '<span id="ctl01_documento_tdes">RAS</span>\r\n                    Presa in carico\r\n                    <span id="ctl01_documento_Label6">14/03/2026 10:32:05</span>';
const withRow = (row: string) => {
  expect(found).toContain(ROW);
  return found.replace(ROW, row);
};
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Mail Express', () => {
  it('reads the time the item was taken in as a wall clock, with its product code', () => {
    const result = parseMailExpressReply(found, ' 0000000000 0001 ');
    expect(result).toEqual({
      status: 'in_transit', current_stage: 'accepted', current_stage_source: 'carrier_map', last_status_text: 'Presa in carico',
      last_update: null, last_update_local: '2026-03-14T10:32:05', expected_delivery: null, service_name: 'RAS',
      events: [{ local_time: '2026-03-14T10:32:05', description: 'Presa in carico', stage: 'accepted', stage_source: 'carrier_map' }],
    });
    const bare = parseMailExpressReply(withRow('<span id="ctl01_documento_tdes"></span> Presa in carico <span id="ctl01_documento_Label6">14/03/2026 10:32</span>'), '00000000000001');
    expect(bare).not.toHaveProperty('service_name');
    expect(bare.last_update_local).toBe('2026-03-14T10:32:00');
  });

  it('reads an empty table as not found, a row without a time as no history, and an answer for another ID as inconclusive', () => {
    expect(() => parseMailExpressReply(missing, '98765432109876')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseMailExpressReply(missing, '98765432109875')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseMailExpressReply(found, '000000000001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseMailExpressReply(withRow('<span id="ctl01_documento_tdes">RAS</span> Presa in carico <span id="ctl01_documento_Label6"></span>'), '00000000000001'))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses an answer with parts it does not know, rather than report only the intake', () => {
    const section = found.replace('<div id="divTrack">', '<div id="divTrack"><table id="ctl01_esiti"><tr><td>Consegnato</td><td>16/03/2026</td></tr></table>');
    for (const body of [
      '<html></html>',
      section,
      withRow('<span id="ctl01_documento_tdes">RAS</span> Presa in carico <span id="ctl01_documento_Label6">14/03/2026 10:32:05</span> <span id="ctl01_documento_Label7">Consegnato</span>'),
      withRow('<span id="ctl01_documento_tdes">RAS</span> Consegnato <span id="ctl01_documento_Label6">14/03/2026 10:32:05</span>'),
      withRow('<span id="ctl01_documento_tdes">RAS</span> Presa in carico <span id="ctl01_documento_Label6">31/02/2026 10:32:05</span>'),
      withRow('<span id="ctl01_documento_tdes">RAS</span> Presa in carico <span id="ctl01_documento_Label6">2026-03-14 10:32:05</span>'),
      found.replace('id="ctl01_documento"', 'id="ctl01_altro"'),
    ]) {
      expect(() => parseMailExpressReply(body, '00000000000001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    const challenge = '<html><head><title>Just a moment...</title></head><body><div id="challenge-platform"></div></body></html>';
    expect(() => parseMailExpressReply(challenge, '00000000000001')).toThrow(expect.objectContaining({ kind: 'transport' }));
  });

  it('posts the page\'s form back with its state, the ID and its button', () => {
    const form = searchForm(missing, '00000000000001');
    expect([...form.keys()]).toEqual(['__EVENTTARGET', '__EVENTARGUMENT', '__VIEWSTATE', '__VIEWSTATEGENERATOR', '__SCROLLPOSITIONX',
      '__SCROLLPOSITIONY', '__VIEWSTATEENCRYPTED', '__EVENTVALIDATION', 'ctl01$iddi', 'ctl01$esegui']);
    expect(form.get('__VIEWSTATE')).toMatch(/^[A-Za-z0-9+/=]{100,}$/);
    expect(form.get('ctl01$iddi')).toBe('00000000000001');
    expect(form.get('ctl01$esegui')).toBe('Cerca');
    expect(() => searchForm(missing.replace(/name="__EVENTVALIDATION"[^>]*>/, '>'), '00000000000001')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads the page, posts the ID with its state, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: '9876 5432 1098 76' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('98765432109876')).resolves.toEqual({ known: false });
    const [[pageUrl, page], [postUrl, post]] = fetcher.mock.calls as [[string, RequestInit], [string, RequestInit]];
    expect([String(pageUrl), page.method, String(postUrl), post.method]).toEqual([PAGE, 'GET', PAGE, 'POST']);
    expect(Object.fromEntries(new URLSearchParams(String(post.body)))).toMatchObject({ 'ctl01$iddi': '98765432109876', 'ctl01$esegui': 'Cerca' });
    const answered = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(missing, { status: 200 })).mockResolvedValueOnce(new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('00000000000001')).resolves.toMatchObject({ known: true });
    for (const number of ['0000000000001', '000000000000001', 'AB000000000001']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: '00000000000001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const stale = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(missing, { status: 200 })).mockResolvedValueOnce(new Response('', { status: 500 }));
    await expect(adapter(environment(stale)).track({ number: '00000000000001' })).rejects.toMatchObject({ kind: 'transport' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/login.aspx' } }));
    await expect(adapter(environment(moved)).track({ number: '00000000000001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
