import { sfcHandoff, sfcWording } from '../sfc/parser.js';
import { itsAdapter, type ItsTenant } from './its.js';
import { isEstimate, statusMap } from './status.js';

/**
 * Jomalls' ITS, on its own host. The company id is the one its start page asks its system for, and without it a parcel
 * the firm holds is answered with an error. A parcel sent on SFC's line carries SFC's rows, whose delivery notice
 * names the courier in the destination country.
 */
export const JOMALLS: ItsTenant = {
  carrier: 'jomalls', provider: 'Jomalls', origin: 'https://express.jomalls.com', companyId: '1509095506715103233',
  number: /^JMWL\d{10}YQ$/, shape: 'JMWL, ten digits and YQ',
  statusMap, ignored: isEstimate,
  partner: (wordings, onward, number) => sfcHandoff(wordings.map((wording) => sfcWording(wording).handover).find(Boolean), onward, number),
};

export const adapter = itsAdapter(JOMALLS);
