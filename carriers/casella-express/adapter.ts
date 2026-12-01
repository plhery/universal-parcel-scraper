import { blackhaulStage } from '../blackhaul/status.js';
import { transvirtualAdapter, type TransvirtualPortal } from '../vt-freight-express/transvirtual.js';

/** Casella Express's portal on Transvirtual, served at `/Track/31418/{number}` under Casella Express's logo. */
export const PORTAL: TransvirtualPortal = {
  carrier: 'casella-express', provider: 'Casella Express', code: '31418', tracker: 'https://portal.transvirtual.com/Track/31418/', stage: blackhaulStage,
};

// No recognition: the tracker's answer for a number it has no consignment for is inconclusive, and
// no public number shows Casella Express's consignment shape.
export const adapter = transvirtualAdapter(PORTAL);
