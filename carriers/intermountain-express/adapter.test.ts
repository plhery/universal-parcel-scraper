import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

// A made-up order id in the platform's letters and digits.
const NUMBER = 'DSTEST0110';
// Délivro's replies on the same platform, the found one under this order id.
const reply = (name: string) => {
  const body = JSON.parse(readFileSync(new URL(`../delivro/fixtures/${name}.json`, import.meta.url), 'utf8')) as Record<string, unknown>;
  if (name === 'delivered') body.orderId = NUMBER;
  return body;
};
const json = (body: unknown, status = 200, type = 'application/json; charset=utf-8') =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': type } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answering = (response: Response) => adapter(environment(vi.fn<typeof fetch>().mockResolvedValueOnce(response)));

describe('InterMountain Express', () => {
  it('takes the courier\'s names, claims no shape and reads the order id out of a link to its tracker', () => {
    for (const name of ['InterMountain Express', 'InterMountain Express Transport, Inc.', 'Intermountain Express Transport', 'INTEX']) expect(carrierIdFromName(name), name).toBe('intermountain-express');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('intermountain-express');
    expect(parseTrackingInput(`https://intex.dsapp.io/Customer/${NUMBER}`)).toMatchObject({ trackingNumber: NUMBER, carrier: 'intermountain-express' });
  });

  it('asks its own host for the whole order id and keeps the offsets the reply states', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(reply('delivered')));
    await expect(adapter(environment(fetcher)).track({ number: ` ${NUMBER.toLowerCase()} ` }))
      .resolves.toMatchObject({ status: 'delivered', last_update: '2026-06-30T17:44:19-04:00' });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([`https://intex.dsapp.io/api/v1/orders/tracking/${NUMBER}`]);
  });

  it('reads the platform\'s problem document as not found, and a reply for another order as indeterminate', async () => {
    await expect(answering(json(reply('not-found'), 404, 'application/problem+json')).track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'not_found', provider: 'InterMountain Express' });
    await expect(answering(json({ ...reply('delivered'), orderId: 'DSTEST9999' })).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('sends nothing for an order id the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['ABCDEFGH', 'A1', 'A1'.repeat(21)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
