import { LOGITUDE_MAX_BYTES, logitudeReader, type LogitudeTenant } from './logitude.js';
import { normalizeOrianNumber, orianSearchKey } from './number.js';
import { orianRepeatedMilestones, orianStage } from './status.js';

export { normalizeOrianNumber, orianSearchKey } from './number.js';

export const CARRIER = 'orian';
export const PROVIDER = 'Orian';
export const ORIAN_MAX_BYTES = LOGITUDE_MAX_BYTES;

/** The service behind Orian's e-commerce tracker page. */
export const ORIAN_API = 'https://tracking-ecom.orian.com/api/CargoTrackingSearch';

/** Orian's e-commerce tenant, which its branding bootstrap resolves to 126. */
export const ORIAN: LogitudeTenant = {
  carrier: CARRIER, provider: PROVIDER, api: ORIAN_API, tenant: '126',
  normalize: normalizeOrianNumber, searchKey: orianSearchKey, stage: orianStage,
  repeats: orianRepeatedMilestones,
  customerSends: true,
};

const reader = logitudeReader(ORIAN);

/**
 * The reply of `GetShipments` for a house number: the shipments the search
 * lists, by house and customer references together. Returns the key of the
 * one shipment that carries the whole number. An empty list without a CAPTCHA
 * is the tracker's not found; a CAPTCHA is a challenge; only other shipments,
 * or several, prove nothing.
 */
export const parseOrianSearch = (body: string, raw: string): string => reader.parseSearch(body, raw);

/**
 * The reply of `GetShipment` for the key the search gave: the shipment's
 * milestones, the events listed beside them and the shipment itself, on
 * Orian's wall clocks.
 */
export const parseOrianShipment = (body: string, raw: string) => reader.parseShipment(body, raw);
