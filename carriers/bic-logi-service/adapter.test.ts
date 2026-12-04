import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, bicLogiStatusUrl, normalizeBicLogiNumber, parseBicLogiPage } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
// The public samples' pages: the live delivery and an archived one on its way out of the depot.
const DELIVERED = numbers.records[0]!.number;
const OUT = numbers.records[1]!.number;
const delivered = fixture(`delivered-${DELIVERED}.html`);
const out = fixture(`out-${OUT}.html`);
const missing = fixture('not-found.html');
const INVENTED = '2712000000000';
/** The delivered page under an invented number, with its rows and its state replaced when given. */
const page = (changes: { number?: string; latest?: string; planned?: string; rows?: string[] } = {}) => {
  let html = delivered.replaceAll(DELIVERED, changes.number ?? INVENTED);
  if (changes.latest !== undefined) html = html.replace(/(最新配送状況<\/th>\s*<td>)[\s\S]*?(<\/td>)/, `$1${changes.latest}$2`);
  if (changes.planned !== undefined) html = html.replace(/(配送予定日<\/th>\s*<td>)[\s\S]*?(<\/td>)/, `$1${changes.planned}$2`);
  if (changes.rows) html = html.replace(/(担当営業所<\/th>\s*<\/tr>\s*<\/thead>\s*<tbody>)[\s\S]*?(<\/tbody>)/, `$1${changes.rows.join('')}$2`);
  return html;
};
const row = (...cells: string[]) => `<tr><td><img src="/img/arrow_down.png"></td>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr>`;
const html = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=UTF-8' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('BicLogi Service numbers', () => {
  it('takes the 問合番号 in digits', () => {
    expect(normalizeBicLogiNumber(` ${DELIVERED.slice(0, 4)}-${DELIVERED.slice(4)} `)).toBe(DELIVERED);
    expect(normalizeBicLogiNumber(DELIVERED.replace(/\d/g, (digit) => String.fromCharCode(0xff10 + Number(digit))))).toBe(DELIVERED);
    for (const other of ['', '123456789', '1'.repeat(17), 'BIC1234567890', `${DELIVERED},${OUT}`]) {
      expect(() => normalizeBicLogiNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['BicLogi Service', 'ビックロジサービス', '株式会社ビックロジサービス']) expect(carrierIdFromName(name), name).toBe('bic-logi-service');
    expect(detectCarrierMatch(DELIVERED).candidates ?? []).not.toContain('bic-logi-service');
  });
});

