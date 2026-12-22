import { accepted, recognizeFromLookup, type AdapterFactory } from '../../core/adapter/index.js';
import { icargoNeoAdapter, normalizeIcargoNeoWaybill, type IcargoNeoPortal } from '../china-airlines-cargo/icargoNeo.js';
import { activityStage, activityWording } from './status.js';

/** Air India's iCargo Neo portal; its activity codes are read as SriLankan Cargo's, whose portal is the same product. */
export const AIR_INDIA: IcargoNeoPortal = {
  provider: 'air-india-cargo', name: 'Air India Cargo', prefix: '098', origin: 'https://aicargoportal.airindia.com',
  activityStage, activityWording,
};

export const adapter: AdapterFactory = (environment) => {
  const portal = icargoNeoAdapter(AIR_INDIA)(environment);
  return {
    ...portal,
    recognize: (number, context) => recognizeFromLookup(() => portal.track({ number }, context), () => accepted(() => normalizeIcargoNeoWaybill(number, AIR_INDIA))),
  };
};
