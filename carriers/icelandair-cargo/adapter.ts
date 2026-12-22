import { createChampTrackAdapter } from '../biman-bangladesh/champTrack.js';
import type { FreightAeroAirline } from '../biman-bangladesh/freightAero.js';

/** Icelandair's cargo, FI, whose air waybills start with 108. */
export const ICELANDAIR: FreightAeroAirline = { provider: 'icelandair-cargo', name: 'Icelandair Cargo', code: 'FI', prefix: '108' };

export const adapter = createChampTrackAdapter(ICELANDAIR);
