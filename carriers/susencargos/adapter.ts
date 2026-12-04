import { gelotraAdapter, type GelotraTenant } from '../redecarga/gelotra.js';

/** Susencargos's host on Gelotra, whose guest tracker shows its logo. */
export const TENANT: GelotraTenant = {
  carrier: 'susencargos', provider: 'Susencargos', host: 'susencargos.gelotra.com', brand: 'SUSENCARGOS LOGISTICA S.A.S.',
};

export const adapter = gelotraAdapter(TENANT);
