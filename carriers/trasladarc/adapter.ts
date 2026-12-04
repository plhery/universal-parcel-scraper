import { gelotraAdapter, type GelotraTenant } from '../redecarga/gelotra.js';

/** Trasladarc's host on Gelotra, whose guest tracker shows its logo. */
export const TENANT: GelotraTenant = {
  carrier: 'trasladarc', provider: 'Trasladarc', host: 'trasladarc.gelotra.com', brand: 'TRASLADARC SAS',
};

export const adapter = gelotraAdapter(TENANT);
