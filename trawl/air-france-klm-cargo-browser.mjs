import { runAkamaiVisit } from './akamai-visit.mjs';

const ORIGIN = 'https://www.afklcargo.com';
const PAGE = `${ORIGIN}/mycargo/shipment/detail/`;
const API = `${ORIGIN}/mycargo/api/tnt-api/shipments/`;
const lastVisit = { cookies: null };

/** The whole air waybill a request names, for Air France (057), KLM (074) or Martinair (129), else null. */
export function airFranceKlmBrowserNumber(url, capture = {}) {
  if (typeof url !== 'string' || !url.startsWith(PAGE)) return null;
  const waybill = url.slice(PAGE.length);
  const serial = /^(?:057|074|129)(\d{8})$/.exec(waybill)?.[1];
  return serial && Number(serial.slice(0, 7)) % 7 === Number(serial[7])
    && capture.captureResponses?.length === 1 && capture.captureResponses[0] === API + waybill ? waybill : null;
}

/** The tracker's search page, whose script then asks for the one waybill in a visit Akamai has accepted. */
export async function runAirFranceKlmBrowser({ capture, ...run }) {
  const waybill = airFranceKlmBrowserNumber(run.url, capture);
  if (!waybill) return undefined;
  return runAkamaiVisit({ label: 'Air France KLM Cargo', page: `${ORIGIN}/mycargo/shipment/singlesearch`, endpoint: API + waybill,
    request: { method: 'GET', headers: { Accept: 'application/json' } },
    // The page reads 404 and 412 as no information on the waybill.
    answers: new Set([200, 404, 412]), bodies: new Set([200]) }, waybill, { visit: lastVisit, ...run });
}
