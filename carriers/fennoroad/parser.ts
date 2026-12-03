/**
 * FennoRoad's tracker: its tenant `froad` of KuljetusVelho's track and trace (`kuljetusvelho.ts`), searched by
 * waybill number.
 */
import { InvalidInputError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { parseKuljetusvelhoReply, type KuljetusvelhoTenant } from './kuljetusvelho.js';
import { fennoroadStage, statusMap } from './status.js';

export const PROVIDER = 'FennoRoad';
// FennoRoad publishes no layout: 5 to 40 letters, digits and hyphens, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;

export const FENNOROAD: KuljetusvelhoTenant = { env: 'froad', provider: PROVIDER, statusMap, stage: fennoroadStage };

/** A FennoRoad waybill number, upper case and without spaces. */
export function normalizeFennoroadNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

export function parseFennoroadReply(html: string, raw: string): CarrierResult {
  return parseKuljetusvelhoReply(FENNOROAD, html, normalizeFennoroadNumber(raw));
}
