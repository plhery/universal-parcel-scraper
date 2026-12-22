import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * A wording's key: lower case, single spaces, no accents, no text in
 * brackets and no closing full stop. The tracker writes some wordings with
 * and some without accents, and puts a centre or a branch in brackets.
 */
function key(wording: string): string {
  return normalizeStatusWording(wording.replace(/\([^()]*\)/g, ' ').normalize('NFD').replace(/\p{M}/gu, ''))
    .replace(/\s+([,.])/g, '$1').replace(/[\s.]+$/, '');
}

/**
 * OCASA's own words, in the languages its tracker answers in: the sentence
 * under an event, then the heading over it. A booking for pickup or a parcel
 * the sender confirmed is registered, and the pickup accepts it; distribution
 * centres and branches are transit. An address the driver could not find, a
 * recipient who was out and a delivery something outside OCASA prevented are
 * failed attempts, after which the driver comes back. A shipment OCASA closed
 * without delivery, telling the buyer to ask the shop, is an exception, and so
 * is the return that follows. The heading "En distribución" covers both the
 * pickup and a departure from a centre, so it is transit without a better word.
 */
const WORDINGS: ReadonlyMap<string, Stage> = new Map([
  // Sentences.
  ['el envio ya esta confirmado para que lo retiremos por el domicilio del remitente', 'registered'],
  ['el envio esta confirmado para iniciar el proceso de distribucion', 'registered'],
  ['pickup order received', 'registered'],
  ['hoy estamos pasando a retirar el envio por el domicilio de origen', 'registered'],
  ['pasamos a buscar el envio por el domicilio del remitente y lo estamos llevando a nuestra planta para iniciar el proceso de entrega', 'accepted'],
  ['shipment has been picked up. the shipment is in transit to ocasa distribution center', 'accepted'],
  ['el envio ha llegado al centro de ocasa y sera enviado a la sucursal responsable de la distribucion', 'in_transit'],
  ['the shipment has arrived at the ocasa hub', 'in_transit'],
  ['el envio fue recibido en nuestra planta, y esta siendo preparado para enviarlo al domicilio de destino', 'in_transit'],
  ['el envio ha llegado al centro de distribucion ocasa', 'in_transit'],
  ['el envio ha llegado al centro de distribucion ocasa responsable de la entrega final', 'in_transit'],
  ['el pedido llego al centro de distribucion ocasa, responsable de la entrega a destino', 'in_transit'],
  ['el envio ha salido del centro de distribucion de ocasa', 'in_transit'],
  ['envio ha sido despachado desde el centro de distribucion de ocasa', 'in_transit'],
  ['el envio esta en camino para ser recibido por la sucursal final de destino y llevarlo al domicilio de destino', 'in_transit'],
  ['hoy estamos pasando a entregar el envio por el domicilio de destino', 'out_for_delivery'],
  ['hoy estamos pasando a entregar el envio por el domicilio de destino en el rango horario de 9 a 18 horas', 'out_for_delivery'],
  ['pasamos por el domicilio de destino y no te encontramos', 'failed_attempt'],
  ['pasamos por el domicilio de destino y no te encontramos. regresaremos nuevamente a visitarte dentro de las proximas 72 horas habiles', 'failed_attempt'],
  ['nobody answer at the destination address', 'failed_attempt'],
  ['nobody answer at the destination address regresaremos nuevamente a visitarte dentro de las proximas 72 horas habiles', 'failed_attempt'],
  ['tuvimos un inconveniente ajeno a ocasa que impidio la entrega. regresaremos nuevamente a visitarte dentro de las proximas 72 horas habiles', 'failed_attempt'],
  ['no se pudo encontrar el domicilio', 'failed_attempt'],
  ['intentamos ubicar el domicilio de destino para hacer la entrega y nos ha sido imposible', 'failed_attempt'],
  ['intentamos ubicar el domicilio de destino para hacer la entrega del envio y nos ha sido imposible', 'failed_attempt'],
  ['entregamos el envio. gracias por utilizar el servicio de ocasa para tus entregas', 'delivered'],
  ['shipment has been delivered. thank you for choosing ocasa', 'delivered'],
  ['te informo que el proceso de envio ha finalizado. por favor contactate con la marca por la cual realizaste la compra para obtener mayor informacion', 'exception'],
  ['el envio ingreso a nuestra planta para iniciar el proceso de devolucion', 'exception'],
  ['el envio esta en proceso de devolucion al remitente', 'exception'],
  // Headings.
  ['confirmado', 'registered'],
  ['order confirmed', 'registered'],
  ['hoy retiramos', 'registered'],
  ['en distribucion', 'in_transit'],
  ['pedido en centro', 'in_transit'],
  ['on distribution center', 'in_transit'],
  ['despachado a sucursal', 'in_transit'],
  ['hoy llegamos', 'out_for_delivery'],
  ['we arrive today', 'out_for_delivery'],
  ['entrega no efectuada', 'failed_attempt'],
  ['entrega no efectuada regresaremos nuevamente a visitarte dentro de las proximas 72 horas habiles', 'failed_attempt'],
  ['undelivered', 'failed_attempt'],
  ['undelivered regresaremos nuevamente a visitarte dentro de las proximas 72 horas habiles', 'failed_attempt'],
  ['reprogramado', 'failed_attempt'],
  ['visita sin exito', 'failed_attempt'],
  ['entregado', 'delivered'],
  ['delivered', 'delivered'],
  ['en devolucion', 'exception'],
]);

