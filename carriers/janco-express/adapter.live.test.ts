import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('JANCO Express live retrieval', () => {
  it.skipIf(!process.env.JANCO_EXPRESS_TRACKING_NUMBER)('finds the requested order, with its milestones or as a booking without history', async () => {
    await direct().track({ number: process.env.JANCO_EXPRESS_TRACKING_NUMBER! }).then(
      (result) => expect(result.events!.length).toBeGreaterThan(0),
      (error: unknown) => expect(error).toMatchObject({ name: 'NoHistoryError' }));
  }, 45_000);

  it.skipIf(!process.env.JANCO_EXPRESS_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.JANCO_EXPRESS_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
