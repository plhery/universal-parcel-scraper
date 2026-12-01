import { factsAdapter, type FactsSite } from '../moran-transportation/facts.js';

/** No PRO number of the carrier's is public, so the shape is the platform's: letters and digits with a digit. */
export const site: FactsSite = { provider: 'best-yet-express', code: 'btyt', number: /^(?=[A-Z]*\d)[A-Z0-9]{4,15}$/ };

export const adapter = factsAdapter(site);
