import { describe, expect, it } from 'vitest';
import { LogitudeTracker } from '../orian/logitude.js';
import { E_CARGO } from './adapter.js';

const lookup = (number: string) => new LogitudeTracker(E_CARGO).fetch(number, { budgetMs: 30_000 });

describe('e-Cargo live retrieval', () => {
  it.skipIf(!process.env.E_CARGO_TRACKING_NUMBER)('reads a reference\'s milestones and events on e-Cargo\'s wall clocks', async () => {
    const result = await lookup(process.env.E_CARGO_TRACKING_NUMBER!);
    expect(result.last_status_text).toBeTruthy();
    expect(result.events!.every((event) => event.description && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(String(event.local_time)))).toBe(true);
  }, 40_000);

  it.skipIf(!process.env.E_CARGO_UNKNOWN_NUMBER)('preserves the search\'s empty answer as not found', async () => {
    await expect(lookup(process.env.E_CARGO_UNKNOWN_NUMBER!)).rejects.toHaveProperty('kind', 'not_found');
  }, 40_000);
});
