import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { normalizeSjlNumber, parseSjlReply, readSjlCode, SJL_CAPTCHA, SJL_LOOKUP, SJL_PAGE, SjlExpressTracker } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const refused = fixture('refused.json');
const SVG = fixture('captcha-83316.svg');
const NUMBER = 'SJL260302001';

/** A tracker that hands out the picture in a session, and answers the lookup when the code and the session match. */
function site(replies: (() => Response)[]) {
  let session = 0;
  return vi.fn<typeof fetch>(async (url, init) => {
    const target = String(url), headers = new Headers(init?.headers);
    expect(headers.get('referer')).toBe(SJL_PAGE);
    if (target.startsWith(`${SJL_CAPTCHA}?_=`)) {
      expect(headers.get('cookie')).toBeNull();
      session += 1;
      const response = Response.json({ code: 0, message: '', data: { image: `data:image/svg+xml;base64,${Buffer.from(SVG).toString('base64')}`, expiresIn: 300 } },
        { headers: { 'Set-Cookie': `gfsessionid=synthetic${session}; path=/` } });
      Object.defineProperty(response, 'url', { value: target });
      return response;
    }
    if (target === SJL_LOOKUP && init?.method === 'POST') {
      expect(headers.get('cookie')).toBe(`gfsessionid=synthetic${session}`);
      const form = new URLSearchParams(String(init.body));
      expect(Object.fromEntries(form)).toEqual({ Num: NUMBER, CaptchaValue: '83316', lang: 'en' });
      return replies.shift()!();
    }
    throw new Error(`unexpected request ${target}`);
  });
}
const tracker = (fetcher: typeof fetch) => new SjlExpressTracker({ fetcher, recorder: NOOP_RECORDER });

describe('SJL Express replies', () => {
  it('reads the number\'s rows newest first as wall clocks, once each, staged by the shared wording rules', () => {
    const result = parseSjlReply(found, ` ${NUMBER.toLowerCase()} `);
    expect(result.events!.map(({ local_time, description, location, stage }) => [local_time, description, location, stage])).toEqual([
      ['2026-03-09T14:32:00', 'Delivered', 'Taipei', 'delivered'],
      ['2026-03-09T08:10:00', 'Out for delivery', 'Taipei', 'out_for_delivery'],
      ['2026-03-07T21:45:00', 'Arrived at the sort facility', 'Taoyuan', 'in_transit'],
      ['2026-03-05T02:15:00', 'Departed from the facility', 'Shanghai', 'in_transit'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update: null,
      last_update_local: '2026-03-09T14:32:00', expected_delivery: null });
    expect(result).not.toHaveProperty('delivered_at');
    // SJL's own records have no city.
    expect(parseSjlReply(fixture('found-own.json'), NUMBER).events!.map(({ local_time, description, location }) => [local_time, description, location])).toEqual([
      ['2026-03-05T10:00:00', '已出库，发往台湾', undefined],
      ['2026-03-04T16:20:00', '货物已入库', undefined],
    ]);
  });

  it('reads the not-received row as not found, and other answers as inconclusive or unreadable', () => {
    expect(() => parseSjlReply(missing, 'SJL123456789')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const chinese = missing.replace('Your package has not been received or may be on the way, please check again later', '您的包裹我司暂时未收到或可能在快递路上，请稍后再查询');
    expect(() => parseSjlReply(chinese, 'SJL123456789')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    // A code refusal, an entry for another number or a failed one are not this number's answer.
    for (const [body, number] of [[refused, NUMBER], [found, 'SJL260302003'], [missing.replace('"Success":true', '"Success":false'), 'SJL123456789']]) {
      expect(() => parseSjlReply(body!, number!), body!.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    for (const body of ['<html></html>', JSON.stringify([{ Num: NUMBER, Type: 1, Success: true, Data: {} }]), found.replace('2026-03-09 14:32:00', '09/03/2026 14:32'),
      found.replace('2026-03-09 14:32:00', '2026-02-30 14:32:00'), JSON.stringify([{ Num: NUMBER, Type: 1, Success: true, Data: [] }])]) {
      expect(() => parseSjlReply(body, NUMBER), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 6 to 30 letters and digits with a digit', () => {
    expect(normalizeSjlNumber(' sjl 260302001 ')).toBe(NUMBER);
    for (const other of ['SJL12', 'SJLEXPRESS', `${NUMBER}&Num=1`, '1'.repeat(31)]) {
      expect(() => normalizeSjlNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('SJL Express tracker', () => {
  it('spells the code from the picture\'s text, left to right', () => {
    expect(readSjlCode(SVG)).toBe('83316');
    expect(readSjlCode(SVG.replace('x="12"', 'x="100"'))).toBe('33168');
    expect(readSjlCode('<svg><path d="M0 0"/></svg>')).toBe('');
  });

  it('posts the number with the code in the picture\'s session, and asks a new picture once when the code is spent', async () => {
    const fetcher = site([() => new Response(refused), () => new Response(found)]);
    await expect(tracker(fetcher).fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(4);
    await expect(tracker(site([() => new Response(refused), () => new Response(refused)])).fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(site([() => new Response('', { status: 429 })])).fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(site([() => new Response('', { status: 404 })])).fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    const blank = vi.fn<typeof fetch>(async () => Response.json({ code: 0, data: { image: 'data:image/png;base64,AAAA' } }));
    await expect(tracker(blank).fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
  });
});
