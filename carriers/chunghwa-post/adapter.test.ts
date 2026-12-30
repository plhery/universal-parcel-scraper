import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { scanTemplate } from '../../core/status/templates.js';
import { adapter, ChunghwaPostTracker, normalizeChunghwaPostNumber, parseChunghwaPost } from './adapter.js';
import { ChunghwaPostOcr } from './ocr.js';
import { statusMap } from './status.js';
import { viewerText } from '../../testing/viewerText.js';

const ocrOnly = (fetcher: typeof fetch): typeof fetch => (url, init) => String(url).endsWith('/webview')
  ? Promise.resolve(new Response('unavailable', { status: 403 })) : fetcher(url, init);

const NUMBER = 'EE000000005TW';
const fixture = () => [{ header: { OutputType: 'Screen' }, body: { cptCheck: true, incorrectList: [], iType: 1,
  host_rs: { Status: 'S', MAILNO: NUMBER, ITEM: [
    { EVCODE: 'E', STATUS: '海關查驗', DATIME: '20260103102030', BRHNAT: '德國' },
    { EVCODE: 'A', STATUS: '交寄郵件', DATIME: '20260101090000', BRHNAT: '郵件處理中心', SENDER: 'PRIVATE' },
  ] } } }];
const unknown = (number = NUMBER) => [{ header: { OutputType: 'Message' }, body: {
  msgCode: 'Z999', msgData: `${number}|CH|Z993|資料不存在！Tracking is not available for this item!`,
} }, { header: { OutputType: 'EndBracket' }, body: { result: 'success' } }];

