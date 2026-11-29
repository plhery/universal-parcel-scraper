import { ginfoAdapter, ginfoLookupUrl, GinfoTracker } from '../hgd/ginfo.js';
import { STONEWZEALAND, STONEWZEALAND_API } from './parser.js';

export { STONEWZEALAND_API, STONEWZEALAND_SITE } from './parser.js';

/** The record the tracking server gives for one number. */
export function stonewzealandLookupUrl(number: string): string {
  return ginfoLookupUrl(STONEWZEALAND_API, number);
}

export class StonewzealandTracker extends GinfoTracker {
  constructor(options: ConstructorParameters<typeof GinfoTracker>[1] = {}) { super(STONEWZEALAND, options); }
}

export const adapter = ginfoAdapter(STONEWZEALAND);
