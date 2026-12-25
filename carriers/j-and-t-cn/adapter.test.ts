import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { activeRequirements } from '../../core/catalog/index.js';
import { normalizeCarrierInputs } from '../../core/catalog/inputs.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { InputRequiredError, NoHistoryError, UpstreamHttpError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import {
  adapter, J_AND_T_CN_API, J_AND_T_CN_HALF_YEAR_API, J_AND_T_CN_SCANS_API, J_AND_T_CN_SIGNING_SALT, jAndTCnSignedHeaders, JAndTCnTracker,
} from './adapter.js';
import { jAndTCnAnswer, normalizeJAndTCnNumber, parseJAndTCn } from './parser.js';

const NUMBER = 'JT9000000000017';
// Made-up phone digits: no test reaches the site.
const DIGITS = '0042';

type Row = Record<string, unknown>;
type Reply = Row & { data: (Row & { details: Row[] })[] };

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Reply;
const changed = (name: string, change: (reply: Reply) => void) => {
  const reply = fixture(name);
  change(reply);
  return reply;
};
const reply = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { ...init, headers: { 'Content-Type': 'application/json', ...init.headers } });
const flag = (issued: boolean) => reply({ code: 1, msg: '请求成功', data: issued });
/** A transport answering the first stage, the second and the six-month check, each from its own reply. */
const site = (first: () => Response | Promise<Response>, second: () => Response | Promise<Response> = () => reply(fixture('second-stage')),
  check: () => Response | Promise<Response> = () => flag(true)) =>
  vi.fn<typeof fetch>(async (input) => (String(input) === J_AND_T_CN_HALF_YEAR_API ? check() : String(input).startsWith(J_AND_T_CN_SCANS_API) ? second() : first()));
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const parsed = (body: unknown) => parseJAndTCn(jAndTCnAnswer(body, NUMBER), NUMBER);
const md5 = (text: string) => createHash('md5').update(text).digest('hex');

