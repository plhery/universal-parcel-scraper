import { describe, expect, it } from 'vitest';
import { OrianTracker } from './adapter.js';

const lookup = (number: string) => new OrianTracker().fetch(number, { budgetMs: 30_000 });

describe('Orian live retrieval', () => {
  it.skipIf(!process.env.ORIAN_TRACKING_NUMBER)('reads a house number\'s milestones and events on Orian\'s wall clocks', async () => {
    const result = await lookup(process.env.ORIAN_TRACKING_NUMBER!);
    expect(result.last_status_text).toBeTruthy();
    expect(result.events!.every((event) => event.description && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(String(event.local_time)))).toBe(true);
    expect(result.events!.some((event) => event.stage_source === 'carrier_map')).toBe(true);
  }, 40_000);

  it.skipIf(!process.env.ORIAN_UNKNOWN_NUMBER)('preserves the search\'s empty answer as not found', async () => {
    await expect(lookup(process.env.ORIAN_UNKNOWN_NUMBER!)).rejects.toHaveProperty('kind', 'not_found');
  }, 40_000);
});
