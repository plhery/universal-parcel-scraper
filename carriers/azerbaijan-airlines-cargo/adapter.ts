import { createChampTrackAdapter } from '../biman-bangladesh/champTrack.js';
import type { FreightAeroAirline } from '../biman-bangladesh/freightAero.js';

/** Azerbaijan Airlines' cargo, J2, whose air waybills start with 771. */
export const AZAL: FreightAeroAirline = { provider: 'azerbaijan-airlines-cargo', name: 'AZAL Cargo', code: 'J2', prefix: '771' };

export const adapter = createChampTrackAdapter(AZAL);
