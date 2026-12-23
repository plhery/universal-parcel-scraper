import { describe, expect, it } from 'vitest';
import type { CarrierResult } from '../../core/result/index.js';
import { HermesTracker } from './adapter.js';
import corpus from './numbers.json' with { type: 'json' };

// Public reports myhes.de returned an order for. An order that has aged out of
// the lookup reads as one it shows nothing for, as a number it does not take does.
const confirmed = (corpus.records as { number: string; quarantine?: boolean; context?: { assessment?: string } }[])
  .filter(record => record.context?.assessment === 'confirmed' && !record.quarantine).map(record => record.number);

describe('Hermes live anonymous tracking', () => {
  it('still returns a confirmed public delivered order', async () => {
    expect(confirmed.length).toBeGreaterThan(0);
    const orders: CarrierResult[] = [];
    for (const number of confirmed) {
      const result = await new HermesTracker().fetch(number).catch((error: unknown) => {
        const { kind, reason } = error as { kind?: string; reason?: string };
        expect(kind === 'not_found' || reason === 'portal_not_found').toBe(true);
        return null;
      });
      if (result) orders.push(result);
    }
    // When every record has aged out, add a fresher public report to numbers.json.
    // Some samples are parcels sent back or cancelled.
    const delivered = orders.filter(({ status }) => status === 'delivered');
    expect(delivered.length).toBeGreaterThan(0);
    for (const result of delivered) expect(result.last_status_text).toMatch(/zugestellt|geliefert/i);
  });

  it('maps the official empty-order response for a wrong number to a clean 404', async () => {
    await expect(new HermesTracker().fetch('12345678')).rejects.toMatchObject({
      name: 'NotFoundError',
      status: 404,
      message: 'Hermes could not locate the shipment',
    });
  });
});
