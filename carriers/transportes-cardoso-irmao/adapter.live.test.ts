import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Transportes Cardoso & Irmão live retrieval', () => {
  it.skipIf(!process.env.TRANSPORTES_CARDOSO_IRMAO_TRACKING_NUMBER)('retrieves the history of the requested shipment', async () => {
    const result = await direct().track({ number: process.env.TRANSPORTES_CARDOSO_IRMAO_TRACKING_NUMBER! }, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    // Every scan keeps the page's wall clock, and the proof of delivery's recipient is never read.
    expect(result.events!.every((event) => event.description && event.time === undefined
      && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00$/.test(String(event.local_time)))).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/Recebido/);
  }, 45_000);

  it.skipIf(!process.env.TRANSPORTES_CARDOSO_IRMAO_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.TRANSPORTES_CARDOSO_IRMAO_UNKNOWN_NUMBER! }, { budgetMs: 30_000 }))
      .rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
