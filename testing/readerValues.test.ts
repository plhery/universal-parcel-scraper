import { describe, expect, it } from 'vitest';
import { activeRequirements, carrierDefinition, CARRIERS } from '../core/catalog/index.js';
import type { CarrierId } from '../generated/catalog.js';
import { readerValueCases, readerValuesUnasked, type ReaderField, type ReaderValueCase } from './readerValues.js';

const FIELDS = ['postcode', 'phoneDigits', 'houseNumber'] as const satisfies ReaderField[];
const cases = Object.entries(readerValueCases) as [CarrierId, ReaderValueCase][];

describe('the values readers give beside a number', () => {
  // A carrier that starts asking for one gets a case here, or a word on why none asks it: without one, a form that moves
  // leaves every reader who answered it without scans, and no check shows it.
  it('are asked of every carrier that takes one, or it says why not', () => {
    const taking = Object.values(CARRIERS)
      .filter(({ id, capabilities: { tracking } }) => [...tracking.requirements, carrierDefinition(id).tracking.pickupInput]
        .some((input) => input && (FIELDS as readonly string[]).includes(input.field)))
      .map(({ id }) => id).sort();
    expect([...Object.keys(readerValueCases), ...Object.keys(readerValuesUnasked)].sort()).toEqual(taking);
  });

  it.each(cases)('of %s are the ones its form shows for the number', (carrier, sample) => {
    // PostNL's case is another post's item, for which it is asked as the deliverer.
    if (carrier === 'spring-gds') return;
    const given = FIELDS.filter((field) => sample[field] !== undefined);
    expect(given).toHaveLength(1);
    expect(activeRequirements(carrier, sample.number).map(({ field }) => field)).toContain(given[0]);
  });
});
