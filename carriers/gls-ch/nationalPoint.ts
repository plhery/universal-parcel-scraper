import type { LookupBudget } from '../../core/adapter/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { GLSSpainTracker } from '../gls-es/adapter.js';
import { GLSItalyTracker } from '../gls-it/adapter.js';
import { glsItalyNationalNumber } from '../gls-it/international.js';

// The most the country's own tracker may take, once the group's answer is in hand.
const TIMEOUT_MS = 8_000;
// Less than this is not worth a request.
const MIN_BUDGET_MS = 1_000;
const PARCEL_NUMBER = /^\d{11}$/;

/** Whether the parcel waits at a point, or was collected from the one it waited at. */
const waited = (result: CarrierResult) => result.current_stage === 'ready_for_pickup'
  || (result.current_stage === 'delivered' && result.events?.some((event) => event.stage === 'ready_for_pickup') === true);

/**
 * The group's reply prints no ParcelShop for a parcel GLS Spain, Portugal or Italy delivers. The
 * country's own tracker, asked for the same parcel number once the parcel waits at one, gives the
 * shop's name and address, and its opening hours when it tells them. Without its answer the result stays as it is.
 */
export async function withNationalPoint(result: CarrierResult, postcode: string, budget: LookupBudget,
  options: { fetcher?: typeof fetch; userAgent?: string; signal?: AbortSignal }): Promise<CarrierResult> {
  const number = result.canonical_tracking_number ?? '';
  const country = result.destination_country;
  if (!waited(result) || result.pickup_point?.includes('\n') || !PARCEL_NUMBER.test(number)
    || (country !== 'ES' && country !== 'PT' && country !== 'IT')) return result;
  const deadline = performance.now() + Math.min(TIMEOUT_MS, budget.remainingMs());
  const remainingMs = () => Math.floor(deadline - performance.now());
  if (remainingMs() < MIN_BUDGET_MS) return result;
  const { fetcher, userAgent } = options;
  const { signal } = budget;
  try {
    let national: CarrierResult | undefined;
    if (country === 'IT') {
      const shipment = await glsItalyNationalNumber(number, { fetcher, userAgent, signal, timeoutMs: remainingMs() });
      if (shipment && remainingMs() >= MIN_BUDGET_MS) {
        national = await new GLSItalyTracker({ fetcher, userAgent }).fetch(shipment, { signal, budgetMs: remainingMs() });
      }
    } else {
      national = await new GLSSpainTracker({ fetcher, userAgent }).fetch(number, postcode, { signal, budgetMs: remainingMs() });
    }
    const point = national?.pickup_point;
    if (!point) return result;
    const hours = result.current_stage === 'ready_for_pickup' ? national?.pickup_hours : undefined;
    return { ...result, pickup_point: point, ...(hours ? { pickup_hours: hours } : {}) };
  } catch {
    options.signal?.throwIfAborted();
    return result;
  }
}
