import { gelotraAdapter, type GelotraTenant } from '../redecarga/gelotra.js';

/** Encargo 360's host on Gelotra, whose guest tracker shows its logo. */
export const TENANT: GelotraTenant = {
  carrier: 'encargo-360', provider: 'Encargo 360', host: 'encargo360.gelotra.com', brand: 'ENCARGO 360 S.A.S',
};

export const adapter = gelotraAdapter(TENANT);
