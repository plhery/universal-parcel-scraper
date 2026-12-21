import type { ClassifiedWording, Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

const WORDINGS: ReadonlyMap<string, Stage> = new Map(([
  ['OBJETO CRIADO', 'registered'],
  ['ETIQUETA EMITIDA', 'registered'],
  // Released for the collection, which comes days later: the sender still has the parcel.
  ['LIBERADO PARA COLETA', 'registered'],
  ['OBJETO POSTADO', 'accepted'],
  // Correios's posting after the unit's cut-off time (its PO/09), read as its posting is.
  ['OBJETO POSTADO APÓS O HORÁRIO LIMITE DA UNIDADE', 'accepted'],
  ['OBJETO EM TRANSFERÊNCIA', 'in_transit'],
  // Correios's route correction for a missorted item it forwards again (its FC/03), between transfers.
  ['OBJETO EM CORREÇÃO DE ROTA', 'in_transit'],
  ['OBJETO SAIU PARA ENTREGA AO DESTINATÁRIO', 'out_for_delivery'],
  ['OBJETO ENTREGUE AO DESTINATÁRIO', 'delivered'],
  // Correios's wording for a round where nobody at the address knew the recipient, as Correios reads it.
  ['OBJETO NÃO ENTREGUE - CLIENTE DESCONHECIDO NO LOCAL', 'failed_attempt'],
  // The same steps where the tracker names its scans: the collection from the sender, the
  // network's receipt and dispatch scans, the round's departure and the recipient's signature.
  ['COLETA DE ENCOMENDA', 'accepted'],
  // The parcel taken to a distribution centre before the posting is recorded: the first scan with the parcel in hand.
  ['TRANSFERIDO PARA CENTRO DE DISTRIBUIÇÃO', 'accepted'],
  ['ENTRADA NO CENTRO DE DISTRIBUIÇÃO', 'in_transit'],
  ['ENCAMINHADO PARA O OPERADOR LOGÍSTICO', 'in_transit'],
  ['BIPE DE EXPEDIÇÃO', 'in_transit'],
  ['BIPE DE RECEBIMENTO', 'in_transit'],
  ['BIPE DE SAÍDA PARA ENTREGA', 'out_for_delivery'],
  ['ASSINATURA DE ENCOMENDA', 'delivered'],
  // The logistics operator's own scans after the hand-over: the parcel measured and checked, each transfer between its
  // bases started and finished, its collection from the last base for the delivery, then the delivery.
  ['VOLUMETRIZADO', 'in_transit'],
  ['CONFERIDO', 'in_transit'],
  ['TRANSFERÊNCIA INICIADA', 'in_transit'],
  ['TRANSFERÊNCIA FINALIZADA', 'in_transit'],
  ['RETIRADO', 'in_transit'],
  // A round the operator's courier brought back without an attempt: the delivery hindered, its problem scan, then the
  // parcel back at the base without an attempt and waiting to go out again, which the next collection does.
  ['ENTREGA PREJUDICADA', 'exception'],
  ['RETORNADO SEM TENTATIVA', 'in_transit'],
  ['AGUARDANDO REENVIO', 'in_transit'],
  ['ENTREGUE', 'delivered'],
  ['Objeto recebido na unidade de distribuição', 'in_transit'],
] as const).map(([wording, stage]) => [normalizeStatusWording(wording), stage]));

// The parcel's data sent to the logistics operator at the hand-over, in the same minute: it moves nothing.
const INTEGRATION_NOTE = "The parcel's data sent to the logistics operator at the hand-over: it moves nothing, so the parcel keeps the stage of the scan before it.";
const GAPS = ['INTEGRAÇÃO INICIADA', 'ARQUIVO INTEGRADO'].map((wording) => ({ wording: normalizeStatusWording(wording), note: INTEGRATION_NOTE }));

export function onlogExpressMappedStage(wording: string): Stage | undefined {
  return WORDINGS.get(normalizeStatusWording(wording));
}

/** Unknown native wording stays visible without a guessed stage. */
export function onlogExpressStage(wording: string): ClassifiedWording | null {
  const stage = onlogExpressMappedStage(wording);
  return stage ? { stage, source: 'carrier_map' } : null;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => code ? undefined : onlogExpressMappedStage(wording),
  gaps: GAPS,
  wholeWording: true,
};
