/** The parameters BRT's own form sends to its shipment page. */
const SHIPMENT_PAGE = 'https://vas.brt.it/vas/sped_det_show.hsm?referer=sped_numspe_par.htm';

/**
 * BRT's page of a shipment number or a parcel ID, each under the parameter its form gives that kind of
 * number: the BRTcode page of the catalog's link calls both invalid. Undefined for a BRTcode.
 */
export function brtTrackingUrl(number: string): string | undefined {
  const shipment = /^(?:BRT)?(\d{12})$/.exec(number)?.[1];
  if (shipment) return `${SHIPMENT_PAGE}&Nspediz=${shipment}&RicercaNumeroSpedizione=Ricerca&lang=en`;
  if (/^(?:\d{15}|EOB\d{17})$/.test(number)) return `${SHIPMENT_PAGE}&ChiSono=${number}&RicercaChiSono=Ricerca&lang=en`;
  return undefined;
}
