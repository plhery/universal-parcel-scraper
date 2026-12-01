import { blackhaulStage } from '../blackhaul/status.js';
import { transvirtualAdapter, type TransvirtualPortal } from '../vt-freight-express/transvirtual.js';

/** FFTM's portal on Transvirtual, served at `/Track/766545/{number}` under FFTM's logo. */
export const PORTAL: TransvirtualPortal = {
  carrier: 'fftm', provider: 'FFTM', code: '766545', tracker: 'https://portal.transvirtual.com/Track/766545/', stage: blackhaulStage,
};

// No recognition: the tracker's answer for a number it has no consignment for is inconclusive, and
// no public number shows FFTM's consignment shape.
export const adapter = transvirtualAdapter(PORTAL);
