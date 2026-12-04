import { gelotraAdapter, type GelotraTenant } from '../redecarga/gelotra.js';
import { wordings } from './status.js';

/** Estelar Express's host on Gelotra, whose guest tracker shows its logo. */
export const TENANT: GelotraTenant = {
  carrier: 'estelar-express', provider: 'Estelar Express', host: 'estelarexpress.gelotra.com', brand: 'ESTELAR EXPRESS S.A.S.', wordings,
};

export const adapter = gelotraAdapter(TENANT);
