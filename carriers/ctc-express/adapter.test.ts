import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { CTC_CAPTCHA, CTC_LOOKUP, CTC_PAGE, CtcExpressTracker, normalizeCtcNumber, parseCtcReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const refused = fixture('refused.json');
const PICTURE = readFileSync(new URL('./fixtures/captcha-samp.png', import.meta.url));
const NUMBER = '123456789012';
const SESSION = '0123456789abcdef0123456789abcdef';

/** A tracker that hands out a picture and its session, and answers the lookup when the code is `samp`. */
function site(reply: () => Response = () => new Response(found)) {
  return vi.fn<typeof fetch>(async (url, init) => {
    const headers = new Headers(init?.headers);
    expect(headers.get('referer')).toBe(CTC_PAGE);
    if (String(url) === CTC_CAPTCHA) {
      return Response.json({ session_id: SESSION, rucaptcha_image: `data:image/png;base64,${PICTURE.toString('base64')}` });
    }
    if (String(url) === CTC_LOOKUP && init?.method === 'POST') {
      expect(headers.get('content-type')).toBe('application/json');
      const { data } = JSON.parse(String(init.body)) as { data: Record<string, string> };
      expect(data).toMatchObject({ barcode: NUMBER, session_id: SESSION });
      return data._rucaptcha === 'samp' ? reply() : new Response(refused, { status: 422 });
    }
    throw new Error(`unexpected request ${String(url)}`);
  });
}
const tracker = (fetcher: typeof fetch, answers: string[]) =>
  new CtcExpressTracker({ fetcher, recorder: NOOP_RECORDER, solveCaptcha: async () => answers.shift() ?? 'samp' });

describe('CTC Express replies', () => {
  it('reads the rows newest first, staged by their codes, keeping the offset they state and leaving out what the page hides', () => {
    const result = parseCtcReply(found, NUMBER);
    expect(result.events!.map(({ time, description, location, stage, provider_code }) => [time, description, location, stage, provider_code])).toEqual([
      ['2026-03-10T09:00:00+08:00', '正常結案', '台中站', undefined, 'closed_normal'],
      ['2026-03-09T15:20:00+08:00', '配送完成', '台中站', 'delivered', 'delivery_arrived'],
      ['2026-03-09T08:40:00+08:00', '配送中', '台中站', 'out_for_delivery', 'delivery_departure'],
      ['2026-03-08T23:10:00+08:00', '轉運到站', '台中站', 'in_transit', 'transfer_arrived'],
      ['2026-03-08T19:05:00+08:00', '轉運中', '台北站', 'in_transit', 'transfer_departure'],
      ['2026-03-08T17:30:00+08:00', '取件到站', '台北站', 'in_transit', 'pickup_arrived'],
      ['2026-03-08T14:00:00+08:00', '已取件', '台北站', 'accepted', 'pickup_departure'],
      ['2026-03-08T09:50:00+08:00', '新單', undefined, 'registered', 'new_order'],
    ]);
    // Closing the order is bookkeeping: the delivery before it gives the stage.
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: '正常結案',
      last_update: '2026-03-10T09:00:00+08:00', delivered_at: '2026-03-09T15:20:00+08:00', expected_delivery: null });
    const wall = parseCtcReply(JSON.stringify([{ status: 'transfer_arrived', created_at: '2026-03-08 23:10:00', station: '台中站' },
      { status: 'some_new_code', created_at: '2026-03-08 21:00:00', station: '' }]), NUMBER);
    expect(wall).toMatchObject({ status: 'in_transit', last_update: null, last_update_local: '2026-03-08T23:10:00' });
    expect(wall.events![1]).toEqual({ local_time: '2026-03-08T21:00:00', description: 'some_new_code', provider_code: 'some_new_code' });
  });

  it("reads a public consignment's reply: wall clocks without an offset, and the dispatch left out", () => {
    const result = parseCtcReply(fixture('public-sample.json'), 'R25061100009');
    expect(result.events!.map(({ time, local_time, description, location, stage }) => [time, local_time, description, location, stage])).toEqual([
      [undefined, '2025-06-12T20:15:20', '正常結案', '總公司', undefined],
      [undefined, '2025-06-12T12:24:02', '配送完成', '內湖站', 'delivered'],
      [undefined, '2025-06-12T08:52:27', '配送中', '內湖站', 'out_for_delivery'],
      [undefined, '2025-06-11T16:34:16', '取件到站', '嘉義站', 'in_transit'],
      [undefined, '2025-06-11T16:10:27', '已取件', '嘉義站', 'accepted'],
      [undefined, '2025-06-11T02:20:50', '新單', '總公司', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: null, last_update_local: '2025-06-12T20:15:20' });
  });

  it('reads an empty list as not found, hidden rows alone as no history, and a message as inconclusive', () => {
    expect(() => parseCtcReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseCtcReply(JSON.stringify([{ status: 'dispatched', created_at: '2026-03-08T10:15:00+08:00', station: '台北站' }]), NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseCtcReply(refused, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    for (const body of ['<html></html>', '{', JSON.stringify(['x']), JSON.stringify([{ status: 'Delivered', created_at: '2026-03-08T10:15:00+08:00' }]),
      JSON.stringify([{ status: 'new_order', created_at: '2026-02-30T10:15:00+08:00' }]), JSON.stringify([{ status: 'new_order', created_at: '08/03/2026' }])]) {
      expect(() => parseCtcReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 6 to 30 letters and digits with a digit', () => {
    expect(normalizeCtcNumber(' 1234-5678 9012 ')).toBe(NUMBER);
    for (const other of ['12345', 'ABCDEFGH', '1'.repeat(31), '1234567890<b>']) {
      expect(() => normalizeCtcNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('CTC Express tracker', () => {
  it('asks a new picture for a misread or refused code, and posts the number, the code and its session', async () => {
    const fetcher = site();
    await expect(tracker(fetcher, ['sam', 'SAMQ', 'SAMP']).fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    // Three pictures; the unread one is not sent.
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([CTC_CAPTCHA, CTC_CAPTCHA, CTC_LOOKUP, CTC_CAPTCHA, CTC_LOOKUP]);
    await expect(tracker(site(() => new Response(missing)), []).fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('gives up after five pictures as a challenge, and keeps rate limits and other refusals apart', async () => {
    await expect(tracker(site(), ['aaaa', 'bbbb', 'cccc', 'dddd', 'eeee']).fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(site(() => new Response('', { status: 429 })), []).fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(site(() => Response.json({ message: '單號格式錯誤' }, { status: 422 })), []).fetch(NUMBER))
      .rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(tracker(site(() => new Response('', { status: 404 })), []).fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    const broken = vi.fn<typeof fetch>(async () => Response.json({ session_id: SESSION, rucaptcha_image: 'https://example.com/x.png' }));
    await expect(tracker(broken, []).fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
  });
});
