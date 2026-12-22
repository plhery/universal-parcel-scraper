/**
 * Geis PL's tracker. geis.pl runs the Geis Group's site, whose English page `en/detail-of-cargo` takes the number
 * as `packNumber` and renders the consignment's history on the server, in the layout the Czech and Slovak sites
 * use: a heading naming the number, then rows of date, time, country, place and a status number with its words.
 * An unknown number gets a heading that says it was not found, naming it. The Czech parser reads both.
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { parseGeis } from '../geis/parser.js';

export const PROVIDER = 'Geis PL';
// Geis Group consignments are thirteen digits, but Geis PL publishes no layout of its own and its tracker takes
// any text: 6 to 30 letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/;

/** A Geis PL number, upper case and without spaces, dots or hyphens. */
export function normalizeGeisPlNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 30 letters and digits`);
  return number;
}

/** The English tracking page for one number, read as the Geis Group's other sites are, with who took delivery. */
export function parseGeisPl(html: string, raw: string): CarrierResult {
  return parseGeis(html, normalizeGeisPlNumber(raw));
}
