import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, daiichiTrackingUrl, normalizeDaiichiNumber, parseDaiichi } from './adapter.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = '40151856673';
const UNKNOWN = '12345678903';
const WRONG = '12345678900';
// The public sample's days are in November; the lookup is in December.
const NOW = Date.parse('2026-12-12T03:00:00Z');

const text = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const html = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/html; charset=UTF-8', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const replying = (response: () => Response) => vi.fn<typeof fetch>().mockImplementation(async () => response());
const delivered = () => text('delivered.html');

describe('Daiichi Freight numbers', () => {
  it('takes eleven digits with their check digit, printed with hyphens or in full width', () => {
    expect(normalizeDaiichiNumber(' 4015-1856-673 ')).toBe(NUMBER);
    expect(normalizeDaiichiNumber('４０１５１８５６６７３')).toBe(NUMBER);
    expect(() => normalizeDaiichiNumber(WRONG)).toThrow('check digit');
    for (const other of ['4015185667', '401518566733', 'A0151856673']) expect(() => normalizeDaiichiNumber(other), other).toThrow('eleven digits');
  });

  it('takes the firm’s names and claims no shape', () => {
    expect(carrierIdFromName('第一貨物')).toBe('daiichi');
    expect(detectCarrierMatch(NUMBER).carrier).not.toBe('daiichi');
  });
});

