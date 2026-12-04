import { gelotraAdapter, type GelotraTenant } from '../redecarga/gelotra.js';

/** Transcarga Berlinas's host on Gelotra, whose guest tracker shows its logo. */
export const TENANT: GelotraTenant = {
  carrier: 'transcarga-berlinas', provider: 'Transcarga Berlinas', host: 'transcargaberlinas.gelotra.com', brand: 'TRANSCARGA BERLINAS S.A.S.',
};

export const adapter = gelotraAdapter(TENANT);
