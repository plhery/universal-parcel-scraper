import { describe, it } from 'vitest';
import { NOOP_RECORDER } from '../core/telemetry/index.js';
import { AdapterRegistry, REGISTRY } from '../node.js';
import type { CarrierId } from '../generated/catalog.js';
import { readerValueCases, type ReaderValueCase } from './readerValues.js';

const registry = new AdapterRegistry(REGISTRY, { env: {}, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER });
const cases = Object.entries(readerValueCases) as [CarrierId, ReaderValueCase][];

interface Answer { answer: string; kind?: string; status?: number; says: string; cause?: unknown }

/** What the carrier answers a value that is not the parcel's. */
async function asked(carrier: CarrierId, { number, postcode, phoneDigits, houseNumber }: ReaderValueCase): Promise<Answer> {
  try {
    const result = await registry.for(carrier)!.track({ number, postcode, phoneDigits, houseNumber }, { budgetMs: 40_000 });
    return { answer: result.dpd_postcode_verified === false ? 'unverified' : 'the parcel, as if the value were its own', says: '' };
  } catch (cause) {
    const { kind, reason, status, message } = cause as { kind?: string; reason?: string; status?: number; message: string };
    return { answer: reason ?? kind ?? 'an unnamed failure', kind, status, says: message, cause };
  }
}

describe('a value a reader gives beside the number', () => {
  // One question a day at each carrier: a wrong value may count against the visitor, so a failure is not asked again.
  it.for(cases)('%s tells a wrong one in the words the adapter reads', { retry: 0 }, async ([carrier, sample], context) => {
    const { answer, kind, status, says, cause } = await asked(carrier, sample);
    // A refusal of this network, by its status or in words, proves nothing about the form.
    if (kind === 'challenge' || kind === 'rate_limited' || status === 403 || status === 429) {
      return context.skip(`${carrier} refused this network (${says}): its form remains unverified`);
    }
    if (sample.expired && answer === sample.expired) {
      return context.skip(`${carrier} no longer shows ${sample.number}: give its case a newer public parcel`);
    }
    // The canary tells a site that is down from a form that changed by the lookup's own error, the cause here.
    if (answer !== sample.answer || (sample.says && !sample.says.test(says))) {
      throw new Error(`${carrier} answered "${answer}", not "${sample.answer}"`, { cause });
    }
  });
});
