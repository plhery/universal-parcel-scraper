import type { AdapterFactory } from '../../core/adapter/index.js';
import { FreightAeroTracker, type FreightAeroAirline } from '../biman-bangladesh/freightAero.js';

/** TAROM's cargo, RO, whose air waybills start with 281. */
export const TAROM: FreightAeroAirline = { provider: 'tarom-cargo', name: 'TAROM', code: 'RO', prefix: '281' };

// No recognition: every airline's waybills share the format, so no detection rule offers TAROM Cargo.
export const adapter: AdapterFactory = environment => {
  const tracker = new FreightAeroTracker(environment, TAROM);
  return { id: TAROM.provider, steps: ['trawl'], recordsSteps: true, track: (input, context) => tracker.fetch(input.number, context) };
};
