import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, PAGE } from './adapter.js';
import { parseSrhExpressPage } from './parser.js';

// The two numbers the search page's own tip gives, and an invented one the tracker does not hold.
const OWN = 'SR220002748';
const TRANSFER = '60850180807770';
const UNKNOWN = 'SR990000001';
const page = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const reply = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('SRH Express', () => {
  it('takes the firm’s names', () => {
    for (const name of ['SRH Express', '赛瑞达物流', '深圳市赛瑞达国际物流有限公司']) expect(carrierIdFromName(name), name).toBe('srh-express');
  });

  it('reads a waybill under its own number, staged by its state beside the number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(page('found.html')));
    const result = await adapter(environment(fetcher)).track({ number: ` ${OWN.toLowerCase()} ` });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([`${PAGE}?express_no=${OWN}`]);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ headers: { 'Accept-Language': expect.stringMatching(/^zh-CN/) } });
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: '出货', last_update_local: '2022-04-02T14:55:14', canonical_tracking_number: OWN });
    expect(result).not.toHaveProperty('delivery_tracking_number');
    expect(result.events).toEqual([{ local_time: '2022-04-02T14:55:14', description: '已收到快件', location: '深圳',
      stage: 'accepted', stage_source: 'carrier_map' }]);
  });

  it('reads a waybill asked by its transfer number, and gives both numbers', () => {
    const result = parseSrhExpressPage(page('transfer.html'), TRANSFER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: '已签收',
      canonical_tracking_number: 'SR220002675', delivery_tracking_number: TRANSFER });
  });

  it('reads a page without a waybill as not found, and one for another number as no answer', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(page('not-found.html')));
    await expect(adapter(environment(fetcher)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    expect(() => parseSrhExpressPage(page('found.html'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseSrhExpressPage(page('found.html').replaceAll(`>${OWN}<`, `>${UNKNOWN}<`).replace(`Consignment No： ${OWN}`, 'Consignment No： SR000000001')
      .replace(`Transfer No： ${OWN}`, 'Transfer No： SR000000001'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('keeps a browser check, an error and a changed page apart from a missing waybill', async () => {
    const answer = async (response: () => Response) => adapter(environment(vi.fn<typeof fetch>().mockImplementation(async () => response())))
      .track({ number: OWN }, { budgetMs: 2000 }).catch((error: unknown) => error);
    expect(await answer(() => reply('<html><title>Just a moment...</title><script>_cf_chl_opt={}</script></html>', 403))).toMatchObject({ kind: 'challenge' });
    expect(await answer(() => reply('<html><body>安全验证</body></html>'))).toMatchObject({ kind: 'challenge' });
    expect(await answer(() => reply('<html>502 Bad Gateway</html>', 502))).not.toMatchObject({ kind: 'not_found' });
    expect(await answer(() => reply('<html><body>维护中</body></html>'))).toMatchObject({ kind: 'schema' });
    expect(await answer(() => reply(page('found.html').replace('2022-04-02 14:55:14', '2022-04-02')))).toMatchObject({ kind: 'schema' });
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', 'SRH', `${OWN},${OWN}`, 'x'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
