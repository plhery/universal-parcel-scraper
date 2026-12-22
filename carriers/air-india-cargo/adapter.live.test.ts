import { expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const tracker = adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

it('reads the activity of an Air India Cargo waybill on station clocks', async () => {
  const result = await tracker.track({ number: process.env.AIR_INDIA_CARGO_TRACKING_NUMBER ?? numbers.records[0]!.number });
  expect(result.events?.length).toBeGreaterThan(0);
  expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
}, 25_000);

it('reads an empty guest answer as not found', async () => {
  await expect(tracker.track({ number: '098-99999992' })).rejects.toMatchObject({ kind: 'not_found' });
}, 25_000);
