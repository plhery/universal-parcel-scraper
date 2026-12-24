import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, FUTA_PAGE, FutaExpressTracker, futaLookup, normalizeFutaNumber, parseFutaReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = 'FX0000000000001';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (data: unknown, extra: Record<string, unknown> = {}) => JSON.stringify({ status: 200, data, message: 'OK', error: null, ...extra });
const bill = (trackings: unknown[], extra: Record<string, unknown> = {}) =>
  answer({ bill_id: 7, barcode: NUMBER, from_department_name: 'VP A', to_department_name: 'VP B', trackings, ...extra });

describe('FUTA Express replies', () => {
  it('reads each package’s steps newest first on the clock the box shows, at the step the last package reached', () => {
    const result = parseFutaReply(found, NUMBER.toLowerCase());
    expect(result.events!.map(({ local_time, description, location, stage }) => [local_time, description, location ?? null, stage])).toEqual([
      ['2026-03-03T09:45:00', 'Đã phát', null, 'delivered'],
      ['2026-03-03T05:10:00', 'Đã đến nơi', 'VP Đà Lạt', 'in_transit'],
      ['2026-03-02T20:30:00', 'Vận chuyển', null, 'in_transit'],
      ['2026-03-02T08:15:00', 'Tiếp nhận', 'VP Bến xe Miền Tây', 'accepted'],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'Đã đến nơi', last_update: null, last_update_local: '2026-03-03T09:45:00' });
    expect(JSON.stringify(result)).not.toMatch(/090000000|Quần áo/);
  });

  it('reads the parties, the weight of all packages and the size of an only one', () => {
    const result = parseFutaReply(found, NUMBER);
    expect(result).toMatchObject({ sender_name: 'Nguyen Van A', receiver_name: 'Tran Thi B', weight_kg: 3 });
    expect(result).not.toHaveProperty('dimensions_text');
    expect(viewerText(result)).not.toContain('Tran Thi B');
    const only = { create_time: '2026-03-02T08:15:00Z', product_weight: 2.5, package_description: 'Sách, Kích thước: 30x20x10' };
    const one = parseFutaReply(bill([only], { to_address_full: '1 Đường Ví Dụ, Đà Lạt', service_type_name: 'Chuyển phát nhanh' }), NUMBER);
    expect(one).toMatchObject({ weight_kg: 2.5, dimensions_text: '30 × 20 × 10 cm', receiver_address: '1 Đường Ví Dụ, Đà Lạt', service_name: 'Chuyển phát nhanh' });
    expect(viewerText(one)).not.toContain('Ví Dụ');
    const bare = parseFutaReply(bill([{ ...only, product_weight: 0, package_description: 'Sách' }], { from_fullname: '', to_fullname: '' }), NUMBER);
    for (const field of ['sender_name', 'receiver_name', 'receiver_address', 'service_name', 'weight_kg', 'dimensions_text']) expect(bare).not.toHaveProperty(field);
  });

  it('calls a bill delivered once every package is, and keeps the digits of a time without a label', () => {
    expect(parseFutaReply(bill([{ create_time: '2026-03-02 08:15:00', receive_time: '2026-03-04T10:00:00+07:00' }]), NUMBER)).toMatchObject({
      status: 'delivered', current_stage: 'delivered', last_status_text: 'Đã phát', last_update_local: '2026-03-04T03:00:00',
      events: [{ local_time: '2026-03-04T03:00:00' }, { local_time: '2026-03-02T08:15:00', location: 'VP A' }],
    });
  });

  it('reads a bill numbered 0 as not found, failures and other numbers as inconclusive', () => {
    expect(() => parseFutaReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of [answer(null, { status: 500 }), answer({ bill_id: 0 }, { error: { message: 'busy' } }),
      bill([{ create_time: '2026-03-02T08:15:00Z' }], { barcode: 'FX0000000000002' })]) {
      expect(() => parseFutaReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads a bill without step times as without history, and other replies as schema errors', () => {
    for (const body of [bill([]), bill([{ create_time: '', go_time: null }])]) {
      expect(() => parseFutaReply(body, NUMBER), body).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    }
    for (const body of ['<html></html>', '{}', answer(null), answer({ bill_id: '7' }), bill({} as unknown[]), bill(['x']),
      bill([{ create_time: 'soon' }]), bill([{ create_time: 1772439300000 }]), bill([{ create_time: '0001-01-01T00:00:00Z' }])]) {
      expect(() => parseFutaReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 5 to 40 letters and digits with a digit', () => {
    expect(normalizeFutaNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['FX12', 'FUTAEXPRESS', `${NUMBER}/1`, 'FX-0000000001', '1'.repeat(41)]) {
      expect(() => normalizeFutaNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['FUTA Express', 'Phương Trang Express', 'Công ty cổ phần dịch vụ chuyển phát nhanh Phương Trang FUTA']) {
      expect(carrierIdFromName(name), name).toBe('futa-express');
    }
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('futa-express');
  });
});

describe('FUTA Express tracker', () => {
  const tracker = (reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect([String(url), new Headers(init?.headers).get('referer')]).toEqual([futaLookup(NUMBER), FUTA_PAGE]);
      return reply();
    });
    return { fetcher, tracker: new FutaExpressTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks the lookup the home page’s box asks and reads its answers', async () => {
    expect(futaLookup(NUMBER)).toBe(`https://api.futaexpress.vn/bo-operation/f1/full-bill-by-code-public/${NUMBER}`);
    await expect(tracker(json(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'in_transit' });
    await expect(tracker(json(missing)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(json(missing));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(json('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});
