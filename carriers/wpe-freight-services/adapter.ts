import { blackhaulStage } from '../blackhaul/status.js';
import { transvirtualAdapter, type TransvirtualPortal } from '../vt-freight-express/transvirtual.js';

/** WPE's portal on Transvirtual, served at `/Track/67960/{number}` under WPE's logo. */
export const PORTAL: TransvirtualPortal = {
  carrier: 'wpe-freight-services', provider: 'WPE', code: '67960', tracker: 'https://portal.transvirtual.com/Track/67960/', stage: blackhaulStage,
};

// No recognition: the tracker's answer for a number it has no consignment for is inconclusive, and
// no public number shows WPE's consignment shape.
export const adapter = transvirtualAdapter(PORTAL);
