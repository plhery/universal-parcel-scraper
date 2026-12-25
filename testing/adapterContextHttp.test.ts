import { expect, it, vi } from 'vitest';
import { corpus, honorsTheLookupContext, UNSAMPLED } from './adapterContextSuite.js';

vi.mock('playwright-core', () => ({ chromium: { launch: vi.fn() } }));

honorsTheLookupContext('with neither a browser service nor a local Chromium');

it('drives synthetic numbers only for carriers whose corpus has no public number', () => {
  // A carrier whose numbers.json has gained a public number leaves the list, and is driven with that number.
  const sampled = Object.keys(UNSAMPLED).filter((carrier) => (corpus.get(carrier) ?? [])
    .some((record) => !['negative', 'quarantined'].includes(record.role)));
  expect(sampled, 'take these off UNSAMPLED in testing/adapterContextSuite.ts: their numbers.json has a public number now').toEqual([]);
});
