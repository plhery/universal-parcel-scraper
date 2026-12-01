import { pegasusAdapter, PegasusTracker, type PegasusOptions } from './pegasus.js';
import { TAS_TENANT } from './parser.js';

export { normalizeTasNumber, parseTas } from './parser.js';

/** TAS Courier's voucher search: its page opens a session, then the list it loads is read in it. */
export class TasCourierTracker extends PegasusTracker {
  constructor(options: PegasusOptions = {}) {
    super(TAS_TENANT, options);
  }
}

// No recognition: no detection rule offers TAS Courier for a number, so preflight never asks it.
export const adapter = pegasusAdapter(TAS_TENANT);
