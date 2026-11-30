import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('RR Express live retrieval', () => {
  it.skipIf(!process.env.RR_EXPRESS_SG_TRACKING_NUMBER)('retrieves the history of the requested number with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.RR_EXPRESS_SG_TRACKING_NUMBER!, carrier: 'rr-express-sg' });
    expect(answer).toMatchObject({ carrier: 'rr-express-sg', source: 'rr-express-sg' });
    expect(answer.attempts[0]).toMatchObject({ source: 'rr-express-sg', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    // Every scan has wording and its event number.
    expect(answer.result.events.every((event) => event.description && event.provider_code && (event.time || event.local_time))).toBe(true);
  }, 45_000);

  it.skipIf(!process.env.RR_EXPRESS_SG_TRACKING_NUMBER)('recognizes the requested number', async () => {
    await expect(direct().recognize!(process.env.RR_EXPRESS_SG_TRACKING_NUMBER!)).resolves.toMatchObject({ known: true });
  }, 45_000);

  it.skipIf(!process.env.RR_EXPRESS_SG_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.RR_EXPRESS_SG_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
