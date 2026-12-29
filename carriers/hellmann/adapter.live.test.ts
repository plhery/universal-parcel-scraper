import { expect, it } from 'vitest';
import { HellmannTracker } from './adapter.js';

/** A package of a delivered shipment of several, from an archived public link (numbers.json). */
const number = process.env.HELLMANN_NUMBER || '00340997551002094961';
it('reads the dated steps of the shipment a package belongs to', async () => {
  const result = await new HellmannTracker().fetch(number, { budgetMs: 20_000 });
  expect(result.events?.length).toBeGreaterThan(0);
  for (const event of result.events!) expect(event).toMatchObject({ local_time: expect.stringMatching(/^20\d{2}-\d{2}-\d{2}T/), stage: expect.any(String) });
  expect(result.last_update_local).toMatch(/^20\d{2}-\d{2}-\d{2}T/);
}, 25_000);
