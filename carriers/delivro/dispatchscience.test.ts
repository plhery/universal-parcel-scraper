import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import {
  dispatchScienceAdapter, dispatchScienceLookupUrl, dispatchSciencePageUrl, normalizeDispatchScienceNumber, parseDispatchScience,
  type DispatchScienceTenant,
} from './dispatchscience.js';
import { dispatchScienceStage, dispatchScienceStatusMap, statusMap } from './status.js';

// A synthetic courier on the platform and a synthetic order id; the replies are Délivro's fixtures under that id.
const TENANT: DispatchScienceTenant = { carrier: 'synthetic-courier', provider: 'Synthetic Courier', host: 'synthetic.dsapp.io' };
const NUMBER = 'SYN4820615';
type Reply = Record<string, unknown> & { history: Record<string, unknown>[] };
const fixture = (name: string, change: (reply: Reply) => void = () => undefined) => {
  const reply = JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Reply;
  if (name === 'delivered') reply.orderId = NUMBER;
  change(reply);
  return reply;
};
const json = (body: unknown, status = 200, type = 'application/json; charset=utf-8') =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': type } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Dispatch Science tracker', () => {
  it('asks the courier\'s own host for the whole order id and names the courier in its answers', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('delivered')));
    const adapter = dispatchScienceAdapter(TENANT)(environment(fetcher));
    expect(adapter).toMatchObject({ id: 'synthetic-courier', recordsSteps: true, steps: ['direct', 'retry'] });
    expect(adapter.recognize).toBeUndefined();
    await expect(adapter.track({ number: ` ${NUMBER.toLowerCase()} ` })).resolves.toMatchObject({ status: 'delivered', delivered_at: '2026-06-30T17:44:19-04:00' });
    const [url, init] = fetcher.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe(`https://synthetic.dsapp.io/api/v1/orders/tracking/${NUMBER}`);
    expect(url).toBe(dispatchScienceLookupUrl(NUMBER, TENANT));
    expect(init).toMatchObject({ redirect: 'manual', headers: { 'Accept-Language': 'en', Referer: dispatchSciencePageUrl(NUMBER, TENANT) } });
    expect(dispatchSciencePageUrl(NUMBER, TENANT)).toBe(`https://synthetic.dsapp.io/customer/${NUMBER}`);

    expect(() => normalizeDispatchScienceNumber('SYN12', TENANT.provider)).toThrow(/^Synthetic Courier looks orders up/);
    expect(() => parseDispatchScience(fixture('delivered'), 'SYN4820616', TENANT))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'Synthetic Courier answered for another order' }));
    expect(() => parseDispatchScience(fixture('delivered', (reply) => { reply.status = 'Delivered'; }), NUMBER, TENANT))
      .toThrow(expect.objectContaining({ kind: 'schema', message: 'Synthetic Courier returned an invalid order status' }));
  });

  it('reads the platform\'s problem document as not found on any courier\'s host, and nothing else', async () => {
    const answering = (response: Response) => dispatchScienceAdapter(TENANT)(environment(vi.fn<typeof fetch>().mockResolvedValueOnce(response)));
    const notFound = fixture('not-found');
    await expect(answering(json(notFound, 404, 'application/problem+json')).track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'not_found', provider: 'Synthetic Courier' });
    await expect(answering(json({ ...notFound, detail: 'Tenant not found' }, 404, 'application/problem+json')).track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(answering(new Response(null, { status: 404 })).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('stages a courier\'s own wordings beside the platform\'s, which they never override', () => {
    const own = new Map([['order out for delivery', 'out_for_delivery' as const], ['order delivered', 'exception' as const]]);
    const tenant = { ...TENANT, wordings: own };
    expect(dispatchScienceStage('Order out for delivery', false, own)).toEqual({ stage: 'out_for_delivery', source: 'carrier_map' });
    expect(dispatchScienceStage('Order delivered', false, own)).toEqual({ stage: 'delivered', source: 'carrier_map' });
    expect(dispatchScienceStatusMap(own).stage(null, 'order out for delivery')).toBe('out_for_delivery');
    expect(statusMap.stage(null, 'order out for delivery')).toBeUndefined();
    const reply = fixture('delivered', (value) => {
      value.status = '3';
      value.statusDeliveredDate = null;
      value.history[0] = { ...value.history[0], description: 'Order out for delivery', status: '3' };
    });
    expect(parseDispatchScience(reply, NUMBER, tenant)).toMatchObject({
      status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'carrier_map', last_status_text: 'Order out for delivery' });
    // Without the courier's wordings the same checkpoint goes to the shared rules.
    expect(parseDispatchScience(reply, NUMBER, TENANT).events![0]).toMatchObject({ description: 'Order out for delivery', stage: 'out_for_delivery' });
    expect(parseDispatchScience(reply, NUMBER, TENANT).events![0]!.stage_source).not.toBe('carrier_map');
  });
});