describe('Daiichi Freight tracking', () => {
  it('asks the tracker’s page for the number', async () => {
    const fetcher = replying(() => html(delivered()));
    await carrier(fetcher).track({ number: NUMBER });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]![0]).toBe(`https://www.daiichi-kamotsu.co.jp/cgi/W3X05IM.php?KEY1=${NUMBER}`);
    expect(daiichiTrackingUrl(NUMBER)).toBe(fetcher.mock.calls[0]![0]);
  });

  it('reads the public sample’s milestones newest first, at their minutes in Japan, without the branches’ phone numbers', () => {
    const result = parseDaiichi(delivered(), NUMBER, NOW);
    expect(result.events).toEqual([
      { time: '2026-11-04T16:49:00+09:00', location: '大和物流', description: '配達', stage: 'delivered', stage_source: 'carrier_map' },
      { time: '2026-11-04T11:41:00+09:00', location: '南大阪支店', description: '委託', stage: 'in_transit', stage_source: 'carrier_map' },
      { time: '2026-11-02T14:00:00+09:00', location: '栗橋支店', description: 'お預かり店', stage: 'accepted', stage_source: 'carrier_map' },
    ]);
    expect(result).toEqual({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: '委託先で配達済',
      last_update: '2026-11-04T16:49:00+09:00', expected_delivery: null, delivered_at: '2026-11-04T16:49:00+09:00',
      timezone: 'Asia/Tokyo', events: result.events,
    });
    expect(JSON.stringify(result)).not.toMatch(/0480|0723|個口/);
  });

  it('names the partner carrier that delivers when the catalog holds it, and not Daiichi itself', () => {
    expect(parseDaiichi(delivered().replace('大和物流', '西濃運輸'), NUMBER, NOW).delivery_carrier).toBe('seino');
    expect(parseDaiichi(delivered().replace('大和物流', '第一貨物'), NUMBER, NOW)).not.toHaveProperty('delivery_carrier');
  });

  it('dates each row in the latest year that does not put it after tomorrow in Japan', () => {
    const page = delivered().replace('11月02日 14時00分', '12月30日 14時00分').replace('11月04日 11時41分', '01月11日 11時41分');
    const times = (now: string) => parseDaiichi(page, NUMBER, Date.parse(now)).events!
      .filter((event) => ['お預かり店', '委託'].includes(event.description!)).map((event) => event.time);
    // 10 January in Japan: the eleventh is tomorrow, the thirtieth of December last year.
    expect(times('2027-01-10T03:00:00Z')).toEqual(['2027-01-11T11:41:00+09:00', '2026-12-30T14:00:00+09:00']);
    expect(times('2027-01-09T03:00:00Z')).toEqual(['2026-12-30T14:00:00+09:00', '2026-01-11T11:41:00+09:00']);
    expect(parseDaiichi(delivered().replace('11月02日', '02月29日'), NUMBER, NOW).events!.at(-1)!.time).toBe('2024-02-29T14:00:00+09:00');
  });

  it('reads a state the map does not know by the newest staged row, and keeps rows of one minute in reverse page order', () => {
    const moving = delivered().replace('委託先で配達済', '輸送中').replace('11月04日 16時49分　配達', '')
      .replace('11月02日 14時00分', '11月04日 11時41分');
    const result = parseDaiichi(moving, NUMBER, NOW);
    expect(result.events!.map((event) => event.description)).toEqual(['委託', 'お預かり店']);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: '輸送中', last_update: '2026-11-04T11:41:00+09:00' });
    expect(result).not.toHaveProperty('delivered_at');
  });

  it('reads a consignment with no milestone reached and a state the map does not know as listed without history', () => {
    const unscanned = delivered().replace('委託先で配達済', '合成の状態です').replace(/<td>\s*\d{2}月\d{2}日 \d{2}時\d{2}分[^<]*<\/td>/g, '<td></td>');
    expect(() => parseDaiichi(unscanned, NUMBER, NOW))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError', reason: 'listed' }));
    const summary = parseDaiichi(unscanned.replace('合成の状態です', '委託先で配達済'), NUMBER, NOW);
    expect(summary).toMatchObject({ status: 'delivered', summary_only: true, last_update: null, events: [] });
  });

  it('reads the tracker’s answer for a number it does not hold as not found, and a wrong check digit as invalid', async () => {
    const fetcher = replying(() => html(text('not-found.html')));
    await expect(carrier(fetcher).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    // The adapter checks the digit itself; the tracker's own refusal reads the same.
    const wrong = text('wrong-number.html').replaceAll(WRONG, UNKNOWN);
    expect(() => parseDaiichi(wrong, UNKNOWN, NOW)).toThrow(expect.objectContaining({ kind: 'invalid_input', reason: 'wrong_number' }));
    const unasked = replying(() => html(text('wrong-number.html')));
    await expect(carrier(unasked).track({ number: WRONG })).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(unasked).not.toHaveBeenCalled();
  });

  it('keeps a moved route, a refusal, a firewall page, a rate limit and an outage apart from a missing consignment', async () => {
    const cases: [Response, string][] = [
      [html('', { status: 301, headers: { Location: 'https://www.daiichi-kamotsu.co.jp/' } }), 'transport'],
      [html('', { status: 404 }), 'transport'],
      [html('<html><title>Access Denied</title></html>', { status: 403 }), 'challenge'],
      [html('', { status: 429, headers: { 'Retry-After': '30' } }), 'rate_limited'],
      [html('', { status: 500 }), 'indeterminate'],
      [html('', { status: 503 }), 'maintenance'],
      [html('<html><head><title>Just a moment...</title></head></html>'), 'challenge'],
      [html('<html><body>メンテナンス中</body></html>'), 'schema'],
      [html('<form><input type="tel" name="KEY1"></form>'), 'indeterminate'],
      // The not-found page names another number than the one asked.
      [html(text('not-found.html')), 'indeterminate'],
    ];
    for (const [response, kind] of cases) {
      await expect(carrier(replying(() => response.clone())).track({ number: NUMBER }), kind).rejects.toMatchObject({ kind });
    }
  });

  it('leaves a changed page, several consignments and an unreadable clock failed, never found', () => {
    expect(() => parseDaiichi(delivered().replace('<th>お問合せ番号</th>', '<th>番号</th>'), NUMBER, NOW)).toThrow('changed its consignment table');
    expect(() => parseDaiichi(delivered().replace('<span class="fontColorRed">委託先で配達済</span>', ''), NUMBER, NOW)).toThrow('without its state');
    expect(() => parseDaiichi(delivered().replace('<div class="option">', '<div class="option"></div><div class="option">'), NUMBER, NOW))
      .toThrow('more than one number');
    expect(() => parseDaiichi(delivered().replace('<td>大和物流　0723(62)5975</td>', '<th>大和物流</th>'), NUMBER, NOW)).toThrow('invalid history row');
    for (const clock of ['13月01日 14時00分', '02月30日 14時00分', '11月02日 24時00分', '11/02 14:00']) {
      expect(() => parseDaiichi(delivered().replace('11月02日 14時00分', clock), NUMBER, NOW), clock).toThrow('invalid scan time');
    }
  });
});

describe('Daiichi Freight status map', () => {
  it('stages every row and state it lists, and the app reads it', () => {
    for (const entry of statuses.entries) expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
    expect(statusMapAnswer({ carrier: 'daiichi', providerCode: null, description: '配達' })).toEqual({ kind: 'mapped', stage: 'delivered' });
    expect(statusMapAnswer({ carrier: 'daiichi', providerCode: null, description: '輸送中' })).toEqual({ kind: 'unknown' });
  });
});