describe('BicLogi Service pages', () => {
  it('reads the live sample: its rows newest first on their wall clocks and depots', () => {
    expect(parseBicLogiPage(delivered, DELIVERED)).toEqual({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: '配送完了',
      last_update: null, last_update_local: '2026-11-10T13:45:00', expected_delivery: null,
      events: [
        { local_time: '2026-11-10T13:45:00', description: '配送完了', location: '板橋DS', stage: 'delivered', stage_source: 'carrier_map' },
        { local_time: '2026-11-10T09:02:00', description: '営業所出発', location: '板橋DS', stage: 'out_for_delivery', stage_source: 'carrier_map' },
        { local_time: '2026-11-10T01:13:00', description: '配達営業所到着(板橋DS)', location: '板橋DS', stage: 'in_transit', stage_source: 'carrier_map' },
        { local_time: '2026-11-09T15:35:00', description: '配達営業所へ輸送中', location: '板橋DS', stage: 'in_transit', stage_source: 'carrier_map' },
      ],
    });
  });

  it('reads the archived sample on its truck, with its planned day', () => {
    expect(parseBicLogiPage(out, OUT)).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery',
      last_status_text: '営業所出発', last_update_local: '2025-10-26T18:32:00', expected_delivery: '2025-10-26', events: { length: 3 } });
  });

  it('reads the tracker’s dialog as not found, another dialog and another number as inconclusive', () => {
    expect(() => parseBicLogiPage(missing, INVENTED)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseBicLogiPage(missing.replace(/該当する配送状況[^"]*/, 'システムエラーが発生しました。'), INVENTED))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseBicLogiPage(delivered, INVENTED)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('leaves a state it does not know to the rows', () => {
    const result = parseBicLogiPage(page({ latest: '持戻り', rows: [row('配達営業所へ輸送中', '2026-11-09', '15:35', '板橋DS'), row('持戻り', '2026-11-10', '20:10', '板橋DS')] }), INVENTED);
    expect(result).toMatchObject({ current_stage: 'in_transit', last_status_text: '持戻り', last_update_local: '2026-11-10T20:10:00', expected_delivery: '2026-11-10' });
    expect(result.events![0]).toEqual({ local_time: '2026-11-10T20:10:00', description: '持戻り', location: '板橋DS' });
    expect(parseBicLogiPage(page({ latest: '持戻り', rows: [] }), INVENTED)).toMatchObject({ status: 'unknown', summary_only: true, events: [] });
  });

  it('refuses a changed page', () => {
    for (const body of ['<html></html>', delivered.replace('KITOHA', ''), delivered.replace(/var\s+message[^;]*;/, ''), missing.replace(/var\s+message\s*=\s*"[^"]*"/, 'var message = ""'),
      page({ rows: [row('配送完了', '2026/11/10', '13:45', '板橋DS')] }), page({ rows: [row('配送完了', '2026-02-30', '13:45', '板橋DS')] }),
      page({ rows: [row('', '2026-11-10', '13:45', '板橋DS')] }), page({ rows: ['<tr><td>配送完了</td></tr>'] }), page({ planned: '11/10' }),
      page({ latest: '', rows: [] })]) {
      expect(() => parseBicLogiPage(body, INVENTED), body.slice(-300)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });
});

describe('BicLogi Service tracker', () => {
  it('asks the number’s status page', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => html(delivered)());
    await expect(carrier(fetcher).track({ number: DELIVERED })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`https://trace.delivery-tms.jp/status?voucher=${DELIVERED}`);
    expect(bicLogiStatusUrl(DELIVERED)).toBe(String(url));
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal) });
    expect(carrier(fetcher)).toMatchObject({ id: 'bic-logi-service', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('keeps checks, limits, redirects and error pages apart from a missing delivery', async () => {
    const answer = async (reply: () => Response) => carrier(vi.fn<typeof fetch>().mockImplementation(async () => reply()))
      .track({ number: INVENTED }, { budgetMs: 2000 }).catch((error: unknown) => error);
    expect(await answer(html(missing))).toMatchObject({ kind: 'not_found' });
    expect(await answer(html('<html><title>Just a moment...</title></html>', 403))).toMatchObject({ kind: 'challenge' });
    expect(await answer(html('<html><script>var _cf_chl_opt={}</script></html>'))).toMatchObject({ kind: 'challenge' });
    expect(await answer(html('', 429))).toMatchObject({ kind: 'rate_limited' });
    expect(await answer(() => new Response(null, { status: 302, headers: { Location: '/' } }))).toMatchObject({ kind: 'transport' });
    expect(await answer(html('<title>Error</title>', 500))).not.toMatchObject({ kind: 'not_found' });
    expect(await answer(html('<html>maintenance</html>'))).toMatchObject({ kind: 'schema' });
  });
});

describe('BicLogi Service statuses', () => {
  it('maps each state the tracker shows, with or without its depot', () => {
    for (const entry of statuses.entries.filter((candidate) => 'stage' in candidate)) {
      expect(statusMap.stage(null, entry.wording), entry.wording).toBe((entry as { stage: string }).stage);
      expect(statusMapAnswer({ carrier: 'bic-logi-service', description: entry.wording })).toMatchObject({ stage: (entry as { stage: string }).stage });
    }
    expect(statusMap.stage(null, '配達営業所到着(葛飾DS)')).toBe('in_transit');
    expect(statusMap.stage(null, '持戻り')).toBeUndefined();
  });
});
