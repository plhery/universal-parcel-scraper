import { blackhaulStage } from '../blackhaul/status.js';
import { transvirtualAdapter, type TransvirtualPortal } from '../vt-freight-express/transvirtual.js';

/** DXT's portal on Transvirtual, served at `/Track/10654/{number}` under DXT's logo. */
export const PORTAL: TransvirtualPortal = {
  carrier: 'doble-express-transport', provider: 'DXT', code: '10654', tracker: 'https://portal.transvirtual.com/Track/10654/', stage: blackhaulStage,
};

// No recognition: the tracker's answer for a number it has no consignment for is inconclusive, and
// no public number shows DXT's consignment shape.
export const adapter = transvirtualAdapter(PORTAL);
