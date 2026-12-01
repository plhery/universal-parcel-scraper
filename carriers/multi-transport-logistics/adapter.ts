import { blackhaulStage } from '../blackhaul/status.js';
import { transvirtualAdapter, type TransvirtualPortal } from '../vt-freight-express/transvirtual.js';

/** Multi Transport's portal on Transvirtual, served at `/Track/313217/{number}` under Multi Transport's logo. */
export const PORTAL: TransvirtualPortal = {
  carrier: 'multi-transport-logistics', provider: 'Multi Transport', code: '313217', tracker: 'https://portal.transvirtual.com/Track/313217/', stage: blackhaulStage,
};

// No recognition: the tracker's answer for a number it has no consignment for is inconclusive, and
// no public number shows Multi Transport's consignment shape.
export const adapter = transvirtualAdapter(PORTAL);
