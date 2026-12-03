import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { auOpsUrl } from '../masspack/auOps.js';
import { adapter, MEIDONG, meidongTracker } from './adapter.js';

// An invented number: no public page shows a Meidong order.
const NUMBER = 'MD1234567890';
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const missing = read('./fixtures/not-found.json');
// The reader's synthetic order, renumbered for this tenant.
const order = read('../masspack/fixtures/synthetic-order.json').replaceAll('MP0000000001', NUMBER);
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });

describe('Meidong International Freight tracker', () => {
  it('asks the tenant’s host for the whole number and reads an order', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => json(order));
    const result = await meidongTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(` ${NUMBER.toLowerCase()} `);
    expect(String(fetcher.mock.calls[0]![0])).toBe(auOpsUrl('mgdchina.ai-ops.vip', NUMBER));
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.status).not.toBe('unknown');
  });

  it('reads the tenant’s not-found answer as not found and another order as inconclusive', async () => {
    const carrier = (body: string) => adapter({ fetcher: vi.fn<typeof fetch>(async () => json(body)), recorder: NOOP_RECORDER, env: {},
      trawl: null, browserExecutablePath: null });
    await expect(carrier(missing).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(carrier(missing.replace(NUMBER, 'MD1234567891')).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('takes the firm’s names and claims no shape', () => {
    expect(MEIDONG.id).toBe('meidong-international');
    for (const name of ['Meidong International Freight', '美东国际货运代理', '深圳市美东国际货运代理有限公司']) {
      expect(carrierIdFromName(name), name).toBe('meidong-international');
    }
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('meidong-international');
  });
});