describe('J&T Express China HTTP adapter', () => {
  it('asks the page’s lookup for the whole waybill with the phone digits, signed as the page signs it, through the supplied transport', async () => {
    const fetcher = site(() => reply(fixture('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new JAndTCnTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' })
      .fetch({ number: ' jt 9000-0000-0001 7 ', phoneDigits: ` ${DIGITS} ` }, { budgetMs: 3000.5 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledOnce();
    const [[url, init]] = fetcher.mock.calls as [[string, RequestInit]];
    const asked = new URL(url);
    expect(`${asked.origin}${asked.pathname}`).toBe(J_AND_T_CN_API);
    expect(Object.fromEntries(asked.searchParams)).toEqual({ waybillList: NUMBER, randstr: '', ticket: '', phoneLast: DIGITS });
    const headers = init.headers as Record<string, string>;
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(headers.times).toMatch(/^\d{13}$/);
    expect(headers.sign).toBe(md5(md5(`${J_AND_T_CN_SIGNING_SALT}${headers.times}`)));
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'j-and-t-cn', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('signs a time with MD5 of MD5 of the page’s salt and the time', () => {
    expect(jAndTCnSignedHeaders(1_700_000_000_000)).toEqual({ times: '1700000000000', sign: md5(md5(`${J_AND_T_CN_SIGNING_SALT}1700000000000`)) });
  });

  it.each([undefined, null, '', '  ', '123', '12345', 'abcd'])('asks for the phone digits of a waybill J&T issued when given %j', async (phoneDigits) => {
    const asked = async (check: () => Response) => {
      const fetcher = site(() => reply(fixture('delivered')), undefined, check);
      const failure = await carrier(fetcher).track({ number: NUMBER, phoneDigits }).catch((error: unknown) => error);
      // The lookup is not made, only the check that takes no digits.
      expect(fetcher.mock.calls.map(([url]) => url)).toEqual([J_AND_T_CN_HALF_YEAR_API]);
      return failure;
    };
    const failure = await asked(() => flag(true));
    expect(failure).toBeInstanceOf(InputRequiredError);
    expect(failure).toMatchObject({ kind: 'input_required', field: 'phoneDigits', reason: 'parcel_found' });
    expect((failure as Error).message).toMatch(/last four digits/);
    await expect(asked(() => flag(false))).resolves.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
    // A check that fails leaves the digits asked for.
    const unchecked = await asked(() => reply({ code: 999001030, msg: '参数无效', data: null }));
    expect(unchecked).toMatchObject({ kind: 'input_required', field: 'phoneDigits' });
    expect((unchecked as InputRequiredError).reason).toBeUndefined();
  });

  it('tells phone digits refused for a waybill J&T issued from a waybill it does not know', async () => {
    const refused = (check: () => Response) => carrier(site(() => reply(fixture('digits-refused')), undefined, check)).track({ number: NUMBER, phoneDigits: DIGITS });
    await expect(refused(() => flag(true))).rejects.toMatchObject({ kind: 'input_required', reason: 'phone_digits_mismatch' });
    await expect(refused(() => flag(false))).rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
    await expect(refused(() => reply('', { status: 500 }))).rejects.toMatchObject({ kind: 'input_required', reason: 'phone_digits_mismatch' });
  });

  it('reads each scan’s Beijing time as an instant, its sentence with its hub or site as its place, and its status as its stage and code, once, without the customer-service line or pictures', () => {
    const result = parsed(fixture('delivered'));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '您的快件已送达，签收人：示例收件人。如有疑问请联系兔兔快递员【示例快递员 13000000000】',
      signed_by: '示例收件人', receiver_address: '样本南市', last_update: '2026-05-14T16:42:10+08:00', delivered_at: '2026-05-14T16:42:10+08:00', expected_delivery: null });
    expect(result.events!.map((event) => [event.time, event.description, event.location, event.provider_code, event.stage, event.stage_source])).toEqual([
      ['2026-05-14T16:42:10+08:00', '您的快件已送达，签收人：示例收件人。如有疑问请联系兔兔快递员【示例快递员 13000000000】', undefined, '已签收', 'delivered', 'carrier_map'],
      ['2026-05-14T09:05:33+08:00', '【样本南网点】的兔兔快递员【示例快递员 13000000000】正在为您派送', '样本南网点', '派件中', 'out_for_delivery', 'carrier_map'],
      // The repeated arrival is kept once.
      ['2026-05-13T22:18:02+08:00', '快件到达【样本南转运中心】', '样本南转运中心', '运送中', 'in_transit', 'carrier_map'],
      ['2026-05-12T19:47:51+08:00', '您的快件已离开【样本北转运中心】，正发往【样本南转运中心】。', '样本北转运中心', '运送中', 'in_transit', 'carrier_map'],
      ['2026-05-12T11:30:00+08:00', '【样本北网点】的示例快递员已取件', '样本北网点', '已揽件', 'accepted', 'carrier_map'],
    ]);
    expect(result.events!.every((event) => event.local_time === undefined)).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/example\.invalid|SYNTHETIC|物流问题|客服|感谢|守护/);
  });

  it.each([
    ['快件离开【样本北转运中心】已发往【样本南转运中心】物流问题请联系00000为您解决', '快件离开【样本北转运中心】已发往【样本南转运中心】', '样本北转运中心'],
    ['您的快件已抵达【样本南网点】，正在积极为您安排派送（物流问题无需找商家或平台，请联系专属客服电话：【13000000000】，更快解决！）',
      '您的快件已抵达【样本南网点】，正在积极为您安排派送', '样本南网点'],
    ['【样本南网点】的示例快递员已取件,物流问题请联系：0000-0000000为您解决', '【样本南网点】的示例快递员已取件', '样本南网点'],
    ['您的包裹已从【示例驿站】重新取出，兔兔快递员（示例快递员）将继续为您派件，请保持电话畅通',
      '您的包裹已从【示例驿站】重新取出，兔兔快递员（示例快递员）将继续为您派件，请保持电话畅通', undefined],
    ['包裹已签收！（凭取件码）如有问题请电联：示例驿站/示例快递员，投诉电话：0000-0000000',
      '包裹已签收！（凭取件码）如有问题请电联：示例驿站/示例快递员，投诉电话：0000-0000000', undefined],
    ['快件已签收，签收方式【示例】，已由【示例驿站】送达，如有问题请联系：驿站，投诉电话：0000-0000000',
      '快件已签收，签收方式【示例】，已由【示例驿站】送达，如有问题请联系：驿站，投诉电话：0000-0000000', undefined],
    // The forms J&T's own reply writes beside those its copies elsewhere keep.
    ['您的快件已抵达【样本南转运中心】，正在分拣处理中，即将发往下一站（物流问题请致电官方客服热线00000，我们将尽快为您处理 ）',
      '您的快件已抵达【样本南转运中心】，正在分拣处理中，即将发往下一站', '样本南转运中心'],
    ['您的快件在【样本北网点】已揽收，如有疑问请联系兔兔快递员示例快递员【13000000000】',
      '您的快件在【样本北网点】已揽收，如有疑问请联系兔兔快递员示例快递员【13000000000】', '样本北网点'],
    // An outlet that writes its city ahead of the sentence.
    ['【样本市】快件到达【样本市南网点】，正在为您安排派件，如有问题请联系【13000000000】',
      '【样本市】快件到达【样本市南网点】，正在为您安排派件，如有问题请联系【13000000000】', '样本市南网点'],
    ['【样本市】【样本市南网点（示例镇）】的【示例(13000000000)】正在派件', '【样本市】【样本市南网点（示例镇）】的【示例(13000000000)】正在派件', '样本市南网点（示例镇）'],
    ['快件在【样本南转运中心】安检已通过', '快件在【样本南转运中心】安检已通过', '样本南转运中心'],
    ['快件在【样本南转运中心】二次安检已通过', '快件在【样本南转运中心】二次安检已通过', '样本南转运中心'],
    // A sentence in no known form is shown too, and a phone where a hub goes is no place.
    ['示例快递员说了些新话 13000000000', '示例快递员说了些新话 13000000000', undefined],
    ['快件到达【13000000000】', '快件到达【13000000000】', undefined],
  ])('shows a sentence with the people, stations and phones it names, without the customer-service line: %s', (customerTracking, description, location) => {
    const result = parsed(changed('delivered', (body) => {
      body.data[0]!.details = [{ scanTime: '2026-05-14 16:42:10', status: '运送中', customerTracking }];
    }));
    expect(result.events!.map((event) => [event.description, event.location, event.stage])).toEqual([[description, location, 'in_transit']]);
  });

  it.each([
    ['快件已由兔兔快递员示例快递员送达菜鸟驿站暂存,取件地址:示例路1号示例驿站,请及时取件。代理点,投诉电话：0000-0000000', '菜鸟驿站\n示例路1号示例驿站'],
    ['快件已由兔兔快递员示例快递员送达示例小店暂存,取件地址:示例路1号,请及时取件。', '示例小店\n示例路1号'],
    ['您的快件已暂存于【兔喜生活】，取件地址:【示例路1号示例店】，请凭取件码及时领取', '兔喜生活\n示例路1号示例店'],
    ['您的包裹已等候多时，暂由【示例驿站】为您代为保管，记得早点来【示例驿站】取它回家吧!', '示例驿站'],
    ['您的包裹已等候多时，暂由【代收点】为您代为保管，记得早点来【示例路1号示例超市】取它回家吧!', '代收点\n示例路1号示例超市'],
    ['您的快件已暂存于【示例小区代收点】，取件地址:示例路1号【示例超市】，请凭取件码及时领取，取件码可在短信/平台APP查看。',
      '示例小区代收点\n示例路1号【示例超市】'],
  ])('keeps the station a parcel waits at, with its address: %s', (customerTracking, point) => {
    const at = (status: string) => parsed(changed('delivered', (body) => {
      body.data[0]!.details = [{ scanTime: '2026-05-14 16:42:10', status, customerTracking }];
    }));
    expect(at('已代收')).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: point, last_status_text: customerTracking });
    expect(at('派件中')).not.toHaveProperty('pickup_point');
  });

  it('tells neither the station a parcel has left nor who signed before it moved on', () => {
    const scans = (...rows: [status: string, customerTracking: string][]) => parsed(changed('delivered', (body) => {
      body.data[0]!.details = rows.map(([status, customerTracking], index) => ({ scanTime: `2026-05-14 1${index}:42:10`, status, customerTracking })).reverse();
    }));
    const waits: [string, string] = ['已代收', '您的快件已暂存于【示例驿站】，取件地址:示例路1号，请凭取件码及时领取'];
    const signed: [string, string] = ['已签收', '您的快件已送达，签收人：示例收件人'];
    const again: [string, string] = ['派件中', '您的包裹已从【示例驿站】重新取出，兔兔快递员（示例快递员）将继续为您派件，请保持电话畅通'];
    const door: [string, string] = ['已签收', '您的快件已送达'];
    expect(scans(waits, ['已签收', '您的快件已从【示例驿站】取出（凭取件码）'])).toMatchObject({ current_stage: 'delivered', pickup_point: '示例驿站\n示例路1号' });
    expect(scans(waits, again, door)).not.toHaveProperty('pickup_point');
    expect(scans(waits, again, ['已代收', '您的快件已暂存于【代收点】'])).not.toHaveProperty('pickup_point');
    const later = scans(signed, ['运送中', '您的快件已离开【样本南网点】，正发往【样本北网点】'], ['派件中', '【样本北网点】的兔兔快递员正在为您派送'], door);
    expect(later).toMatchObject({ current_stage: 'delivered' });
    expect(later).not.toHaveProperty('signed_by');
  });

  it('keeps the recipient a delivery at the address names', () => {
    const customerTracking = '包裹已按址投递！收件人是示例收件人。有事优先联系兔兔快递员：示例快递员投诉电话（0000-0000000/）';
    const result = parsed(changed('delivered', (body) => {
      body.data[0]!.details = [{ scanTime: '2026-05-14 16:42:10', status: '已签收', customerTracking }];
    }));
    expect(result).toMatchObject({ current_stage: 'delivered', receiver_name: '示例收件人', last_status_text: customerTracking });
    expect(result).not.toHaveProperty('signed_by');
  });

  it('keeps a parcel a transit warehouse sends on under a new number in transit, and one a warehouse only signs for delivered', () => {
    const at = (customerTracking: string, status: string | null = '已签收') => parsed(changed('delivered', (body) => {
      body.data[0]!.details[0] = { scanTime: '2026-05-14 16:42:10', status, customerTracking };
    }));
    const sentOn = '您的包裹已送达【示例中转仓】，将由中转仓换单发往目的地，如有疑问请电联网点【样本南网点】，咨询电话：【0000-0000000】';
    for (const status of ['已签收', '已代收', null]) {
      const result = at(sentOn, status);
      expect(result, String(status)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: sentOn });
      expect(result).not.toHaveProperty('delivered_at');
    }
    expect(statusMapAnswer({ carrier: 'j-and-t-cn', providerCode: '已签收', description: sentOn })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    for (const signed of ['您的快件已送达，签收人：【海外中转仓】', '您的快件已送达至【转运仓代收】', '包裹已按址投递！收件人是【中转仓同事签收】',
      '您的包裹已送达【示例中转仓】，如有疑问请电联网点【样本南网点】']) {
      expect(at(signed), signed).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-05-14T16:42:10+08:00' });
      expect(statusMapAnswer({ carrier: 'j-and-t-cn', providerCode: '已签收', description: signed })).toEqual({ kind: 'mapped', stage: 'delivered' });
    }
  });

  it('gives way to the status for a scan without a sentence', () => {
    for (const customerTracking of ['', null, '（物流问题请致电官方客服热线00000，我们将尽快为您处理）']) {
      const result = parsed(changed('delivered', (body) => {
        body.data[0]!.details = [{ scanTime: '2026-05-13 22:18:02', status: '运送中', customerTracking }];
      }));
      expect(result.events!.map((event) => [event.description, event.location, event.provider_code, event.stage])).toEqual([['运送中', undefined, '运送中', 'in_transit']]);
    }
  });

  it('stages a scan without a status by its sentence, without the people, phones or bracketed text it names', () => {
    const result = parsed(changed('delivered', (body) => {
      body.data[0]!.details = body.data[0]!.details.slice(0, 2).map((row) => ({ ...row, status: null }));
    }));
    expect(result.events!.map((event) => [event.description, event.provider_code, event.stage])).toEqual([
      ['您的快件已送达，签收人：示例收件人。如有疑问请联系兔兔快递员【示例快递员 13000000000】', undefined, 'delivered'],
      ['【样本南网点】的兔兔快递员【示例快递员 13000000000】正在为您派送', undefined, 'out_for_delivery'],
    ]);
    for (const customerTracking of ['快件由【示例快递员 13000000000】保管中', '【示例快递员 13000000000】']) {
      const unknown = parsed(changed('delivered', (body) => {
        body.data[0]!.details = [{ scanTime: '2026-05-14 16:42:10', status: null, customerTracking }];
      }));
      expect(unknown.events).toEqual([{ time: '2026-05-14T16:42:10+08:00', description: customerTracking }]);
    }
    // A scan with neither is none.
    expect(() => parsed(changed('delivered', (body) => {
      body.data[0]!.details = [{ scanTime: '2026-05-14 16:42:10', status: null, customerTracking: '' }];
    }))).toThrow(NoHistoryError);
  });

  it('asks the second stage, with the answer’s code, for the scans of an answer that lists none, and keeps the code in diagnostics', async () => {
    const fetcher = site(() => reply(fixture('without-scans')));
    const result = await carrier(fetcher).track({ number: NUMBER, phoneDigits: DIGITS });
    expect(result.events!.map((event) => [event.time, event.description, event.provider_code])).toEqual([
      ['2026-07-01T17:03:09+08:00', '快件离开【样本北转运中心】已发往【样本南转运中心】', '运送中'], ['2026-07-01T09:00:00+08:00', '【样本北网点】的示例快递员已取件', '已揽件'],
    ]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const asked = new URL(String(fetcher.mock.calls[1]![0]));
    expect(`${asked.origin}${asked.pathname}`).toBe(J_AND_T_CN_SCANS_API);
    expect(Object.fromEntries(asked.searchParams)).toEqual({ waybillList: NUMBER, code: 'SYNTHETICSTAGECODE' });
    expect((fetcher.mock.calls[1]![1]!.headers as Record<string, string>).sign).toMatch(/^[0-9a-f]{32}$/);
    // The second stage refused: its diagnostics keep the address it asked.
    const refused = site(() => reply(fixture('without-scans')), () => Object.defineProperty(reply({}, { status: 403 }), 'url',
      { value: `${J_AND_T_CN_SCANS_API}?waybillList=${NUMBER}&code=SYNTHETICSTAGECODE` }));
    const failure = await carrier(refused).track({ number: NUMBER, phoneDigits: DIGITS }).catch((error: unknown) => error) as UpstreamHttpError;
    expect(failure).toBeInstanceOf(UpstreamHttpError);
    expect(failure.request?.url).toContain('code=SYNTHETICSTAGECODE');
    // A second stage without scans leaves a waybill J&T knows without history.
    const absentDetails = site(() => reply(fixture('without-scans')), () => reply({ code: 1, data: [] }));
    await expect(carrier(absentDetails).track({ number: NUMBER, phoneDigits: DIGITS })).rejects.toMatchObject({ kind: 'indeterminate', reason: 'listed' });
    const empty = site(() => reply(fixture('without-scans')), () => reply(changed('second-stage', (body) => { body.data[0]!.details = []; })));
    await expect(carrier(empty).track({ number: NUMBER, phoneDigits: DIGITS })).rejects.toMatchObject({ kind: 'indeterminate', reason: 'listed' });
  });

  it('reads the reply’s refusals by their codes', async () => {
    const failure = (body: unknown) => carrier(site(() => reply(body))).track({ number: NUMBER, phoneDigits: DIGITS });
    // Digits that are not the parcel's ask for the digits again.
    const refused = await failure(fixture('digits-refused')).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(InputRequiredError);
    expect(refused).toMatchObject({ kind: 'input_required', field: 'phoneDigits', reason: 'phone_digits_mismatch' });
    expect(JSON.stringify({ ...refused as object, message: (refused as Error).message })).not.toContain(DIGITS);
    // An answer that leaves the waybill out is one the page reports as not found.
    await expect(failure({ code: 1, data: [] })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(failure({ code: 149000017, msg: '请求不合法' })).rejects.toMatchObject({ kind: 'schema' });
    await expect(failure({ code: 135000000, msg: '访问过于频繁' })).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(failure({ code: 135000001, msg: '系统繁忙' })).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(failure({ msg: 'success' })).rejects.toMatchObject({ kind: 'schema' });
    // An answer without scans and without a second-stage code has no history.
    await expect(failure(changed('without-scans', (body) => { delete body.data[0]!.code; }))).rejects.toBeInstanceOf(NoHistoryError);
  });

  it('refuses an answer for another waybill, several answers and malformed scans', () => {
    expect(() => parsed(changed('delivered', (body) => { body.data[0]!.keyword = 'JT9000000000024'; })))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parsed(changed('delivered', (body) => { body.data.push({ ...body.data[0]! }); })))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    for (const change of [
      (body: Reply) => { body.data[0]!.details[0]!.scanTime = '2026-05-14 24:00:00'; },
      (body: Reply) => { body.data[0]!.details[0]!.status = 7; },
      (body: Reply) => { body.data[0]!.details = 'none' as unknown as Row[]; },
      (body: Reply) => { body.data[0]!.keyword = ''; },
    ]) {
      expect(() => parsed(changed('delivered', change))).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('reads a page in place of the reply as a challenge, and a moved route as a transport failure', async () => {
    const tracked = (response: () => Response) => carrier(site(response)).track({ number: NUMBER, phoneDigits: DIGITS });
    await expect(tracked(() => new Response('<html><script>var acw_sc__v2</script></html>', { headers: { 'Content-Type': 'text/html' } })))
      .rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracked(() => new Response('', { status: 404 }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(tracked(() => new Response(null, { status: 302, headers: { Location: '/elsewhere' } }))).rejects.toMatchObject({ kind: 'transport' });
  });

  it('keeps the phone digits in the diagnostics of a refused request', async () => {
    const asked = vi.fn<typeof fetch>(async (input) => Object.defineProperty(reply({}, { status: 403 }), 'url', { value: String(input) }));
    const failure = await carrier(asked).track({ number: NUMBER, phoneDigits: DIGITS }).catch((error: unknown) => error) as UpstreamHttpError;
    expect(failure.request?.url).toContain(`phoneLast=${DIGITS}`);
  });

  it('recognizes a waybill by the site’s six-month check, which takes no phone digits', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => reply({ code: 1, msg: '请求成功', data: true }));
    const factory = carrier(fetcher);
    await expect(factory.recognize!(' jt 9000-0000-0001 7 ')).resolves.toEqual({ known: true, lastActivityAt: null });
    const [[url, init]] = fetcher.mock.calls as [[string, RequestInit]];
    expect(url).toBe(J_AND_T_CN_HALF_YEAR_API);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal) });
    expect(JSON.parse(String(init.body))).toEqual({ waybillId: NUMBER });
    const headers = init.headers as Record<string, string>;
    expect(headers['Content-Type']).toBe('application/json');
    expect(headers.sign).toBe(md5(md5(`${J_AND_T_CN_SIGNING_SALT}${headers.times}`)));
    // A waybill it never issued, or one older than six months.
    fetcher.mockImplementation(async () => reply({ code: 1, msg: '请求成功', data: false }));
    await expect(factory.recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('knows no number outside its waybills without a request, and fails on a check that answers no flag', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => reply({ code: 999001030, msg: '参数无效', data: null }));
    const factory = carrier(fetcher);
    await expect(factory.recognize!('JD0012345678')).resolves.toEqual({ known: false });
    expect(fetcher).not.toHaveBeenCalled();
    await expect(factory.recognize!(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
    fetcher.mockImplementation(async () => new Response('<html><script>var acw_sc__v2</script></html>', { headers: { 'Content-Type': 'text/html' } }));
    await expect(factory.recognize!(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
  });

  it('takes JT or UT and thirteen digits, and puts JT before thirteen bare digits as the page does', () => {
    expect(normalizeJAndTCnNumber(' jt 9000-0000-0001 7 ')).toBe(NUMBER);
    expect(normalizeJAndTCnNumber('9000000000017')).toBe(NUMBER);
    expect(normalizeJAndTCnNumber('ut9000000000017')).toBe('UT9000000000017');
    for (const number of ['JT900000000001', 'JT90000000000170', 'JMX900000000017', '900000000001']) {
      expect(() => normalizeJAndTCnNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('offers the phone digits as an optional input of four digits', () => {
    expect(activeRequirements('j-and-t-cn', NUMBER)).toMatchObject([{ field: 'phoneDigits', validator: 'phoneLastFour',
      optional: true, showsMore: true, pattern: '^[0-9]{4}$', maxLength: 4, inputMode: 'numeric' }]);
    expect(normalizeCarrierInputs('j-and-t-cn', NUMBER, '', '', DIGITS)).toEqual({ trackingUrl: null, postcode: null, phoneDigits: DIGITS, houseNumber: null });
    expect(() => normalizeCarrierInputs('j-and-t-cn', NUMBER, '', '', '00 42')).toThrow('J&T Express China takes the last four digits of a phone number');
  });

  it('answers its statuses from its map', () => {
    expect(statusMapAnswer({ carrier: 'j-and-t-cn', providerCode: null, description: '已签收' })).toEqual({ kind: 'mapped', stage: 'delivered' });
    expect(statusMapAnswer({ carrier: 'j-and-t-cn', providerCode: null, description: '已代收' })).toEqual({ kind: 'mapped', stage: 'ready_for_pickup' });
    // The return scan starts the way back; the parcel is returned only on arrival.
    expect(statusMapAnswer({ carrier: 'j-and-t-cn', providerCode: null, description: '已进行退件扫描' })).toEqual({ kind: 'mapped', stage: 'exception' });
    // A scan's status is its code, beside its sentence.
    expect(statusMapAnswer({ carrier: 'j-and-t-cn', providerCode: '派件中', description: '【样本南网点】的兔兔快递员正在为您派送' }))
      .toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
  });

  it('names the courier of the newest round and their phone, for the parcel’s owner only', () => {
    const result = parsed(changed('delivered', (body) => {
      body.data[0]!.details.forEach((row) => { row.customerTracking = String(row.customerTracking).replace('示例快递员 13000000000', '王样本 13000000000'); });
    }));
    expect(result).toMatchObject({ courier_name: '王样本', courier_phone: '13000000000' });
    expect(viewerText(result)).not.toMatch(/王样本|13000000000|示例收件人/);
    // A station in the courier's place is no person.
    expect(parsed(changed('delivered', (body) => {
      body.data[0]!.details.forEach((row) => { row.customerTracking = String(row.customerTracking).replace('示例快递员 13000000000', '示例驿站'); });
    }))).not.toHaveProperty('courier_name');
  });

  it('lets no newer unstaged scan keep an older delivery', () => {
    const result = parsed(changed('delivered', (body) => {
      body.data[0]!.details.unshift({ scanTime: '2026-05-15 10:00:00', status: null, customerTracking: '【样本市】示例备注' });
    }));
    expect(result.current_stage).not.toBe('delivered');
    expect(result.status).not.toBe('delivered');
  });
});
