import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

// An invented guide in the platform's letters and digits.
const NUMBER = 'QZXTPK9W7V4';
// Calidex's found reply on the same platform under this guide, named as this host names the search.
const found = () => {
  const body = JSON.parse(readFileSync(new URL('../calidex-courier/fixtures/closed.json', import.meta.url), 'utf8')) as unknown[];
  body[1] = [{ type: 'Shipment', view: false, number: NUMBER }];
  return body;
};
// This host's reply to the invented guide: the empty reference under the search's English name.
const missing = () => JSON.parse(readFileSync(new URL('./fixtures/missing.json', import.meta.url), 'utf8')) as unknown[];
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answering = (response: Response) => adapter(environment(vi.fn<typeof fetch>().mockResolvedValueOnce(response)));

describe('Master Delivery', () => {
  it('takes the firm\'s name and claims no shape', () => {
    expect(carrierIdFromName('Master Delivery')).toBe('master-delivery');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('master-delivery');
  });

  it('asks its own host for the whole guide and keeps the movements\' wording and local clocks', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(found()));
    const result = await adapter(environment(fetcher)).track({ number: ` ${NUMBER.toLowerCase()} ` });
    expect(result).toMatchObject({ status: 'unknown', last_status_text: 'Finalizado', last_update_local: '2026-01-20T07:05:23' });
    expect(result.events).toHaveLength(11);
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      `https://masterdelivery.multitrack.trackingpremium.us/tracking/search?type=1&number=${NUMBER}&user=0&recibo=0&guia=0&consol=0`,
    ]);
  });

  it('reads the English empty reference as not found, and a reply for another guide or another empty reference as indeterminate', async () => {
    await expect(answering(Response.json(missing())).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'not_found' });
    const other = found();
    other[1] = [{ type: 'Shipment', view: false, number: 'QZXTPK9W7V5' }];
    await expect(answering(Response.json(other)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
    const warehouse = missing();
    warehouse[1] = [{ type: 'Warehouse', view: false, number: '' }];
    await expect(answering(Response.json(warehouse)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('sends nothing for a guide the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['AB1', 'A1/B2', 'A'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
