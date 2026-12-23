import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { cainiaoActionCode } from './status.js';

/**
 * The languages Cainiao's tracker words its standard steps in besides English, as its detail reply
 * gives them for the request's `lang` (`fr-FR`, `de-DE`, `es-ES`, `it-IT`, `pt-BR`). The adapter asks
 * in English, which its map reads, and words each scan for the reader from Cainiao's own sentences in
 * this table, taken from its replies in each language.
 */
export const CAINIAO_LANGUAGES = ['fr', 'de', 'es', 'it', 'pt'] as const;
export type CainiaoLanguage = (typeof CAINIAO_LANGUAGES)[number];
type Language = CainiaoLanguage | 'en';

/** A step's English sentence, by Cainiao's action code, and Cainiao's own sentence for it in each language. */
export interface CainiaoSentence {
  readonly code: string;
  readonly en: string;
  readonly fr?: string;
  readonly de?: string;
  readonly es?: string;
  readonly it?: string;
  readonly pt?: string;
}

/**
 * Cainiao's sentences for its standard steps. A scan is worded only where its English is the step's
 * standard sentence, never where a delivering carrier's own wording stands in for it. The Portuguese is
 * Brazil's: Cainiao's Portuguese for Portugal words the arrival at the linehaul office as an arrival in
 * the destination country. Left in English: the German, Spanish and Portuguese export clearance, which
 * leave the export out or call it an inspection; the Spanish wait for the final delivery office, which
 * reads as a wait for delivery; the Spanish, Italian and Portuguese handover from the linehaul office,
 * which reads as a delivery or as an arrival in the destination country; and the Portuguese steps
 * worded as another step: the arrival at the linehaul office, the departures from a sorting center and
 * from a transit country, the pickup point's arrival and the postal service's acceptance.
 */
