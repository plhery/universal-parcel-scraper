import { blackhaulStage } from '../blackhaul/status.js';
import { transvirtualAdapter, type TransvirtualPortal } from '../vt-freight-express/transvirtual.js';

/** Code Transport's portal on Transvirtual, served at `/Track/764469/{number}` under Code Transport's logo. */
export const PORTAL: TransvirtualPortal = {
  carrier: 'code-transport', provider: 'Code Transport', code: '764469', tracker: 'https://portal.transvirtual.com/Track/764469/', stage: blackhaulStage,
};

// No recognition: the tracker's answer for a number it has no consignment for is inconclusive, and
// no public number shows Code Transport's consignment shape.
export const adapter = transvirtualAdapter(PORTAL);
