import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, normalizeTcxfxNumber, parseTcxfx, TCXFX_CAPTCHA, TCXFX_PAGE, TCXFX_SEARCH, tcxfxCodeRefused, tcxfxPicture, TcxfxTracker,
  tcxfxText } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };
import { statusMap, tcxfxStage } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const SAMPLE = numbers.records[0]!.number;
// The number the not-found fixture was asked for: the sample short of its last digit.
const UNKNOWN = SAMPLE.slice(0, -1);
const READ_AT = Date.parse('2026-11-28T12:00:00Z');
const text = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const reply = (name: string): Record<string, unknown> => JSON.parse(text(name)) as Record<string, unknown>;
const PICTURE = readFileSync(new URL('./fixtures/captcha-0538.png', import.meta.url));
const pictureReply = () => JSON.stringify({ bizCode: '', cmd: '100108', code: '100000', data: { token: PICTURE.toString('base64') }, message: 'success' });

/** The delivered reply with its rows changed. */
function withRows(change: (rows: Record<string, unknown>[]) => unknown[]): Record<string, unknown> {
  const delivered = reply('delivered');
  return { ...delivered, data: change(delivered.data as Record<string, unknown>[]) };
}

/** A tracker that hands out pictures, each in a session of its own, and answers a search with the session's one code. */
function site(options: { body?: string; accepted?: string; number?: string; picture?: string } = {}) {
  let session = 0;
  return vi.fn<typeof fetch>(async (url, init) => {
    const target = String(url), headers = new Headers(init?.headers);
    expect(init?.method).toBe('POST');
    expect(headers.get('referer')).toBe(TCXFX_PAGE);
    expect(headers.get('x-requested-with')).toBe('XMLHttpRequest');
    if (target === TCXFX_CAPTCHA) {
      // A picture is asked without a cookie: it opens the session.
      expect(headers.get('cookie')).toBeNull();
      session += 1;
      const response = new Response(options.picture ?? pictureReply(), { headers: { 'Content-Type': 'application/json;charset=UTF-8',
        'Set-Cookie': `JSESSIONID=SYNTHETIC${session}; Path=/app; HttpOnly` } });
      // The cookie jar files a cookie under the address that answered.
      Object.defineProperty(response, 'url', { value: target });
      return response;
    }
    if (target === TCXFX_SEARCH) {
      expect(headers.get('cookie')).toBe(`JSESSIONID=SYNTHETIC${session}`);
      const form = new URLSearchParams(String(init?.body));
      expect(form.get('number')).toBe(options.number ?? SAMPLE);
      if (form.get('validateCode') !== (options.accepted ?? '0538')) return new Response(text('refused'));
      return new Response(options.body ?? text('delivered'), { headers: { 'Content-Type': 'application/json;charset=UTF-8' } });
    }
    throw new Error(`unexpected request ${target}`);
  });
}

