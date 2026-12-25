import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP } from './adapter.js';
import { parsePelicanPage } from './parser.js';

// The fixtures are in Big5, as the page serves them.
const bytes = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
const big5 = (data: Uint8Array) => new TextDecoder('big5').decode(data);
const found = big5(bytes('found.html'));
const missing = big5(bytes('not-found.html'));
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const scan = (piece: string, status: string, note: string, when: string, branch: string) =>
  `<tr bgcolor="#FFFF99">${[piece, status, note, when, branch].map((cell) => `<td><div align="center" class="con">${cell}</div></td>`).join('')}</tr>`;
const withScans = (...rows: string[]) => found.replace(/(<tr bgcolor="#FFFF99">[\s\S]*<\/tr>)/, rows.join('\n'));

describe('Taiwan Pelican Express', () => {
  it('reads the scans newest first at their wall clocks, with the branch and the explanation', () => {
    const result = parsePelicanPage(found, '100000000016');
    expect(result.events!.map(({ local_time, description, location, stage }) => [local_time, description, location, stage])).toEqual([
      ['2026-03-15T11:42:00', '貨件送達: 本人 簽收(結案)', '大里', 'delivered'],
      ['2026-03-15T09:01:00', '配送中', '大里', 'out_for_delivery'],
      ['2026-03-14T21:46:00', '轉運作業中', '中轉', 'in_transit'],
      ['2026-03-14T16:42:00', '取件完成', '北屯', 'accepted'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_update: null, last_update_local: '2026-03-15T11:42:00', expected_delivery: null });
  });

  it('names the sender and the recipient as the page masks them, and nobody for a star alone', () => {
    const named = found.replace('寄件人：王*', '寄件人：範例商*').replace('收件人：王*', '收件人：測*');
    const result = parsePelicanPage(named, '100000000016');
    expect(result).toMatchObject({ sender_name: '範例商*', receiver_name: '測*' });
    expect(viewerText(result)).not.toContain('測*');
    const nobody = parsePelicanPage(found.replace(/(寄件人|收件人)：王\*/g, '$1：*'), '100000000016');
    expect(nobody).not.toHaveProperty('sender_name');
    expect(nobody).not.toHaveProperty('receiver_name');
  });

  it('takes a piece number, keeps a scan repeated once and reads an exception with its reason', () => {
    const result = parsePelicanPage(withScans(
      scan('100000000016-001', '取件完成', '-', '2026/03/14 16:42', '北屯'),
      scan('100000000016-001', '異常狀況', '到站:延遲到站', '2026/03/16 07:42', '玉里'),
      scan('100000000016-001', '異常狀況', '到站:延遲到站', '2026/03/16 07:42', '玉里'),
    ), '100000000016-001');
    expect(result.events!.map(({ description, stage }) => [description, stage])).toEqual([
      ['異常狀況: 到站:延遲到站', 'exception'],
      ['取件完成', 'accepted'],
    ]);
  });

  it('reads an empty table as not found, another waybill as inconclusive and other pages as unreadable', () => {
    expect(() => parsePelicanPage(missing, '477191765061')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parsePelicanPage(found, '100000000023')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parsePelicanPage('<html><body>Access Denied</body></html>', '100000000016')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const page of ['<html></html>', withScans(scan('100000000016-001', '配送中', '-', '15/03/2026 09:01', '大里')),
      withScans(scan('ABC', '配送中', '-', '2026/03/15 09:01', '大里')), withScans(scan('100000000016-001', '配送中', '-', '2026/02/30 09:01', '大里'))]) {
      expect(() => parsePelicanPage(page, '100000000016'), page.slice(0, 40)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('opens the detail page for the first twelve digits, decodes Big5 and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(new Uint8Array(bytes('found.html')), { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: '1000 0000 0016 001' })).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker.recognize!('100000000016')).resolves.toMatchObject({ known: true });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`${LOOKUP}?txtMainID=100000000016`);
    await expect(tracker.track({ number: '10000000001' })).rejects.toMatchObject({ kind: 'invalid_input' });
    const empty = vi.fn<typeof fetch>().mockImplementation(async () => new Response(new Uint8Array(bytes('not-found.html')), { status: 200 }));
    await expect(adapter(environment(empty)).recognize!('477191765061')).resolves.toEqual({ known: false });
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: '100000000016' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/' } }));
    await expect(adapter(environment(moved)).track({ number: '100000000016' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
