import { statusWordings } from '../../core/status/english.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { statusMap as dpd } from '../dpd/status.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = statusWordings(statuses.entries.filter(entry => !('code' in entry)));

/**
 * Jadlog's tracker words in Portuguese the milestones of Geopost's guest API it shows, at the same minute or
 * near it. The guest API's answer takes that wording under DPD's code, in place of DPD's English label, so a
 * history reads the same whichever source answered. "Parcel handed to DPD" is Jadlog taking the parcel in,
 * at the drop-off point's minute or later. The order's creation and the round have no row in the tracker.
 */
export const TRACKER_WORDINGS: Readonly<Record<string, string>> = {
  PARCEL_HANDED: 'Seu produto já está com a Jadlog.',
  IN_TRANSIT: 'Seu produto está em transferência interna para Jadlog destino.',
  AT_DELIVERY_CENTER: 'Seu produto está a caminho do seu endereço.',
  DELIVERED: 'Produto entregue com sucesso.',
};

/**
 * Geopost's guest API answers under DPD's codes, which DPD's map stages. A scan without a code, from Jadlog's
 * own tracker or as providers relay it, reads Jadlog's Portuguese wording, and so does a code DPD's map
 * leaves unmapped under that wording. Under DPD's English label such a code stays unmapped.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? dpd.stage(code, wording) : undefined) ?? WORDINGS.stage(normalizeStatusWording(wording)),
  gaps: dpd.gaps.filter(gap => gap.code !== undefined),
};
