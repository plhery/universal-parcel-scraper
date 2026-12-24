import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { HAINAN_CARGO_CAPTCHA, HAINAN_CARGO_PAGE, HainanCargoTracker } from './adapter.js';
import { hainanCargoFormNumber, normalizeHainanCargoNumber, parseHainanCargo } from './parser.js';
import { statusMap } from './status.js';

// Made up: 880, then a serial whose last digit is the first seven's remainder by seven.
const NUMBER = '88012345675';
const page = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const PICTURE = readFileSync(new URL('./fixtures/captcha-NZME.jpg', import.meta.url));

/** A tracker that hands out pictures and answers the form, accepting one code. */
function site(options: { page?: string; accepted?: string } = {}) {
  let session = 0;
  return vi.fn<typeof fetch>(async (url, init) => {
    const target = String(url), headers = new Headers(init?.headers);
    expect(headers.get('cookie')).toContain('Language=zh-CN');
    if (target.startsWith(HAINAN_CARGO_CAPTCHA)) {
      session += 1;
      const response = new Response(PICTURE, { headers: { 'Content-Type': 'image/Jpeg', 'Set-Cookie': `ASP.NET_SessionId=synthetic${session}; path=/; HttpOnly` } });
      // The cookie jar files a cookie under the address that answered.
      Object.defineProperty(response, 'url', { value: target });
      return response;
    }
    if (target === HAINAN_CARGO_PAGE && init?.method === 'POST') {
      expect(headers.get('cookie')).toContain(`ASP.NET_SessionId=synthetic${session}`);
      const form = new URLSearchParams(String(init.body));
      expect(form.get('hdAwbCode')).toBe('880-12345675');
      if (form.get('hdVerifyCode') !== (options.accepted ?? 'NZME')) return new Response(page('refused.html'));
      return new Response(options.page ?? page('found.html'));
    }
    throw new Error(`unexpected request ${target}`);
  });
}

