import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, IstoreIsendTracker } from './adapter.js';
import { normalizeIstoreIsendNumber, parseIstoreIsend } from './parser.js';
import { statusMap } from './status.js';

// Synthetic: an order number of the service's shape, never issued.
const NUMBER = '595900000017';
const COURIER = '34000000000017';
const read = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const orders = () => JSON.parse(read('orders.json')) as { returnObject: Record<string, unknown>[] };
const courier = () => JSON.parse(read('courier.json')) as { deliveryStatus: unknown; detailList: { WmsTrackingDetailView: unknown } };
const reply = (body: string, status = 200) => new Response(body, { status, headers: { 'content-type': 'application/json' } });
const tracker = (fetcher: typeof fetch) => new IstoreIsendTracker({ fetcher, userAgent: 'SyntheticHost/1.0' });

describe('iStore iSend tracking', () => {
  it('asks for the order as the page does, then for its courier number, and reads both histories newest first', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(read('orders.json'))).mockResolvedValueOnce(reply(read('courier.json')));
    const result = await tracker(fetcher).fetch(` ${NUMBER} `, { budgetMs: 5000 });
    const urls = fetcher.mock.calls.map(([url]) => new URL(String(url)));
    expect(urls.map(url => Object.fromEntries(url.searchParams))).toEqual([{ get_general_info: '1', ordernumber: NUMBER }, { get_tracking_info: '1', trackingcode: COURIER }]);
    expect(urls[0]!.origin + urls[0]!.pathname).toBe('https://istoreisend.com/wp-content/themes/Divi/ajax_file.php');
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Picked up', last_update: null,
      last_update_local: '2026-07-06T15:47:00', delivery_tracking_number: COURIER });
    expect(result.events!.map(event => [event.local_time, event.description, event.stage])).toEqual([
      ['2026-07-06T15:47:00', 'Picked up', 'delivered'],
      ['2026-07-06T08:02:10', 'SHIPMENT OUT FOR DELIVERY', 'out_for_delivery'],
      ['2026-07-05T13:40:00', 'IN TRANSIT', 'in_transit'],
      ['2026-07-04T18:05:00', 'PICK UP', 'accepted'],
      ['2026-07-04', 'Warehouse Processing Completed', 'accepted'],
      ['2026-06-30', 'Warehouse Processing Begins', 'registered'],
      ['2026-06-30', 'Order Submitted', 'registered'],
    ]);
    expect(result.events!.slice(-3).every(event => event.location === 'Example Online Warehouse')).toBe(true);
    expect(result).toMatchObject({ signed_by: 'A. EXAMPLE', sender_name: 'Example Books Sdn. Bhd. (Example Online) MY' });
    expect(viewerText(result)).not.toMatch(/A\. EXAMPLE/);
    expect(JSON.stringify(result)).not.toMatch(/PICKED UP BY|EX0017|EXA0001/);
  });

  it('keeps the warehouse steps when the service holds no courier file, as the page does', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(read('orders.json'))).mockResolvedValueOnce(reply(read('no-courier-file.txt')));
    const result = await tracker(fetcher).fetch(NUMBER, { budgetMs: 5000 });
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'accepted', last_status_text: 'Warehouse Processing Completed',
      last_update_local: '2026-07-04', delivery_tracking_number: COURIER });
    expect(result.events).toHaveLength(3);
  });

  it('does not ask for a courier history under a placeholder, and reads an order still in the warehouse', async () => {
    const data = orders();
    Object.assign(data.returnObject[0]!, { trackingCode: 'Warehouse Processing', whseEndDate: null });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(JSON.stringify(data)));
    const result = await tracker(fetcher).fetch(NUMBER, { budgetMs: 5000 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ current_stage: 'registered', last_status_text: 'Warehouse Processing Begins' });
    expect(result).not.toHaveProperty('delivery_tracking_number');
    for (const code of ['1', NUMBER]) {
      const self = orders(); self.returnObject[0]!.trackingCode = code;
      expect(parseIstoreIsend(self, NUMBER)).not.toHaveProperty('delivery_tracking_number');
    }
  });

  it('reads an empty order list as the page does, as no such order', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(read('empty.json')));
    await expect(tracker(fetcher).fetch(NUMBER, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('refuses another order, a changed envelope and impossible dates', () => {
    for (const mutate of [
      (data: ReturnType<typeof orders>) => { data.returnObject[0]!.custOrderNo = '595900000018'; },
      (data: ReturnType<typeof orders>) => { data.returnObject.push({ ...data.returnObject[0], custOrderNo: '1' }); },
      (data: ReturnType<typeof orders>) => { data.returnObject[0]!.orderDate = '31/06/2026'; },
      (data: ReturnType<typeof orders>) => { data.returnObject[0]!.orderDate = '2026-06-30'; },
      (data: ReturnType<typeof orders>) => { Object.assign(data, { success: false }); },
      (data: ReturnType<typeof orders>) => { Object.assign(data.returnObject[0]!, { orderDate: null, whseStartDate: null, whseEndDate: null }); },
    ]) {
      const data = orders(); mutate(data);
      expect(() => parseIstoreIsend(data, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('reads one courier row given as the row itself, and refuses courier clocks it cannot read', () => {
    const one = courier(); one.detailList.WmsTrackingDetailView = { detailDate: '2026-07-04 18:05', detailDesc: 'PICK UP' }; one.deliveryStatus = 'PICK UP';
    expect(parseIstoreIsend(orders(), NUMBER, one)).toMatchObject({ current_stage: 'accepted', last_update_local: '2026-07-04T18:05:00' });
    for (const date of ['04/07/2026 18:05', '2026-07-04 24:05:00', '2026-02-30 10:00:00']) {
      const data = courier(); data.detailList.WmsTrackingDetailView = [{ detailDate: date, detailDesc: 'PICK UP' }];
      expect(() => parseIstoreIsend(orders(), NUMBER, data)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseIstoreIsend(orders(), NUMBER, { deliveryStatus: 'DELIVERED' })).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('takes no word for anyone as the collector\'s name', () => {
    for (const [word, signer] of [['A. EXAMPLE', 'A. EXAMPLE'], ['CUSTOMER', undefined], ['Recipient.', undefined], ['-', undefined]] as const) {
      const data = courier(); data.deliveryStatus = `PICKED UP BY ${word}`; data.detailList.WmsTrackingDetailView = [{ detailDate: '2026-07-06 15:47:00', detailDesc: `PICKED UP BY ${word}` }];
      expect(parseIstoreIsend(orders(), NUMBER, data).signed_by, word).toBe(signer);
    }
  });

  it('keeps failure kinds apart: refusals, rate limits, outages and replies that are not JSON', async () => {
    const outcome = (response: Response) => tracker(vi.fn<typeof fetch>().mockResolvedValue(response)).fetch(NUMBER, { budgetMs: 5000 });
    await expect(outcome(reply('<title>Just a moment...</title>'))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(outcome(reply('', 403))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(outcome(reply('', 429))).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(outcome(reply('', 404))).rejects.toMatchObject({ kind: 'transport' });
    await expect(outcome(reply('<html>maintenance</html>'))).rejects.toMatchObject({ kind: 'schema' });
  });

  it('refuses what is not an order number before asking', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const input of ['1', '12345', 'PH7888', '1'.repeat(21)]) {
      await expect(tracker(fetcher).fetch(input)).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeIstoreIsendNumber(' 5959 0000 0017 ')).toBe(NUMBER);
  });

  it('maps every staged wording it lists and leaves the ambiguous attempt unstaged', () => {
    expect(statusMap.stage(null, 'Picked up')).toBe('delivered');
    expect(statusMap.stage(null, '2ND ATTEMPT')).toBeUndefined();
    const instance = adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    expect(instance).toMatchObject({ id: 'istore-isend', steps: ['direct', 'retry'] });
    expect(instance).not.toHaveProperty('recognize');
  });
});
