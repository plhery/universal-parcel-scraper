import { createChampTrackAdapter } from './champTrack.js';
import { FreightAeroTracker, type FreightAeroAirline } from './freightAero.js';

/** Biman Bangladesh Airlines' cargo, BG, whose waybills start with 997. */
export const BIMAN: FreightAeroAirline = { provider: 'biman-bangladesh', name: 'Biman', code: 'BG', prefix: '997' };

export const adapter = createChampTrackAdapter(BIMAN, (environment) => {
  if (!environment.trawl) return null;
  const tracker = new FreightAeroTracker(environment, BIMAN);
  return (waybill, signal, remainingMs) => tracker.read(waybill, signal, remainingMs);
});