export const CAINIAO_SENTENCES: readonly CainiaoSentence[] = [
  {
    code: 'GWMS_ACCEPT',
    en: 'Shipment information received by warehouse electronically',
    fr: "Informations de livraison reçues par l'entrepôt par voie électronique",
    de: 'Sendungsinformationen, die elektronisch vom Lager empfangen wurden',
    es: 'Información de envío recibida electrónicamente por el almacén',
    it: 'Informazioni sulla spedizione ricevute elettronicamente dal magazzino',
    pt: 'Pedido recebido pelo armazém',
  },
  {
    code: 'GWMS_PACKAGE',
    en: 'Package ready for shipping from warehouse',
    fr: "Colis prêt à être expédié par l'entrepôt",
    de: 'Paket versandfertig vom Lager',
    es: 'Paquete listo para enviar por el almacén',
    it: 'Pacco pronto per la spedizione dal magazzino',
    pt: 'Pacote pronto para ser enviado pelo armazém',
  },
  {
    code: 'GWMS_OUTBOUND',
    en: 'Package shipped out from warehouse',
    fr: "Colis expédié de l'entrepôt",
    de: 'Paket aus dem Lager versandt',
    es: 'Paquete enviado desde el almacén',
    it: 'Pacco spedito dal magazzino',
    pt: 'Pacote enviado do armazém',
  },
  {
    code: 'CW_OUTBOUND',
    en: 'Departed from warehouse',
    fr: "A quitté l'entrepôt",
    de: 'Lager wurde verlassen',
    es: 'Ha salido del almacén',
    it: 'Partito dal magazzino',
    pt: 'O pacote saiu do armazém de consolidação',
  },
  {
    code: 'PU_PICKUP_SUCCESS',
    en: 'Received by logistics company',
    fr: 'Reçu par la société de logistique',
    de: 'Vom Logistikunternehmen erhalten',
    es: 'Recibido por la empresa de logística',
    it: 'Ricevuto dalla società di logistica',
    pt: 'Recebido pela transportadora',
  },
  {
    code: 'SC_HO_IN_SUCCESS',
    en: 'Arrived at departure country/region sorting center',
    fr: 'Arrivé au centre de tri du pays/région de départ',
    de: 'Ankunft im Sortierzentrum von Ausgangsland/-region',
    es: 'En el centro de distribución del país/región de salida',
    it: 'Arrivato al centro di smistamento del Paese/regione di partenza',
    pt: 'No centro de triagem do país/região de partida',
  },
  {
    code: 'SC_INBOUND_SUCCESS',
    en: 'Processing at sorting center',
    fr: 'Traitement au centre de tri',
    de: 'Bearbeitung im Sortierzentrum',
    es: 'Procesando en el centro de distribución',
    it: 'In elaborazione presso il centro di smistamento',
    pt: 'Em processamento no centro de triagem',
  },
  {
    code: 'SC_OUTBOUND_SUCCESS',
    en: 'Departed from sorting center',
    fr: 'A quitté le centre de tri',
    de: 'Sortierzentrum wurde verlassen',
    es: 'El paquete ha salido del centro de distribución',
    it: 'Partito dal centro di smistamento',
  },
  {
    code: 'SC_OUTBOUND_FAILURE',
    en: 'Processing delay at sorting center',
    fr: 'Retard de traitement au centre de tri',
    de: 'Verzögerung bei der Bearbeitung im Sortierzentrum',
    es: 'Retraso del procesamiento en el centro de distribución',
    it: 'Ritardo di elaborazione al centro di smistamento',
    pt: 'Atraso de processamento no centro de triagem',
  },
  {
    code: 'SC_HO_OUT_SUCCESS',
    en: 'Departed from departure country/region sorting center',
    fr: 'A quitté le centre de tri du pays/région de départ',
    de: 'Sortierzentrum in Ausgangsland/-region wurde verlassen',
    es: 'El paquete salió del centro de distribución del país/región de salida',
    it: 'Partito dal centro di smistamento del Paese/regione di partenza',
    pt: 'Saiu do centro de triagem do país/região de origem',
  },
  {
    code: 'CC_EX_START',
    en: 'Export customs clearance started',
    fr: "Début du dédouanement d'export",
    de: 'Ausfuhrverzollung hat begonnen',
    it: 'Sdoganamento alla dogana di esportazione avviato',
  },
  {
    code: 'CC_EX_SUCCESS',
    en: 'Export customs clearance complete',
    fr: "Dédouanement d'export terminé",
    it: 'Sdoganamento alla dogana di esportazione completato',
  },
  {
    code: 'LH_HO_IN_SUCCESS',
    en: 'Arrived at departure transport hub',
    fr: 'Arrivé au centre de transport de départ',
    de: 'Ankunft am abgehenden Verkehrsknotenpunkt',
    es: 'El paquete ha llegado al centro de transporte de salida',
    it: "Arrivato all'hub dei trasporti di partenza",
    pt: 'Recebido no centro de transporte de partida',
  },
  {
    code: 'LH_HO_AIRLINE',
    en: 'Leaving from departure country/region',
    fr: 'En partance du pays/région de départ',
    de: 'Ausgangsland/-region wird verlassen',
    es: 'Saliendo del país/región de salida',
    it: 'In partenza dal Paese/regione di partenza',
    pt: 'Saindo do país/região de origem',
  },
  {
    code: 'LH_DEPART',
    en: 'Departed from departure country/region',
    fr: 'A quitté le pays/région de départ',
    de: 'Ausgangsland/-region wurde verlassen',
    es: 'El paquete salió del país/región de salida',
    it: 'Partito dal Paese/regione di partenza',
    pt: 'Saiu do país/região de origem',
  },
  {
    code: 'LH_POST_COLLECTION',
    en: 'Accepted for transportation by postal service',
    fr: 'Accepté par le service postal',
    de: 'Akzeptiert für den Transport per Post',
    es: 'Aceptado para el transporte por servicio postal',
    it: 'Accettato per il trasporto da parte del servizio postale',
  },
  {
    code: 'LH_ARRIVE',
    en: 'Arrived at linehaul office',
    fr: 'Arrivé au bureau de transport',
    de: 'Ankunft im Linienverkehr-Büro',
    es: 'El paquete llegó a la oficina de transporte',
    it: "Arrivato all'ufficio linehaul",
  },
  { code: 'LH_HO_OUT_SUCCESS', en: 'Handed over from linehaul office', fr: 'Remis depuis le bureau de transport', de: 'Übergabe durch das Linienverkehr-Büro' },
  {
    code: 'TD_TRANS_ARRIVE',
    en: 'Arrived in transit country/region',
    fr: 'Arrivé dans le pays/région de transit',
    de: 'Ankunft in Transitland/-region',
    es: 'El paquete llegó al país/región de tránsito',
    it: 'Arrivato nel Paese/regione di transito',
    pt: 'Chegou ao país/região de trânsito',
  },
  {
    code: 'TD_TRANS_ARRIVE_C',
    en: 'Arrived in transit country/region',
    fr: 'Arrivé dans le pays/région de transit',
    de: 'Ankunft in Transitland/-region',
    es: 'El paquete ha llegado al país/región de tránsito',
    it: 'Arrivato nel Paese/regione di transito',
    pt: 'Chegou ao país/região de trânsito',
  },
  {
    code: 'TD_TRANS_DEPART',
    en: 'Departed from transit country/region',
    fr: 'A quitté le pays/région de transit',
    de: 'Transitland/-region wurde verlassen',
    es: 'Saliendo del país/región de tránsito',
    it: 'Partito dal Paese/regione di transito',
  },
  {
    code: 'TD_TRANS_DEPART_C',
    en: 'Departed from transit country/region',
    fr: 'A quitté le pays/région de transit',
    de: 'Transitland/-region wurde verlassen',
    es: 'El paquete ha salido del país/región de tránsito',
    it: 'Partito dal Paese/regione di transito',
    pt: 'Pacote saiu do país/região de trânsito',
  },
  {
    code: 'TD_TRANSWH_OUTBOUND',
    en: 'Leaving transit country/region',
    fr: 'Départ du pays/région de transit',
    de: 'Transitland/-region wurde verlassen',
    es: 'Saliendo del país/región de tránsito',
    it: 'In partenza dal Paese/regione di transito',
    pt: 'Saindo do país/região de trânsito',
  },
  {
    code: 'TD_TRANS_ARRIVE_DCP',
    en: 'Awaiting for transit to final delivery office',
    fr: 'En attente de transit vers le bureau de livraison finale',
    de: 'Warten auf den Transit zur endgültigen Zustellungsstelle',
    it: "In attesa del transito all'ufficio di consegna finale",
    pt: 'Aguardando trânsito para o escritório de entrega final',
  },
  {
    code: 'CC_HO_IN_SUCCESS',
    en: 'Arrived at customs',
    fr: 'Arrivé à la douane',
    de: 'Ankunft beim Zoll',
    es: 'Ha llegado a la aduana',
    it: 'Arrivato alla dogana',
    pt: 'Recebido na alfândega',
  },
  {
    code: 'CC_IM_START',
    en: 'Import customs clearance started',
    fr: "Début du dédouanement d'importation",
    de: 'Einfuhrverzollung hat begonnen',
    es: 'Control de aduana iniciado',
    it: 'Sdoganamento alla dogana di importazione avviato',
    pt: 'Processo de desembaraço aduaneiro iniciado',
  },
  {
    code: 'CC_IM_SUCCESS',
    en: 'Import customs clearance complete',
    fr: "Dédouanement d'importation terminé",
    de: 'Einfuhrverzollung ist abgeschlossen',
    es: 'El paquete ha pasado el control de aduanas',
    it: 'Sdoganamento alla dogana di importazione completato',
    pt: 'Liberado pela alfândega',
  },
  {
    code: 'CC_HO_OUT_SUCCESS',
    en: 'Departed from customs',
    fr: 'A quitté la douane',
    de: 'Zoll wurde verlassen',
    es: 'Saliendo de la aduana',
    it: 'Partito dalla dogana',
    pt: 'Saindo da alfândega',
  },
  {
    code: 'GTMS_ACCEPT',
    en: 'Received by local delivery company',
    fr: 'Reçu par la société de livraison locale',
    de: 'Von lokalem Lieferunternehmen erhalten',
    es: 'Recibido por la empresa local de reparto',
    it: 'Ricevuto dalla società di consegna locale',
    pt: 'Recebido pela transportadora no país de destino',
  },
  {
    code: 'GTMS_RELABEL',
    en: 'Tracking number changed',
    fr: 'Changement de numéro de suivi',
    de: 'Trackingnummer geändert',
    es: 'Se ha cambiado el número de rastreo',
    it: 'Numero di tracciamento modificato',
    pt: 'Número de rastreamento alterado',
  },
  {
    code: 'GTMS_SC_ARRIVE',
    en: 'Arrived at destination country/region sorting center',
    fr: 'Arrivé au centre de tri du pays/région de destination',
    de: 'Ankunft im Sortierzentrum von Zielland/-region',
    es: 'El paquete ha llegado al centro de distribución del país/región de destino',
    it: 'Arrivato al centro di smistamento del Paese/regione di destinazione',
    pt: 'No centro de triagem do país/região de destino',
  },
  {
    code: 'GTMS_SC_DEPART',
    en: 'Departed from destination country/region sorting center',
    fr: 'A quitté le centre de tri du pays/région de destination',
    de: 'Sortierzentrum in Zielland/-region wurde verlassen',
    es: 'El paquete salió del centro de distribución del país/región de destino',
    it: 'Partito dal centro di smistamento del Paese/regione di destinazione',
  },
  {
    code: 'GTMS_DO_ARRIVE',
    en: 'Arrived at local delivery center',
    fr: 'Arrivé au centre de livraison local',
    de: 'Ankunft im lokalen Zustellzentrum',
    es: 'El paquete ha llegado al centro local de reparto',
    it: 'Arrivato al centro di consegna locale',
    pt: 'Pacote no centro de distribuição local',
  },
  {
    code: 'GTMS_DO_DEPART',
    en: 'Out for delivery',
    fr: 'En cours de livraison',
    de: 'Raus zur Auslieferung',
    es: 'En proceso de entrega',
    it: 'In consegna',
    pt: 'Objeto saiu para entrega ao destinatário',
  },
  {
    code: 'GTMS_STATION_OUT',
    en: 'Delivery in process. Now left facility.',
    fr: 'Livraison en cours. A quitté le centre de traitement.',
    de: 'Lieferung in Bearbeitung. Einrichtung wurde jetzt verlassen.',
    es: 'Entrega en proceso. Salió de la instalación.',
    it: 'Consegna in corso. Struttura lasciata ora.',
    pt: 'Entrega em processo, pacote saiu do armazém.',
  },
  {
    code: 'GTMS_DEL_FAILURE',
    en: 'Delivery attempt unsuccessful.Package being held. Addressee being notified.',
    fr: 'Échec de la tentative de livraison.Colis retenu. Le destinataire a été informé.',
    de: 'Zustellversuch fehlgeschlagen.Das Paket wird zurückgehalten. Der Empfänger wird benachrichtigt.',
    es: 'Intento de entrega fallido.Paquete retenido. Se ha notificado al destinatario.',
    it: 'Tentativo di consegna non riuscito.Pacchetto trattenuto. Il destinatario è stato avvisato.',
    pt: 'Falha na entrega.Pacote não liberado. O destinatário está sendo notificado.',
  },
  {
    code: 'GTMS_DEL_FAILURE',
    en: 'Delivery attempt unsuccessful.Unable to deliver to mailbox',
    fr: 'Échec de la tentative de livraison.Impossible de livrer dans la boîte aux lettres',
    de: 'Zustellversuch fehlgeschlagen.Lieferung an Briefkasten nicht möglich',
    es: 'Intento de entrega fallido.No se pudo entregar en el buzón',
    it: 'Tentativo di consegna non riuscito.Non è possibile consegnare alla cassetta postale',
    pt: 'Falha na entrega.Não é possível entregar na caixa de correio',
  },
  {
    code: 'GTMS_DEL_FAILURE',
    en: 'Delivery attempt unsuccessful.Delivery address is incorrect',
    fr: "Échec de la tentative de livraison.L'adresse de livraison est incorrecte",
    de: 'Zustellversuch fehlgeschlagen.Lieferadresse ist falsch',
    es: 'Intento de entrega fallido.La dirección de entrega es incorrecta',
    it: "Tentativo di consegna non riuscito.L'indirizzo di consegna non è corretto",
    pt: 'Falha na entrega.Endereço de entrega incorreto',
  },
  {
    code: 'GTMS_SIGN_FAILURE',
    en: 'Delivery failed',
    fr: 'Échec de la livraison',
    de: 'Zustellung ist fehlgeschlagen',
    es: 'Entrega fallida',
    it: 'Consegna non riuscita',
    pt: 'Falha na entrega',
  },
  {
    code: 'GTMS_STA_SIGNED',
    en: 'Arrived at pick-up point. Package available for collection.',
    fr: 'Arrivé au point de retrait. Colis prêt à être récupéré.',
    de: 'Ankunft am Abholort. Paket ist zur Abholung bereit.',
    es: 'El paquete ha llegado al punto de recogida. Disponible para su recogida.',
    it: 'Arrivato al punto di raccolta. Pacco disponibile per il ritiro.',
    pt: 'Disponível para retirada',
  },
  {
    code: 'GSTA_INBOUND',
    en: 'Arrived at pick-up point. Package available for collection.',
    fr: 'Arrivé au point de retrait. Colis prêt à être récupéré.',
    de: 'Ankunft am Abholort. Paket ist zur Abholung bereit.',
    es: 'Ha llegado al punto de recogida. Paquete disponible para su recogida.',
    it: 'Arrivato al punto di raccolta. Pacco disponibile per il ritiro.',
  },
  {
    code: 'GTMS_SIGNED',
    en: 'Package delivered',
    fr: 'Colis livré',
    de: 'Paket geliefert',
    es: 'Paquete entregado',
    it: 'Pacco consegnato',
    pt: 'Pacote entregue',
  },
  { code: 'GSTA_SIGN', en: 'Package delivered', fr: 'Colis livré', de: 'Paket geliefert', es: 'Paquete entregado', it: 'Pacco consegnato', pt: 'Entregue' },
  {
    code: 'RT_INBOUND',
    en: 'Package returned to local warehouse. Inbound success.',
    fr: "Colis retourné à l'entrepôt local. Est arrivé à l'entrepôt.",
    de: 'Paket an lokales Lager zurückgeschickt. Erfolg im Eingang.',
    es: 'Paquete devuelto al almacén local. Recepción exitosa.',
    it: 'Pacco restituito al magazzino locale. Successo in entrata.',
    pt: 'Pacote recebido de volta ao armazém local com sucesso.',
  },
];

