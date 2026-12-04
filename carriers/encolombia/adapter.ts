import { gelotraAdapter, type GelotraTenant } from '../redecarga/gelotra.js';

/** Encolombia's host on Gelotra, whose guest tracker shows its logo. */
export const TENANT: GelotraTenant = {
  carrier: 'encolombia', provider: 'Encolombia', host: 'encolombia.gelotra.com', brand: 'ENVIOS & LOGISTICA DE COLOMBIA GROUP SAS',
};

export const adapter = gelotraAdapter(TENANT);
