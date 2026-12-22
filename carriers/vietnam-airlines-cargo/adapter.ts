import { createChampTrackAdapter } from '../biman-bangladesh/champTrack.js';
import type { FreightAeroAirline } from '../biman-bangladesh/freightAero.js';

/** Vietnam Airlines' cargo, VN, whose air waybills start with 738. */
export const VIETNAM_AIRLINES: FreightAeroAirline = { provider: 'vietnam-airlines-cargo', name: 'Vietnam Airlines Cargo', code: 'VN', prefix: '738' };

export const adapter = createChampTrackAdapter(VIETNAM_AIRLINES);