describe('Chunghwa Post international tracking', () => {
  const read = (...items: Record<string, unknown>[]) => {
    const payload = fixture();
    (payload[0]!.body.host_rs as { ITEM: unknown[] }).ITEM = items;
    return parseChunghwaPost(payload, NUMBER);
  };
  const posted = { EVCODE: 'A', STATUS: '交寄郵件', DATIME: '20260101160803', BRHNAT: '郵局', BRHNO: '000003', SIGNAME: 'Someone Else', 'REASON-E': null };

  it('keeps the reason of a scan that stops the item, what happens to it next, and who signed for it', () => {
    const missed = { EVCODE: 'H', STATUS: '投遞不成功', DATIME: '20260107101500', BRHNAT: '德國', 'REASON-H-TITLE': '未妥投原因', 'REASON-H': '收件人不在 (1)',
      'METHOD-TITLE': '後續處理方式', METHOD: '招領中', SIGNAME: '' };
    const signed = { EVCODE: 'I', STATUS: '投遞成功', DATIME: '20260108101500', BRHNAT: '德國', 'SIGNAME-TITLE': '簽收人姓名', SIGNAME: 'JEXAMPLE' };
    const result = read(signed, missed, posted);
    expect(result).toMatchObject({ status: 'delivered', signed_by: 'JEXAMPLE' });
    expect(viewerText(result)).not.toContain('JEXAMPLE');
    expect(result.events!.map((event) => [event.stage, event.description])).toEqual([
      ['delivered', '投遞成功'], ['failed_attempt', '投遞不成功 (收件人不在 (1); 招領中)'], ['accepted', '交寄郵件']]);
    expect(result.events!.some((event) => event.return_state)).toBe(false);
    expect(statusMap.stage('H', '投遞不成功 (收件人不在 (1); 招領中)')).toBe('failed_attempt');
    // The round that failed, worded with the item being sent on, and the text a reader of another language gets.
    for (const description of ['投遞不成功／郵件轉運中 (不在; 暫存招領)', '投遞不成功 (退回原寄局)']) {
      expect(statusMapAnswer({ carrier: 'chunghwa-post', providerCode: 'H', description }), description).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
      expect(scanTemplate('chunghwa-post', { providerCode: 'H', description, stage: 'failed_attempt' }), description).toEqual({ id: 'delivery_failed', language: 'zh-Hant' });
    }
    // Before the delivery, no one took it; a delivery can leave the name out.
    expect(read(missed, posted)).not.toHaveProperty('signed_by');
    expect(read({ ...signed, SIGNAME: '' }, posted)).not.toHaveProperty('signed_by');
    // An item that goes back says so only as its follow-up.
    const back = read({ ...missed, 'REASON-H': '', METHOD: '退回原寄局' }, posted);
    expect(back).toMatchObject({ current_stage: 'failed_attempt', last_status_text: '投遞不成功 (退回原寄局)' });
    expect(back.events!.map((event) => event.return_state)).toEqual(['under_way', undefined]);
    expect(read({ ...missed, METHOD: '招領逾期退回' }, posted).events![0]).not.toHaveProperty('return_state');
  });

  it('says why customs or the outward office holds the item, and not where an item on its way goes next', () => {
    const office = { EVCODE: 'L', STATUS: '到達出口互換局', DATIME: '20260102085353', BRHNAT: '郵件處理中心', BRHNO: '000002',
      'METHOD-L': '郵件轉運／寄中', 'FLIGHT-BOAT-TYPE': '等待航班中', 'REASON-L': '' };
    expect(read(office, posted)).toMatchObject({ current_stage: 'in_transit', last_status_text: '到達出口互換局' });
    expect(read({ ...office, 'REASON-L': '文件不全' }, posted).last_status_text).toBe('到達出口互換局 (文件不全; 郵件轉運／寄中)');
    expect(statusMap.stage('L', '到達出口互換局 (文件不全; 郵件轉運／寄中)')).toBe('in_transit');
    expect(read({ EVCODE: 'E', STATUS: '海關查驗', DATIME: '20260103102000', BRHNAT: '德國', 'REASON-E': '因不明原因遭海關留置', 'POPBRN-E': '' }, office, posted))
      .toMatchObject({ current_stage: 'customs', last_status_text: '海關查驗 (因不明原因遭海關留置)' });
  });

  it("names the town of another post's office of exchange beside its country, and keeps one scan when it starts to", () => {
    const abroad = (country: string, town: unknown, office = '000001') => read({ EVCODE: 'D', STATUS: '到達寄達國互換局', DATIME: '20260104101100', BRHNAT: country,
      BRHNO: office, POST_URL: 'https://post.example/', EXCHAT: town }, posted).events![0]!.location;
    expect(abroad('德國', 'FRANKFURT', 'DEFRAA')).toBe('FRANKFURT, 德國');
    expect(abroad('日本', 'OSAKA INT')).toBe('OSAKA INT, 日本');
    // A name that is no town of the country, or none, leaves the country alone.
    for (const town of ['TAIPEI', 'OFFICE 7', '', null, 7]) expect(abroad('德國', town), String(town)).toBe('德國');
    // Chunghwa Post's own branch says more than the town of its office of exchange.
    expect(read({ ...posted, EXCHAT: 'TAIPEI' }).events![0]!.location).toBe('郵局');
    const { matches } = sameInstantIdentityPolicy('chunghwa-post', { supportsScanMatching: true })!;
    const scan = { stage: 'in_transit', description: '到達寄達國互換局', location: 'FRANKFURT, 德國', providerCode: 'D' };
    expect(matches!(scan, { ...scan, location: '德國' })).toBe(true);
    const held = { stage: 'failed_attempt', description: '投遞不成功 (退回原寄局)', location: '德國', providerCode: 'H' };
    expect(matches!(held, { ...held, description: '投遞不成功' })).toBe(true);
  });

  it('lists the day an exported item is to leave as a planned step until the next scan', () => {
    const exported = { EVCODE: 'C', STATUS: '已出口－資料詳如右方', DATIME: '20260102184319', BRHNAT: '國際航空郵件科', BRHNO: 'TWXXXB', 'FLDATE-TITLE': '預計離開原寄國日期', FLDATE: '20260104' };
    expect(read(exported, posted).planned_events).toEqual([{ local_time: '2026-01-04', description: '預計離開原寄國日期', stage: 'in_transit' }]);
    for (const day of ['', '20260101', '20260231', null]) expect(read({ ...exported, FLDATE: day }, posted), String(day)).not.toHaveProperty('planned_events');
    expect(read({ EVCODE: 'D', STATUS: '到達寄達國互換局', DATIME: '20260104101100', BRHNAT: '德國' }, exported, posted)).not.toHaveProperty('planned_events');
  });

  it('binds the item and preserves foreign local clocks, status and location without the sender', () => {
    const result = parseChunghwaPost(fixture(), NUMBER);
    expect(result).toMatchObject({ current_stage: 'customs', provider_code: 'E', last_update: null, last_update_local: '2026-01-03T10:20:30' });
    expect(result.events![0]).toMatchObject({ description: '海關查驗', location: '德國', local_time: '2026-01-03T10:20:30', stage: 'customs' });
    expect(result.events![1]).toMatchObject({ stage: 'accepted' });
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
    const row = fixture()[0]!;
    expect(parseChunghwaPost([{ ...row, body: { ...row.body, incorrectList: null } }], NUMBER).events).toHaveLength(2);
  });

  it('dates the scans of its own branches on Taiwan time and keeps scans abroad on their local clocks', () => {
    const items: Record<string, unknown>[] = [
      { EVCODE: 'E', STATUS: '海關查驗', DATIME: '20260103102000', BRHNAT: '德國', BRHNO: 'DEXXXA', POST_URL: 'https://post.example/' },
      { EVCODE: 'Y', STATUS: '郵袋接收', DATIME: '20260103064100', BRHNAT: '德國', BRHNO: '000001', POST_URL: 'https://post.example/' },
      { EVCODE: 'C', STATUS: '已出口－資料詳如右方', DATIME: '20260102184319', BRHNAT: '國際航空郵件科', BRHNO: 'TWXXXB', POST_URL: '' },
      { EVCODE: 'L', STATUS: '到達出口互換局', DATIME: '20260102085353', BRHNAT: '郵件處理中心', BRHNO: '000002' },
      { EVCODE: 'A', STATUS: '交寄郵件', DATIME: '20260101160803', BRHNAT: '郵局', BRHNO: '000003' },
      // A branch code the client does not read as a Taiwan branch, or none, settles no zone.
      { EVCODE: 'A', STATUS: '交寄郵件', DATIME: '20260101150000', BRHNAT: '郵局', BRHNO: 'XX0001' },
      { EVCODE: 'A', STATUS: '交寄郵件', DATIME: '20260101140000', BRHNAT: '郵局', BRHNO: 1 },
    ];
    const payload = fixture();
    (payload[0]!.body.host_rs as { ITEM: unknown[] }).ITEM = items;
    const result = parseChunghwaPost(payload, NUMBER);
    expect(result.events!.map((event) => event.time)).toEqual([undefined, undefined, '2026-01-02T10:43:19Z',
      '2026-01-02T00:53:53Z', '2026-01-01T08:08:03Z', undefined, undefined]);
    expect(result.events!.map((event) => event.local_time)).toEqual(['2026-01-03T10:20:00', '2026-01-03T06:41:00',
      '2026-01-02T18:43:19', '2026-01-02T08:53:53', '2026-01-01T16:08:03', '2026-01-01T15:00:00', '2026-01-01T14:00:00']);
    expect(result).toMatchObject({ last_update: null, last_update_local: '2026-01-03T10:20:00' });
    // An item still in Taiwan is dated by its newest scan.
    items.splice(0, 2);
    expect(parseChunghwaPost(payload, NUMBER)).toMatchObject({ last_update: '2026-01-02T10:43:19Z', last_update_local: '2026-01-02T18:43:19' });
  });

  it("dates a scan at another post's office of exchange on the clock its code names, and the delivery after it on the destination's", () => {
    const exported = { EVCODE: 'C', STATUS: '已出口－資料詳如右方', DATIME: '20260102184319', BRHNAT: '國際航空郵件科', BRHNO: 'TWXXXB', POST_URL: '' };
    const delivered = { EVCODE: 'I', STATUS: '投遞成功', DATIME: '20260106144700', BRHNAT: '', BRHNO: '', POST_URL: '' };
    const abroad = (country: string, office: string) => ({ EVCODE: 'D', STATUS: '到達寄達國互換局', DATIME: '20260104101100', BRHNAT: country, BRHNO: office, POST_URL: 'https://post.example/' });
    const american = read(delivered, abroad('美國', 'USLAXA'), exported);
    expect(american.destination_country).toBe('US');
    expect(american.events![1]).toMatchObject({ time: '2026-01-04T18:11:00Z', local_time: '2026-01-04T10:11:00', time_zone: 'America/Los_Angeles', time_zone_basis: 'place' });
    expect(american.events![0]).not.toHaveProperty('time');
    expect(dateLocalClocks('chunghwa-post', american).events![0]).toMatchObject({ time: '2026-01-06T14:47:00-08:00', time_zone_basis: 'neighbour' });
    // A code that names no airport of its country leaves the clock to the country, which the scan's place names.
    const british = read(delivered, abroad('英國及北愛爾蘭', '000001'), exported);
    expect(british).toMatchObject({ destination_country: 'GB' });
    expect(dateLocalClocks('chunghwa-post', british).events!.map((event) => event.time_zone)).toEqual(['Europe/London', 'Europe/London', undefined]);
    const nameless = dateLocalClocks('chunghwa-post', read(delivered, abroad('美國', 'USZZZA'), exported));
    expect(nameless.events!.map((event) => event.time_zone)).toEqual(['America/New_York', 'America/New_York', undefined]);
    // An item from abroad reaches its destination at Chunghwa Post's own office; one on its way names none yet.
    expect(read({ ...exported, STATUS: '到達寄達國互換局' }).destination_country).toBe('TW');
    expect(read(exported)).not.toHaveProperty('destination_country');
    // The scans in Taiwan state it beside them from the posting on, in a cell of their own; the origin has one too.
    const posted = { EVCODE: 'A', STATUS: '交寄郵件', DATIME: '20260101160803', BRHNAT: '郵局', BRHNO: '000003', 'NATION-A-TITLE': '寄達國', 'NATION-A': '香港' };
    const waiting = { EVCODE: 'L', STATUS: '到達出口互換局', DATIME: '20260102085353', BRHNAT: '郵件處理中心', BRHNO: '000002', 'NATION-TITLE': '目的地', 'NATION-L': '大陸地區' };
    expect(read(posted).destination_country).toBe('HK');
    expect(read(waiting, posted).destination_country).toBe('CN');
    expect(read({ ...exported, 'NATION-C-TITLE': '寄達國', 'NATION-C': '秘魯' }, posted).destination_country).toBe('PE');
    expect(read(abroad('美國', 'USLAXA'), posted).destination_country).toBe('US');
    expect(read({ ...exported, 'NATION-D-TITLE': '原寄國', 'NATION-D': '日本' })).not.toHaveProperty('destination_country');
    expect(read({ ...posted, 'NATION-A-TITLE': '原寄國' }, { ...posted, 'NATION-A': '' })).not.toHaveProperty('destination_country');
  });

  it('stages the international scans by their wording', () => {
    const payload = fixture();
    (payload[0]!.body.host_rs as { ITEM: unknown[] }).ITEM = [
      { EVCODE: 'L', STATUS: '到達出口互換局', DATIME: '20260102085353', BRHNAT: '郵件處理中心', BRHNO: '000002' },
      { EVCODE: '6', STATUS: '離開進口局', DATIME: '20260101232400', BRHNAT: '郵件處理中心', BRHNO: '000002' },
      { EVCODE: 'A', STATUS: '交寄郵件', DATIME: '20260101160803', BRHNAT: '郵局', BRHNO: '000003' },
    ];
    expect(parseChunghwaPost(payload, NUMBER).events!.map((event) => [event.stage, event.stage_source]))
      .toEqual([['in_transit', 'carrier_map'], ['in_transit', 'carrier_map'], ['accepted', 'carrier_map']]);
    expect(statusMap.stage('6', '離開進口局')).toBe('in_transit');
    // An item from abroad at its delivery office in Taiwan.
    expect(statusMap.stage('7', '到達寄達地投遞局')).toBe('in_transit');
    // The item leaving the destination's office of exchange for its delivery office.
    expect(statusMap.stage('F', '離開寄達地互換局')).toBe('in_transit');
  });

  it('stages delivery, an unsuccessful attempt and the steps before them in the destination country', () => {
    const payload = fixture();
    (payload[0]!.body.host_rs as { ITEM: unknown[] }).ITEM = [
      { EVCODE: 'I', STATUS: '投遞成功', DATIME: '20260108101500', BRHNAT: '德國' },
      { EVCODE: 'H', STATUS: '投遞不成功', DATIME: '20260107101500', BRHNAT: '德國' },
      { EVCODE: 'G', STATUS: '到達寄達國投遞局', DATIME: '20260106101500', BRHNAT: '德國' },
      { EVCODE: 'F', STATUS: '離開寄達國互換局', DATIME: '20260105101500', BRHNAT: '德國' },
    ];
    const result = parseChunghwaPost(payload, NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map' });
    expect(result.events!.map((event) => event.stage)).toEqual(['delivered', 'failed_attempt', 'in_transit', 'in_transit']);
  });

  it('reads the scans after a cancelled export as the item on its way back to the sender', () => {
    // A scan's synthetic clock in January.
    const on = (day: string, time: string) => `202601${day}${time}`;
    const payload = fixture();
    const host = payload[0]!.body.host_rs as { ITEM: unknown[] };
    host.ITEM = [
      { EVCODE: '9', STATUS: '投遞成功', DATIME: on('10', '101500'), BRHNAT: '郵局', BRHNO: '000003' },
      { EVCODE: '7', STATUS: '到達寄達地投遞局', DATIME: on('10', '080000'), BRHNAT: '郵局', BRHNO: '000003' },
      { EVCODE: '0', STATUS: '出口國際郵件交寄註銷', DATIME: on('06', '120000'), BRHNAT: '郵局', BRHNO: '000003' },
      { EVCODE: 'L', STATUS: '到達出口互換局', DATIME: on('02', '085353'), BRHNAT: '郵件處理中心', BRHNO: '000002' },
      { EVCODE: 'A', STATUS: '交寄郵件', DATIME: on('01', '160803'), BRHNAT: '郵局', BRHNO: '000003' },
    ];
    const result = parseChunghwaPost(payload, NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', current_stage_source: 'carrier_map', provider_code: '9' });
    expect(result.events!.map((event) => [event.stage, event.provider_leg])).toEqual([['returned', 'return'],
      ['exception', 'return'], ['exception', undefined], ['in_transit', undefined], ['accepted', undefined]]);
    expect(statusMap.stage('0', '出口國際郵件交寄註銷')).toBe('exception');
    // Kept at its office for the sender to collect, it is still on the way back.
    host.ITEM.splice(0, 2, { EVCODE: 'G', STATUS: '郵件候領中', DATIME: on('10', '101500'), BRHNAT: '郵局', BRHNO: '000003' });
    expect(parseChunghwaPost(payload, NUMBER).events![0]).toMatchObject({ stage: 'exception', provider_leg: 'return' });
    // On the way back, the cancellation leads.
    host.ITEM.splice(0, 1);
    expect(parseChunghwaPost(payload, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'exception' });
    // A fresh posting, an export or a scan abroad after it is the item sent on again.
    host.ITEM.unshift({ EVCODE: '9', STATUS: '投遞成功', DATIME: on('10', '101500'), BRHNAT: '德國', BRHNO: 'DEXXXA', POST_URL: 'https://post.example/' },
      { EVCODE: 'C', STATUS: '已出口－資料詳如右方', DATIME: on('07', '184319'), BRHNAT: '國際航空郵件科', BRHNO: 'TWXXXB', POST_URL: '' });
    expect(parseChunghwaPost(payload, NUMBER).events!.slice(0, 2).map((event) => event.stage)).toEqual(['delivered', 'in_transit']);
  });

  it('requires accepted verification and repeated identity, and recognizes only the matching absence message', () => {
    expect(() => parseChunghwaPost(unknown(), NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseChunghwaPost(unknown('EA000000005TW'), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const refused = fixture(); refused[0]!.body.cptCheck = false;
    expect(() => parseChunghwaPost(refused, NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    const wrong = fixture(); wrong[0]!.body.host_rs.MAILNO = 'EA000000005TW';
    expect(() => parseChunghwaPost(wrong, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const invalid = fixture(); invalid[0]!.body.host_rs.ITEM[0]!.DATIME = '20260231090000';
    expect(() => parseChunghwaPost(invalid, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(normalizeChunghwaPostNumber('ee 000000005 tw')).toBe(NUMBER);
    expect(normalizeChunghwaPostNumber('EE000000006TW')).toBe('EE000000006TW');
    for (const value of ['00000000000001', 'PB00000000000']) expect(() => normalizeChunghwaPostNumber(value)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
  });

  it('refuses domestic, proprietary and other S10 references before any request, even when already cancelled', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const carrier = adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    for (const number of ['00000000000001', '00000000000000000001', 'PB00000000000', 'FT000000005CN', 'VA000000005TW', 'UA000000005TW', 'UH000000005CN']) {
      const refusal = { kind: 'invalid_input', message: expect.stringContaining('another tracking service') };
      await expect(new ChunghwaPostTracker({ fetcher }).fetch(number)).rejects.toMatchObject(refusal);
      await expect(carrier.track({ number }, { signal: AbortSignal.abort(), budgetMs: 1 })).rejects.toMatchObject(refusal);
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each(['UH999999987TW', 'UC999999987TW', 'FT000000005TW', 'FZ000000005TW'])('queries %s, issued in Taiwan, through the same verified and identity-bound flow', async (number) => {
    const payload = fixture(); payload[0]!.body.host_rs.MAILNO = number;
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('')).mockResolvedValueOnce(new Response('image'))
      .mockResolvedValueOnce(Response.json(payload));
    await expect(new ChunghwaPostTracker({ fetcher: ocrOnly(fetcher), solveCaptcha: async () => '1234' }).fetch(number)).resolves.toMatchObject({ current_stage: 'customs' });
    expect(JSON.parse(String(fetcher.mock.calls[2]![1]?.body)).body.MAILNO).toBe(number);
    expect(() => parseChunghwaPost(fixture(), number)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('opens one cookie jar, solves a fresh image and submits the same challenge with the whole item', async () => {
    const opened = new Response('', { headers: { 'Set-Cookie': 'JSESSIONID=synthetic; Path=/pstmail' } });
    Object.defineProperty(opened, 'url', { value: 'https://postserv.post.gov.tw/pstmail/SessionServlet' });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(opened).mockResolvedValueOnce(new Response('image')).mockResolvedValueOnce(Response.json(fixture()));
    await expect(new ChunghwaPostTracker({ fetcher: ocrOnly(fetcher), solveCaptcha: async () => '1234' }).fetch(NUMBER)).resolves.toMatchObject({ current_stage: 'customs' });
    const imageUrl = new URL(String(fetcher.mock.calls[1]![0]));
    const init = fetcher.mock.calls[2]![1]!;
    expect(JSON.parse(String(init.body))).toMatchObject({ header: { TxnCode: 'EB500200', BizCode: 'query' },
      body: { MAILNO: NUMBER, captcha: '1234', uuid: imageUrl.searchParams.get('uuid') } });
    expect(new Headers(init.headers).get('Cookie')).toContain('JSESSIONID=synthetic'); expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('retries only an explicitly refused answer, and strips challenge diagnostics from HTTP failures', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('')).mockResolvedValueOnce(new Response('image'))
      .mockResolvedValueOnce(Response.json([{ header: { OutputType: 'Screen' }, body: { cptCheck: false } }]))
      .mockResolvedValueOnce(new Response('image')).mockResolvedValueOnce(Response.json(fixture()));
    await expect(new ChunghwaPostTracker({ fetcher: ocrOnly(fetcher), solveCaptcha: async () => '1234' }).fetch(NUMBER)).resolves.toMatchObject({ current_stage: 'customs' });
    const first = JSON.parse(String(fetcher.mock.calls[2]![1]?.body));
    const second = JSON.parse(String(fetcher.mock.calls[4]![1]?.body));
    expect(first.body.uuid).not.toBe(second.body.uuid);
    fetcher.mockReset().mockResolvedValue(new Response('PRIVATE', { status: 429 }));
    await expect(new ChunghwaPostTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited', diagnostics: undefined });
    fetcher.mockReset().mockResolvedValue(new Response('missing endpoint', { status: 404 }));
    await expect(new ChunghwaPostTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });

  it('loads the shared model through the JPEG profile without accepting the Viettel image geometry', async () => {
    const worker = new ChunghwaPostOcr();
    try {
      const image = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="162" height="54"><rect width="162" height="54" fill="white"/><text x="32" y="40" font-family="serif" font-size="36" font-weight="bold">1234</text></svg>')).jpeg().toBuffer();
      expect(await worker.solve(image, AbortSignal.timeout(10_000))).toBe('1234');
      const other = await sharp({ create: { width: 200, height: 50, channels: 3, background: '#fff' } }).png().toBuffer();
      await expect(worker.solve(other, AbortSignal.timeout(2000))).rejects.toMatchObject({ kind: 'challenge' });
    } finally { await worker.close(); }
  }, 15_000);
});
