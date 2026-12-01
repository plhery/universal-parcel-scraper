import { blackhaulStage } from '../blackhaul/status.js';
import { transvirtualAdapter, type TransvirtualPortal } from '../vt-freight-express/transvirtual.js';

/** SE National's portal on Transvirtual, served at `/Track/79569/{number}` under SE National's logo. */
export const PORTAL: TransvirtualPortal = {
  carrier: 'se-national-transport', provider: 'SE National', code: '79569', tracker: 'https://portal.transvirtual.com/Track/79569/', stage: blackhaulStage,
};

// No recognition: the tracker's answer for a number it has no consignment for is inconclusive, and
// no public number shows SE National's consignment shape.
export const adapter = transvirtualAdapter(PORTAL);