const key = (code: string | null | undefined, wording: string) => `${cainiaoActionCode(code)} ${normalizeStatusWording(wording)}`;
const BY_ENGLISH = new Map(CAINIAO_SENTENCES.map((sentence) => [key(sentence.code, sentence.en), sentence]));
const ENGLISH = new Map<string, string>();
for (const sentence of CAINIAO_SENTENCES) {
  for (const language of CAINIAO_LANGUAGES) {
    const worded = sentence[language];
    if (worded) ENGLISH.set(key(sentence.code, worded), sentence.en);
  }
}

/** Cainiao's sentence for a reader of `language` in place of the English one of a scan with `code`, or the English one when the table has none. */
export function cainiaoSentence(code: string | null | undefined, english: string, language: Language): string {
  if (language === 'en' || !code) return english;
  return BY_ENGLISH.get(key(code, english))?.[language] ?? english;
}

/** The table's English sentence a sentence of the table words, in any of its languages, for a scan with `code`; undefined for any other. */
export function cainiaoEnglish(code: string | null | undefined, wording: string): string | undefined {
  return code ? ENGLISH.get(key(code, wording)) : undefined;
}

/** A result with its scans worded for a reader of `language`; the latest status follows the scan it words. */
export function cainiaoWorded(result: CarrierResult, language: Language): CarrierResult {
  if (language === 'en' || !result.events) return result;
  const word = (event: CarrierEvent): CarrierEvent => {
    const description = event.description ? cainiaoSentence(event.provider_code, event.description, language) : event.description;
    return description === event.description ? event : { ...event, description };
  };
  const events = result.events.map(word);
  const headline = result.events.findIndex((event, index) => event.description === result.last_status_text && events[index] !== event);
  return {
    ...result,
    events,
    ...(headline >= 0 ? { last_status_text: events[headline]!.description } : {}),
  };
}