/** The wordings that send the parcel back to its sender. */
const RETURNS: ReadonlySet<string> = new Set([
  'el envio ingreso a nuestra planta para iniciar el proceso de devolucion',
  'el envio esta en proceso de devolucion al remitente',
  'en devolucion',
]);

/**
 * The state codes of an event, with the name the tracker's page gives each and
 * the stage the code has by itself. "Visita realizada" is any visit: its
 * motive says how it ended.
 */
const STATES: ReadonlyMap<string, { readonly name: string; readonly stage?: Stage }> = new Map([
  ['PUS', { name: 'Pedido registrado', stage: 'registered' }],
  ['PUC', { name: 'Pedido del cliente', stage: 'registered' }],
  ['PUR', { name: 'Pedido asignado a transporte', stage: 'registered' }],
  ['PUP', { name: 'Retirado por OCASA', stage: 'accepted' }],
  ['POP', { name: 'Retirado por OCASA', stage: 'accepted' }],
  ['PRO', { name: 'Pedido recolectado', stage: 'accepted' }],
  ['RAO', { name: 'Recibido en centro OCASA', stage: 'in_transit' }],
  ['HF1', { name: 'Pedido en OCASA', stage: 'in_transit' }],
  ['STD', { name: 'Despachado a sucursal', stage: 'in_transit' }],
  ['STDA', { name: 'Despachado a agente', stage: 'in_transit' }],
  ['ST2', { name: 'Arribado a sucursal', stage: 'in_transit' }],
  ['STD2', { name: 'Arribado a sucursal', stage: 'in_transit' }],
  ['HFD', { name: 'Pendiente de distribución', stage: 'in_transit' }],
  ['HDC', { name: 'Pendiente de distribución en contenedor', stage: 'in_transit' }],
  ['ODP', { name: 'En distribución — salió a entregar', stage: 'out_for_delivery' }],
  ['POD', { name: 'Visita realizada' }],
  ['WFN', { name: 'En espera de novedades' }],
  ['END', { name: 'Envío finalizado' }],
]);
/** How a visit ended, by its motive. */
const VISITS: ReadonlyMap<string, Stage> = new Map([['POD/Z4', 'delivered'], ['POD/05', 'failed_attempt']]);

/** A visit is read with its motive, any other state without. */
const codeKey = (code: string): string => (code.startsWith('POD/') ? code : code.split('/')[0]!);

/** The name the tracker's page gives a state, or the code it does not name. */
export function ocasaStateName(state: string): string {
  return STATES.get(state)?.name ?? state;
}

/** The stage the map gives a sentence or a heading, if it knows it. */
export function ocasaMappedStage(wording: string): Stage | undefined {
  return WORDINGS.get(key(wording));
}

/** The stage of a state and its motive, as `POD/Z4`, if they have one by themselves. */
function codeStage(code: string | null): Stage | undefined {
  return code === null ? undefined : VISITS.get(codeKey(code)) ?? STATES.get(codeKey(code))?.stage;
}

/** Whether an event says the parcel goes back to its sender. */
export function ocasaSendsBack(sentence: string, heading: string): boolean {
  return RETURNS.has(key(sentence)) || RETURNS.has(key(heading));
}

/**
 * An event's stage: from the map by its sentence, its code, then its heading;
 * else by the shared wording rules on the sentence, then on the heading; else
 * nothing.
 */
export function ocasaStage(sentence: string, heading: string, code: string | null = null): ClassifiedWording | null {
  const mapped = ocasaMappedStage(sentence) ?? codeStage(code) ?? ocasaMappedStage(heading);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  for (const wording of [sentence, heading]) {
    const worded = wording ? classifyWording(wording, 'in_transit') : null;
    if (worded && worded.source !== 'none') return worded;
  }
  return null;
}

export const statusMap: CarrierStatusMap = {
  codeKey,
  stage: (code, wording) => ocasaMappedStage(wording) ?? codeStage(code),
  gaps: [
    { code: 'END', note: 'Closes a shipment however it ended: the scan before it says how, and keeps its stage.' },
    { code: 'WFN', note: 'The shipment waits for news: it keeps the stage it had.' },
  ],
};
