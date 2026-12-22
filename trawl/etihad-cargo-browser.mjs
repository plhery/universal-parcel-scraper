import { runAkamaiVisit } from './akamai-visit.mjs';

const ORIGIN = 'https://www.etihadcargo.com';
const PAGE = `${ORIGIN}/en/e-services/shipment-tracking?awb=`;
const API = `${ORIGIN}/ada-services/eycargo-trackntrace/v1/track-and-trace`;
const lastVisit = { cookies: null };

/** The whole Etihad air waybill (607) a request names, else null. */
export function etihadBrowserNumber(url, capture = {}) {
  if (typeof url !== 'string' || !url.startsWith(PAGE)) return null;
  const waybill = url.slice(PAGE.length);
  const serial = /^607(\d{8})$/.exec(waybill)?.[1];
  return serial && Number(serial.slice(0, 7)) % 7 === Number(serial[7])
    && capture.captureResponses?.length === 1 && capture.captureResponses[0] === API ? waybill : null;
}

/** The tracker's empty search page, whose script then asks for the one waybill in a visit Akamai has accepted. */
export async function runEtihadBrowser({ capture, ...run }) {
  const waybill = etihadBrowserNumber(run.url, capture);
  if (!waybill) return undefined;
  return runAkamaiVisit({ label: 'Etihad Cargo', page: `${ORIGIN}/en/e-services/track-shipment`, endpoint: API,
    request: { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ shipmentPrefix: waybill.slice(0, 3), masterDocumentNumber: waybill.slice(3), language: 'en' }) },
    // An unknown waybill is a 400 whose body says so.
    answers: new Set([200, 400]), bodies: new Set([200, 400]) }, waybill, { visit: lastVisit, ...run });
}
