import { blackhaulStage } from '../blackhaul/status.js';
import { transvirtualAdapter, type TransvirtualPortal } from '../vt-freight-express/transvirtual.js';

/**
 * XFM's portal on Transvirtual. Its tracking page embeds Transvirtual's widget with this code;
 * Transvirtual's portal serves the same consignments at `/Track/33351/{number}`, under XFM's logo.
 */
export const PORTAL: TransvirtualPortal = {
  carrier: 'xpress-freight-management', provider: 'XFM', code: '33351', tracker: 'https://portal.transvirtual.com/Track/33351/', stage: blackhaulStage,
};

// No recognition: the tracker's answer for a number it has no consignment for is inconclusive, and
// no public number shows XFM's consignment shape.
export const adapter = transvirtualAdapter(PORTAL);
