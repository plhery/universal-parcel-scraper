import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * Whether an operation starts the way back to the sender: "returned to the sender" at a branch, without a name. The
 * scans of any other move follow it, then the row that names who took the parcel, which is the return.
 */
export const startsReturn = (wording: string): boolean => normalizeStatusWording(wording) === 'върната на изпращача';

// The adapter uses this map when it reads its own history.
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => {
    const text = normalizeStatusWording(wording);
    if (startsReturn(text)) return 'exception';
    if (/^върната на изпращача\s*-/.test(text)) return 'returned';
    // The delivery is written twice in the same second, once with the name of whoever took it.
    if (/^доставена(?:$|\s*-)/.test(text)) return 'delivered';
    if (text === 'предадена на куриер за доставка') return 'out_for_delivery';
    if (text === 'постъпила в офис') return 'in_transit';
    return undefined;
  },
  gaps: [{ wording: 'невъведен', note: 'An operation the carrier labels as not entered. The scan describes no movement.' }],
};