describe('Zhengxin Xiaofeixia waybill numbers', () => {
  it('takes eight to thirty letters and digits, without spaces or hyphens', () => {
    expect(normalizeTcxfxNumber(` ${SAMPLE.slice(0, 4)} ${SAMPLE.slice(4, 8)}-${SAMPLE.slice(8)} `)).toBe(SAMPLE);
    for (const other of ['1001187', 'ABCDEFGHIJ', '1'.repeat(31), `${SAMPLE}<b>`, '']) {
      expect(() => normalizeTcxfxNumber(other)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('leaves twelve bare digits to the carriers whose rules take them', () => {
    expect(detectCarrierMatch(SAMPLE).candidates).not.toContain('tcxfx');
  });
});

describe('Zhengxin Xiaofeixia reply', () => {
  it('reads the rows newest first on China\'s clock, with the stations and without names or phones in the words', () => {
    const result = parseTcxfx(reply('delivered'), SAMPLE, READ_AT);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '快件已被签收', last_update: '2026-11-15T10:11:32+08:00', last_update_local: '2026-11-15T10:11:32', expected_delivery: null });
    expect(result.events!.map((event) => [event.time, event.local_time, event.location, event.description, event.provider_code, event.stage])).toEqual([
      ['2026-11-15T10:11:32+08:00', '2026-11-15T10:11:32', undefined, '快件已被签收', '5', 'delivered'],
      ['2026-11-15T07:59:50+08:00', '2026-11-15T07:59:50', '6中原-西元一', '快件已开始派送', '4', 'out_for_delivery'],
      ['2026-11-14T21:02:21+08:00', '2026-11-14T21:02:21', '郑州分拣中心', '快件从郑州分拣中心发往14棉纺', '3', 'in_transit'],
      ['2026-11-14T17:59:43+08:00', '2026-11-14T17:59:43', '9东区-建业一', '快件已从9东区-建业一出发，发往郑州分拣中心', '3', 'in_transit'],
      ['2026-11-13T14:44:25+08:00', '2026-11-13T14:44:25', undefined, '运单已批量审核', '2', 'accepted'],
      ['2026-11-13T14:27:16+08:00', '2026-11-13T14:27:16', undefined, '运单由商家导入', '1', 'registered'],
    ]);
    expect(result.events!.every((event) => event.time_zone === 'Asia/Shanghai' && event.time_zone_basis === 'carrier')).toBe(true);
    expect(result).toMatchObject({ sender_name: '示例商家', courier_name: '某某', courier_phone: '13800000000', signed_by: '本人' });
    expect(viewerText(result)).not.toMatch(/13800000000|某某|本人|操作人|快递员|签收人/);
  });

  it('keeps a row\'s wall clock alone when China\'s clock would date it after the read, and reads a repeated row once', () => {
    const future = withRows((rows) => [...rows, { ...rows[5], createTime: '2026-12-01 09:00:00' }]);
    const latest = parseTcxfx(future, SAMPLE, READ_AT).events![0]!;
    expect(latest).toMatchObject({ local_time: '2026-12-01T09:00:00', description: '快件已被签收' });
    expect(latest).not.toHaveProperty('time');
    const repeated = withRows((rows) => [rows[0], rows[0], rows[1]]);
    expect(parseTcxfx(repeated, SAMPLE, READ_AT).events!.map((event) => event.description)).toEqual(['运单已批量审核', '运单由商家导入']);
  });

  it('stages each step digit the reply showed, and a step it did not by the sentence', () => {
    for (const entry of statuses.entries) {
      expect(statusMap.stage(entry.code, entry.wording)).toBe(entry.stage);
      expect(tcxfxStage(entry.code, 'Synthetic sentence')).toEqual({ stage: entry.stage, source: 'carrier_map' });
    }
    expect(statusMap.stage('9', '快件已被签收')).toBeUndefined();
    expect(statusMap.stage(null, '快件已被签收')).toBeUndefined();
    expect(tcxfxStage('9', 'Synthetic sentence')).toBeNull();
    const unknownStep = withRows((rows) => rows.map((row, index) => (index === 5 ? { ...row, status: '9', statusName: '其他' } : row)));
    expect(parseTcxfx(unknownStep, SAMPLE, READ_AT).events![0]).toMatchObject({ provider_code: '9', description: '快件已被签收' });
  });

  it('drops the clauses that name a person or give a phone, and keeps the step\'s label for a sentence of nothing else', () => {
    expect(tcxfxText('快件已开始派送，快递员（6中原-西元一 某某，13800000000)')).toBe('快件已开始派送');
    expect(tcxfxText('运单已批量审核，操作人（某某)')).toBe('运单已批量审核');
    expect(tcxfxText('快件已被签收，签收人（某某）')).toBe('快件已被签收');
    expect(tcxfxText('快件从郑州分拣中心发往14棉纺')).toBe('快件从郑州分拣中心发往14棉纺');
    const named = withRows((rows) => rows.map((row, index) => (index === 1 ? { ...row, trackInfo: '操作人（某某，13800000000)' } : row)));
    expect(parseTcxfx(named, SAMPLE, READ_AT).events![4]).toMatchObject({ description: '取件', provider_code: '2', stage: 'accepted' });
    // A courier without a numbered station names no place.
    const unplaced = withRows((rows) => rows.map((row, index) => (index === 4 ? { ...row, trackInfo: '快件已开始派送，快递员（某某 13800000000)' } : row)));
    expect(parseTcxfx(unplaced, SAMPLE, READ_AT).events![1]).not.toHaveProperty('location');
  });

  it('reads the tracker\'s unknown answers as not found and anything else as a failure, never as not found', () => {
    expect(() => parseTcxfx(reply('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    // The tracking page shows a success without data as 没有查询到运单.
    expect(() => parseTcxfx({ code: '100000', message: 'success' }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(tcxfxCodeRefused(reply('refused'))).toBe(true);
    expect(tcxfxCodeRefused(reply('not-found'))).toBe(false);
    expect(tcxfxCodeRefused(reply('delivered'))).toBe(false);
    expect(() => parseTcxfx(reply('refused'), SAMPLE)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseTcxfx({ code: '500000', message: '系统繁忙' }, SAMPLE)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseTcxfx({ ...reply('delivered'), data: [] }, SAMPLE)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseTcxfx({ code: '100000', data: 'none' }, SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseTcxfx({ code: 100000, data: [] }, SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const badClock = withRows((rows) => rows.map((row, index) => (index === 2 ? { ...row, createTime: '2026-11-31 17:59:43' } : row)));
    expect(() => parseTcxfx(badClock, SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const noStep = withRows((rows) => rows.map((row, index) => (index === 2 ? { ...row, status: 3 } : row)));
    expect(() => parseTcxfx(noStep, SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseTcxfx([], SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('takes the verify code picture from its reply, and nothing else for one', () => {
    expect(tcxfxPicture(JSON.parse(pictureReply()))).toEqual(new Uint8Array(PICTURE));
    for (const other of [{ code: '100000', data: {} }, { code: '300000', data: { token: PICTURE.toString('base64') } }, { code: '100000', data: { token: '<html>' } },
      { code: '100000', data: { token: 'A'.repeat(40_004) } }, null]) {
      expect(() => tcxfxPicture(other)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });
});

describe('Zhengxin Xiaofeixia tracker', () => {
  it('reads the code of the picture that opened the session, and posts the whole number with it', async () => {
    const fetcher = site();
    const solved: number[] = [];
    const tracker = new TcxfxTracker({ fetcher, userAgent: 'SyntheticHost/1.0', solveCaptcha: async (image) => { solved.push(image.length); return '0538'; } });
    const result = await tracker.fetch(SAMPLE);
    expect(result.events).toHaveLength(6);
    expect(solved).toEqual([PICTURE.length]);
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([TCXFX_CAPTCHA, TCXFX_SEARCH]);
    for (const [, init] of fetcher.mock.calls) {
      expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal) });
      expect(new Headers(init?.headers).get('user-agent')).toBe('SyntheticHost/1.0');
    }
    await tracker.close();
  });

  it('takes a new picture in a new session after a refused code or an unreadable one, four pictures at most', async () => {
    const answers = ['0539', '05', '0538'];
    const fetcher = site();
    const tracker = new TcxfxTracker({ fetcher, solveCaptcha: async () => answers.shift()! });
    await expect(tracker.fetch(SAMPLE)).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher.mock.calls.filter(([url]) => String(url) === TCXFX_CAPTCHA)).toHaveLength(3);
    expect(fetcher.mock.calls.filter(([url]) => String(url) === TCXFX_SEARCH)).toHaveLength(2);
    const refusing = site({ accepted: 'none' });
    const unsolved = new TcxfxTracker({ fetcher: refusing, solveCaptcha: async () => '1234' });
    await expect(unsolved.fetch(SAMPLE)).rejects.toMatchObject({ kind: 'challenge', message: 'Zhengxin Xiaofeixia verify code unsolved: 4 refused, 0 unread' });
    expect(refusing.mock.calls.filter(([url]) => String(url) === TCXFX_CAPTCHA)).toHaveLength(4);
    await Promise.all([tracker.close(), unsolved.close()]);
  });

  it('reports an unknown waybill as not found, a block as a challenge, a limit as rate limited and a page for JSON as a changed reply', async () => {
    const tracked = (fetcher: typeof fetch, number = SAMPLE) => new TcxfxTracker({ fetcher, solveCaptcha: async () => '0538' }).fetch(number, { budgetMs: 5_000 });
    await expect(tracked(site({ body: text('not-found'), number: UNKNOWN }), UNKNOWN)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracked(vi.fn<typeof fetch>(async () => new Response('Forbidden', { status: 403 })))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracked(vi.fn<typeof fetch>(async () => new Response('', { status: 429, headers: { 'Retry-After': '7' } }))))
      .rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracked(vi.fn<typeof fetch>(async () => new Response('', { status: 302, headers: { Location: '/' } })))).rejects.toMatchObject({ kind: 'transport' });
    await expect(tracked(site({ picture: '<html><title>Just a moment...</title></html>' }))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracked(site({ body: '<html><body>Error 500</body></html>' }))).rejects.toMatchObject({ kind: 'schema' });
    await expect(tracked(site({ picture: JSON.stringify({ code: '300000', message: '系统繁忙' }) }))).rejects.toMatchObject({ kind: 'schema' });
  });

  it('refuses a number the tracker cannot take before any request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const tracker = adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    await expect(tracker.track({ number: 'ABC' }, {})).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
