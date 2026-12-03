import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { iplusStatusMap } from '../domex-do/iplusStatus.js';

// The wordings Aeropaq's own tracking script shows, over the iPlus progress bar's milestones.
export const statusMap = iplusStatusMap([
  ['Recibido Miami', 'accepted'],
  ['Empacado', 'in_transit'],
  ['Embarcado', 'in_transit'],
  ['Liberado de Aduanas', 'in_transit'],
  ['Liberado', 'in_transit'],
  ['En Distribución', 'in_transit'],
], ['Facturado', 'Pago Confirmado'].map(wording => ({
  wording: normalizeStatusWording(wording),
  note: 'The tracker records billing and payment separately from parcel movement.',
})));
