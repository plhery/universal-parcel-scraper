import { icargoNeoAdapter, type IcargoNeoPortal } from '../china-airlines-cargo/icargoNeo.js';
import { activityStage, activityWording } from './status.js';

export const VIRGIN_AUSTRALIA: IcargoNeoPortal = {
  provider: 'virgin-australia-cargo', name: 'Virgin Australia Cargo', prefix: '795', origin: 'https://va-icargo-nextgen.ibsplc.aero',
  activityStage, activityWording,
};

// No recognition: every airline's waybills share the format, so no detection rule offers Virgin Australia Cargo.
export const adapter = icargoNeoAdapter(VIRGIN_AUSTRALIA);
