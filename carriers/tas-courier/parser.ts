import type { CarrierResult } from '../../core/result/index.js';
import {
  isPegasusBlocked, normalizePegasusNumber, parsePegasusList, pegasusQueryNumber, pegasusResultUrl, pegasusSearchUrl, type PegasusTenant,
} from './pegasus.js';
import { statusMap, tasStage } from './status.js';

export const PROVIDER = 'tas-courier';

// "V-3975570": a V and the voucher's digits. The search finds a voucher only under its V.
const NUMBER = /^V(\d{6,10})$/;

/**
 * TAS Courier's voucher search on Pegasus Hermes. Its list names the voucher with its V and a dash,
 * and fills an estimated delivery slot for some vouchers.
 */
export const TAS_TENANT: PegasusTenant = {
  carrier: PROVIDER, provider: 'TAS Courier', origin: 'https://tascourier.gr',
  columns: { voucher: 'Voucher', status: 'Κατάσταση' },
  estimate: { column: 'Εκτιμώμενη ώρα παράδοσης αποστολής', field: 'estimatedDeliverySlot' },
  number: NUMBER, numberHint: 'a V and six to ten digits', query: (number) => `V-${NUMBER.exec(number)![1]}`,
  stage: tasStage, statusMap,
};

/** TAS Courier's Pegasus Hermes voucher search: the page opens the session its result list reads. */
export const TAS_SEARCH = pegasusSearchUrl(TAS_TENANT);
/** The voucher list the search page loads into itself. */
export const TAS_RESULT = pegasusResultUrl(TAS_TENANT);

/** A TAS voucher as `V` and its digits, which the search is asked as `V-` and the digits. */
export function normalizeTasNumber(raw: string): string {
  return normalizePegasusNumber(TAS_TENANT, raw);
}

/** The voucher as the search writes it: `V-3975570`. */
export function tasQueryNumber(number: string): string {
  return pegasusQueryNumber(TAS_TENANT, number);
}

/** A firewall or bot-check page in place of the list. */
export function isTasBlocked(html: string): boolean {
  return isPegasusBlocked(html);
}

/** The list `result.php?r18p01=<voucher>&having=1` gives TAS Courier's voucher search: see `parsePegasusList`. */
export function parseTas(html: string, raw: string): CarrierResult {
  return parsePegasusList(TAS_TENANT, html, raw);
}
