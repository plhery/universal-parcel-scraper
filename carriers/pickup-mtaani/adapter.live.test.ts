import { describe, expect, it } from 'vitest';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const link = (code: string) => `https://new.pickupmtaani.com/track-package?package=${code}`;
// The public sample's code, unless another is given, asked as the library asks it: the tracking
// number in capitals without hyphens, and the link that keeps the code as written.
const CODE = process.env.PICKUP_MTAANI_TRACKING_NUMBER ?? numbers.records[0]!.number;

describe('Pickup Mtaani live retrieval', () => {
  it('reads the rows of the package its link names', async () => {
    const result = await direct().track({ number: normalizeTrackingNumber(CODE), trackingUrl: link(CODE) }, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.time && event.provider_code)).toBe(true);
  }, 30_000);

  it('asks for the link when the code in capitals is not found', async () => {
    const capitals = normalizeTrackingNumber(CODE);
    if (!/[a-z]/.test(CODE)) return;
    await expect(direct().track({ number: capitals }, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'input_required', field: 'trackingUrl' });
  }, 30_000);

  it('reads an unknown code as not found', async () => {
    const unknown = process.env.PICKUP_MTAANI_UNKNOWN_NUMBER ?? 'PUM-AGN-STR-ZZ00z';
    await expect(direct().track({ number: normalizeTrackingNumber(unknown), trackingUrl: link(unknown) }, { budgetMs: 20_000 }))
      .rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
