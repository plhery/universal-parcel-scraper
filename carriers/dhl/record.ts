import { CARRIER_DEFINITIONS } from '../../core/catalog/definitions.js';
import { hasGs1CheckDigit } from '../../core/detection/numericChecksums.js';
import { ruleFits } from '../../core/detection/rules.js';
import { InputRequiredError, InvalidInputError, RateLimitedError, SchemaError } from '../../core/errors/index.js';
import { clean as cleanText } from '../../core/transport/index.js';
import { isRecord, type JsonObject } from '../../core/types.js';

export const PROVIDER = 'DHL';

/**
 * DHL status wording occasionally carries markup. Tags are dropped without a
 * separator, as this adapter has always done, before the shared cleaner
 * collapses whitespace and caps the length.
 */
export function clean(value: unknown, limit = 500): string {
  return typeof value === 'string' ? cleanText(value.replace(/<[^>]*>/g, ''), limit) : '';
}

/**
 * An SSCC typed without its `00` application identifier, under the GS1 company prefixes the
 * catalog gives DHL Paket for the whole SSCC. It is the same SSCC, so DHL is asked for the whole
 * one and its answer is bound to it. A prefix the catalog leaves to another company, such as a
 * wholesaler's, is asked as typed.
 */
const BARE_SSCC = /^34043\d{13}$/;
const dhlSscc = (value: string): boolean => BARE_SSCC.test(value) && hasGs1CheckDigit(value)
  && CARRIER_DEFINITIONS.dhl.detectionRules.some((rule) => ruleFits(rule, `00${value}`, `00${value}`));

export function normalizeDHLTrackingNumber(raw: string): string {
  const value = raw.toUpperCase().replace(/[\s.-]/g, '');
  if (!/^[A-Z0-9]{5,40}$/.test(value)) throw new InvalidInputError(PROVIDER, 'DHL tracking number is invalid');
  return dhlSscc(value) ? `00${value}` : value;
}

/** The one shipment DHL returned for the requested number. */
export function matchingShipment(payload: unknown, trackingNumber: string): JsonObject {
  const requested = normalizeDHLTrackingNumber(trackingNumber);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, 'DHL returned an invalid tracking response');
  if (payload.rateLimited === true || payload.isRateLimited === true) throw new RateLimitedError(PROVIDER);
  if (!Array.isArray(payload.sendungen)) throw new SchemaError(PROVIDER, 'DHL returned an invalid tracking response');
  if (payload.sendungen.length === 0) throw new SchemaError(PROVIDER, 'DHL returned an empty tracking response');
  const matches = payload.sendungen.filter(isRecord).filter((shipment) => {
    const info = isRecord(shipment.sendungsinfo) ? shipment.sendungsinfo : {};
    const details = isRecord(shipment.sendungsdetails) ? shipment.sendungsdetails : {};
    const numbers = isRecord(details.sendungsnummern) ? details.sendungsnummern : {};
    return [shipment.id, info.gesuchteSendungsnummer, numbers.sendungsnummer]
      .some((value) => clean(value, 64).toUpperCase() === requested);
  });
  if (matches.length !== 1) throw new SchemaError(PROVIDER, 'DHL did not return one matching shipment');
  return matches[0]!;
}

/**
 * DHL holds several shipments under the number and shows this one for its recipient's postcode.
 * Its page then sends the postcode with the record's `international` flag. Not when the record
 * names no shipment, or asks for the sender's postcode or the shipping date instead.
 */
export function recipientPostcodeAsked(payload: unknown, trackingNumber: string): { international: boolean } | null {
  const shipment = matchingShipment(payload, trackingNumber);
  const details = isRecord(shipment.sendungsdetails) ? shipment.sendungsdetails : {};
  const missing = isRecord(shipment.sendungNichtGefunden) ? shipment.sendungNichtGefunden : {};
  if (shipment.plzBenoetigt !== true || shipment.versandDatumBenoetigt === true || details.isShipperPlz === true
    || Object.values(missing).some((flag) => flag === true)) return null;
  return { international: details.international === true };
}

/** DHL holds the parcel, but not for the postcode given: the owner has to correct it. */
export function postcodeMismatch(retryAfterMs?: number): InputRequiredError {
  return new InputRequiredError(PROVIDER, 'the delivery postcode', 'DHL has the parcel, but not for this postcode', {
    reason: 'postcode_mismatch', ...(retryAfterMs !== undefined && retryAfterMs > 0 ? { retryAfterMs } : {}),
  });
}

/**
 * DHL refuses a postcode with its "Your input was incorrect" message ("Ihre Eingabe war fehlerhaft."), and after
 * repeated ones with the time it accepts another. Other refusals stay HTTP errors.
 */
export function refusedPostcode(value: unknown): InputRequiredError | null {
  if (!isRecord(value)) return null;
  if (typeof value.blockTime === 'number') return postcodeMismatch(value.blockTime - Date.now());
  return /\bincorrect\b|\bfehlerhaft\b/i.test(clean(value.error)) ? postcodeMismatch() : null;
}
