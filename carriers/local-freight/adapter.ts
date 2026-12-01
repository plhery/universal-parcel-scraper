import { blackhaulStage } from '../blackhaul/status.js';
import { transvirtualAdapter, type TransvirtualPortal } from '../vt-freight-express/transvirtual.js';

/** Local Freight's portal on Transvirtual, served at `/Track/562313/{number}` under Local Freight's logo. */
export const PORTAL: TransvirtualPortal = {
  carrier: 'local-freight', provider: 'Local Freight', code: '562313', tracker: 'https://portal.transvirtual.com/Track/562313/', stage: blackhaulStage,
};

// No recognition: the tracker's answer for a number it has no consignment for is inconclusive, and
// no public number shows Local Freight's consignment shape.
export const adapter = transvirtualAdapter(PORTAL);
