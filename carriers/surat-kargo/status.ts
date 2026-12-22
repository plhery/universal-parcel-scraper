import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

// Keyed by the normalised form of the wording as the tracker writes it: the capital İ of "İndirildi" keeps its dot in lower case.
const WORDINGS: ReadonlyMap<string, Stage> = new Map(([
  ['Evrak Oluşturuldu', 'registered'], ['Kargo Araca Yüklendi', 'in_transit'],
  ['Kargo Araçtan İndirildi', 'in_transit'], ['Kurye Dağıtıma Çıktı', 'out_for_delivery'], ['Teslim Edildi', 'delivered'],
] as const).map(([wording, stage]) => [normalizeStatusWording(wording), stage]));

export function suratKargoStage(wording: string): ClassifiedWording | null {
  const stage = WORDINGS.get(normalizeStatusWording(wording));
  if (stage) return { stage, source: 'carrier_map' };
  const staged = classifyWording(wording, 'in_transit');
  return staged.source === 'none' ? null : staged;
}

export const statusMap: CarrierStatusMap = { stage: (_code, wording) => WORDINGS.get(wording), gaps: [] };
