import type { AdapterFactory } from '../../core/adapter/index.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { classifyWording, type ClassifiedWording } from '../../core/status/index.js';
import { LogitudeTracker, type LogitudeTenant } from '../orian/logitude.js';

/** The service behind e-Cargo's tracker page. */
export const E_CARGO_API = 'https://tracking.e-cargo.co.il/api/CargoTrackingSearch';

// The tracker finds shipments by house or customer reference, letters and digits.
const REFERENCE = /^[A-Z0-9]{6,40}$/;

/** A reference as the adapter takes it: letters and digits, without spaces. */
export function normalizeECargoNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!REFERENCE.test(number)) throw new InvalidInputError('e-Cargo', 'e-Cargo references are six to forty letters and digits');
  return number;
}

/**
 * No e-Cargo shipment has been seen, so the tenant has no wordings of its own: the shared rules
 * stage the milestones and events they read.
 */
function eCargoStage(_code: string | null, ...wordings: string[]): ClassifiedWording | null {
  const first = wordings.find(Boolean);
  if (!first) return null;
  const worded = classifyWording(first, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** e-Cargo's tenant of the Logitude tracker, which its branding bootstrap resolves to 73. */
export const E_CARGO: LogitudeTenant = {
  carrier: 'e-cargo', provider: 'e-Cargo', api: E_CARGO_API, tenant: '73',
  normalize: normalizeECargoNumber,
  // The page sends the reference in lower case.
  searchKey: (raw) => normalizeECargoNumber(raw).toLowerCase(),
  stage: eCargoStage,
};

export const adapter: AdapterFactory = (environment) => {
  const tracker = new LogitudeTracker(E_CARGO, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'e-cargo', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