describe('Hainan Airlines Cargo air waybills', () => {
  it('takes the prefix and the serial, with or without the origin airport, and checks the serial', () => {
    expect(normalizeHainanCargoNumber('880-1234 5675')).toBe(NUMBER);
    expect(normalizeHainanCargoNumber('880-PEK-12345675')).toBe(NUMBER);
    expect(hainanCargoFormNumber(NUMBER)).toBe('880-12345675');
    for (const other of ['880-12345674', '810-12345675', '880-1234567', '880PE12345675']) {
      expect(() => normalizeHainanCargoNumber(other)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('names Hainan Airlines Cargo for a dashed air waybill or one with its airport, and suggests it first for eleven bare digits', () => {
    for (const written of ['880-12345675', '880-1234 5675', '880PEK12345675', '880-PEK-12345675']) {
      expect(detectCarrierMatch(written)).toMatchObject({ carrier: 'hainan-airlines-cargo', confidence: 'high' });
    }
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'unknown', confidence: 'low', preferred: ['hainan-airlines-cargo'] });
    expect(detectCarrierMatch(NUMBER).candidates?.[0]).toBe('hainan-airlines-cargo');
    for (const other of ['8801234567', '880123456750', '88112345675', '08012345675']) {
      expect(detectCarrierMatch(other).candidates ?? [], other).not.toContain('hainan-airlines-cargo');
    }
    expect(detectCarrierMatch('810-12345675').carrier).toBe('amerijet');
    expect(detectCarrierMatch('880PE12345675').candidates).not.toContain('hainan-airlines-cargo');
  });
});

describe('Hainan Airlines Cargo tracking page', () => {
  it('reads the scans of the air waybill the page names, on the station clock', () => {
    expect(parseHainanCargo(page('found.html'), '880-PEK-12345675')).toEqual({
      status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map',
      last_status_text: '已制单', last_update: null, last_update_local: '2026-05-12T09:41:07', expected_delivery: null,
      events: [{ local_time: '2026-05-12T09:41:07', location: 'HAK', description: '已制单', provider_code: '已制单', stage: 'registered', stage_source: 'carrier_map' }],
    });
  });

  it('puts the newest scan first and keeps an operation it has no record of without a mapped stage', () => {
    const found = page('found.html');
    const later = '<tr><td>PEK(北京首都)</td><td>2026-05-13 01:05</td><td>Departed</td><td>HU7XXX</td><td>6</td><td>118</td></tr>';
    const result = parseHainanCargo(found.replace(' </table></div>', ` ${later}</table></div>`), NUMBER);
    expect(result.events!.map((event) => [event.local_time, event.location, event.description, event.stage_source]))
      .toEqual([['2026-05-13T01:05:00', 'PEK', 'Departed', 'wording:language'], ['2026-05-12T09:41:07', 'HAK', '已制单', 'carrier_map']]);
    expect(statusMap.stage('已制单', '已制单')).toBe('registered');
    expect(statusMap.stage('Departed', 'Departed')).toBeUndefined();
  });

  it("puts a landing after its take-off although the destination's clock reads hours earlier", () => {
    const found = page('found.html');
    const rows = '<tr><td>PEK(北京首都)</td><td>2026-05-13 14:33</td><td>DEP(已离港)</td><td>HU7XXX</td><td>6</td><td>118</td></tr>'
      + '<tr><td>SEA(西雅图)</td><td>2026-05-13 10:23</td><td>RCF(已接收货物)</td><td>HU7XXX</td><td>6</td><td>118</td></tr>';
    const result = parseHainanCargo(found.replace(' </table></div>', ` ${rows}</table></div>`), NUMBER);
    expect(result.events!.map((event) => [event.location, event.local_time])).toEqual([
      ['SEA', '2026-05-13T10:23:00'], ['PEK', '2026-05-13T14:33:00'], ['HAK', '2026-05-12T09:41:07']]);
    expect(result).toMatchObject({ last_status_text: 'RCF(已接收货物)', last_update_local: '2026-05-13T10:23:00' });
  });

  it("stages the airline's receipt of the cargo from the shipper (RCS) as accepted", () => {
    const found = page('found.html');
    const received = '<tr><td>HAK(海口美兰)</td><td>2026-05-12 18:20</td><td>RCS(已接收货物)</td><td></td><td>6</td><td>118</td></tr>';
    const result = parseHainanCargo(found.replace(' </table></div>', ` ${received}</table></div>`), NUMBER);
    expect(result).toMatchObject({ current_stage: 'accepted', current_stage_source: 'carrier_map' });
    expect(result.events![0]).toMatchObject({ provider_code: 'RCS(已接收货物)', stage: 'accepted', stage_source: 'carrier_map' });
    expect(statusMap.stage('RCS(已接收货物)', 'RCS(已接收货物)')).toBe('accepted');
  });

  it('delivers the air waybill once every piece is collected at its destination', () => {
    const row = (station: string, clock: string, wording: string, pieces: number) =>
      `<tr><td>${station}</td><td>${clock}</td><td>${wording}</td><td>--</td><td>${pieces}</td><td>20</td></tr>`;
    const read = (rows: string[], html = page('found.html')) => parseHainanCargo(html.replace(' </table></div>', ` ${rows.join('')}</table></div>`), NUMBER);
    const moves = [row('HAK(海口美兰)', '2026-05-12 09:45', 'FOH(已接收货物)', 6), row('HAK(海口美兰)', '2026-05-12 11:00', 'MAN(已配载)', 6),
      row('PEK(北京首都)', '2026-05-12 16:00', 'ARR(货物到达)', 6)];
    expect(read(moves).events!.map((event) => event.stage)).toEqual(['in_transit', undefined, 'accepted', 'registered']);
    // Two parts of one collection, written with one clock.
    const parts = [row('PEK(北京首都)', '2026-05-12 18:00', 'DLV(已提货)', 4), row('PEK(北京首都)', '2026-05-12 18:00', 'DLV(已提货)', 2)];
    expect(read([...moves, ...parts])).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map' });
    expect(read([...moves, parts[0]!])).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(read([row('CAN(广州)', '2026-05-12 18:00', 'DLV(已提货)', 6)])).toMatchObject({ current_stage: 'in_transit' });
    // Some answers have no goods table: the scans' own pieces are counted.
    const bare = page('found.html').replace(/<table class="result-list flight-list">[\s\S]*?<\/table>/, '');
    expect(read(parts, bare)).toMatchObject({ current_stage: 'delivered' });
    expect(read([parts[0]!], bare)).toMatchObject({ current_stage: 'in_transit' });
  });

  it('waits for collection from the notice at the destination, through its papers and its clearance', () => {
    const row = (station: string, clock: string, operation: string) =>
      `<tr><td>${station}</td><td>${clock}</td><td>${operation}</td><td></td><td>6</td><td>60</td></tr>`;
    const read = (rows: string[]) => parseHainanCargo(page('found.html').replace(' </table></div>', ` ${rows.join('')}</table></div>`), NUMBER);
    const told = [row('PEK(北京首都)', '2026-05-12 18:00', 'AWR(文件到达)'), row('PEK(北京首都)', '2026-05-12 19:00', 'NFD(提货通知)')];
    const cleared = [row('PEK(北京首都)', '2026-05-13 09:00', 'CCD(已清关)'), row('PEK(北京首都)', '2026-05-13 09:30', 'AWD(文件到达)')];
    expect(read([...told, ...cleared])).toMatchObject({ current_stage: 'ready_for_pickup', last_status_text: 'AWD(文件到达)' });
    expect(read([...told, row('PEK(北京首都)', '2026-05-12 20:00', 'DIS(出现差错)')])).toMatchObject({ current_stage: 'exception' });
    // Told at another station, the agent there takes the cargo on.
    expect(read([row('CAN(广州)', '2026-05-12 18:00', 'NFD(提货通知)')])).toMatchObject({ current_stage: 'in_transit' });
  });

  it('tells an unknown air waybill, a refused code, another air waybill and a changed page apart', () => {
    expect(() => parseHainanCargo(page('not-found.html'), NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseHainanCargo(page('no-data.html'), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate', message: expect.stringContaining('unknown or failed') }));
    expect(() => parseHainanCargo(page('refused.html'), NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseHainanCargo(page('found.html').replace('880-12345675</li>', '880-23456781</li>'), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseHainanCargo('<html><body>Service Unavailable</body></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseHainanCargo(page('found.html').replace('<td style="width: 96px;">操作</td>', '<td>Operation</td>'), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseHainanCargo(page('found.html').replace('2026-05-12 09:41:07', '2026-02-30 09:41:07'), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });
});

describe('Hainan Airlines Cargo tracker', () => {
  it('reads the verify code in the session its picture opens, and posts the air waybill with it', async () => {
    const fetcher = site();
    const tracker = new HainanCargoTracker({ fetcher, solveCaptcha: async () => 'NZME' });
    const result = await tracker.fetch('880-PEK-12345675');
    expect(result.events).toHaveLength(1);
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method ?? 'GET'])).toEqual([
      [HAINAN_CARGO_CAPTCHA, 'GET'], [HAINAN_CARGO_PAGE, 'POST'],
    ]);
    await tracker.close();
  });

  it('takes a new picture after a refused code or an unreadable one, within three pictures', async () => {
    const answers = ['N2ME', 'ZZZZ', 'NZME'];
    const fetcher = site();
    const tracker = new HainanCargoTracker({ fetcher, solveCaptcha: async () => answers.shift()! });
    await expect(tracker.fetch(NUMBER)).resolves.toMatchObject({ current_stage: 'registered' });
    expect(fetcher.mock.calls.filter(([url]) => String(url).startsWith(HAINAN_CARGO_CAPTCHA))).toHaveLength(3);
    const refusing = new HainanCargoTracker({ fetcher: site({ accepted: 'NONE' }), solveCaptcha: async () => 'ABCD' });
    await expect(refusing.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge', message: 'Hainan Airlines Cargo refused every verify code' });
    await Promise.all([tracker.close(), refusing.close()]);
  });

  it('reports an unknown air waybill as not found and a refused guest as a challenge', async () => {
    const unknown = new HainanCargoTracker({ fetcher: site({ page: page('not-found.html') }), solveCaptcha: async () => 'NZME' });
    await expect(unknown.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const blocked = new HainanCargoTracker({ fetcher: vi.fn<typeof fetch>(async () => new Response('Forbidden', { status: 403 })), solveCaptcha: async () => 'NZME' });
    await expect(blocked.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await Promise.all([unknown.close(), blocked.close()]);
  });
});
