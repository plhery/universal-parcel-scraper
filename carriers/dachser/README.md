# Dachser

Two public services, by what the user holds:

- the SSCC on the label (`00` and eighteen digits, or the eighteen alone): the **shipmentpointer**
  of Dachser's European network, with the current status and no history;
- the complete link Spanish and Portuguese consignees receive: the detail page of the **Customer
  Iberia** portal, with the history. The link's query parameters are the access key.

An SSCC names its shipper, not its carrier, so detection only suggests Dachser for one and
recognition asks the shipmentpointer. No rule claims Dachser's consignment numbers.

## How it works

1. `direct`, for an SSCC without a link: `GET https://elogistics.dachser.com/shpdl/?l=de_DE&c=18&n=<SSCC>`,
   the direct link its [help page](https://elogistics.dachser.com/help/en/shp.html) documents
   (`c` is the kind of reference: 18 the SSCC, 10 any, which the link a reader opens uses). The page is an Apache Wicket one:
   the first reply is a form its script fills in with the browser's details, on a new session.
   The adapter posts that form (`wicket/page?1-1.-postback-postback`) and reads the link again
   with the session's cookies.
   - "No consignments have been found for your entry" is not-found. A page with neither that
     sentence nor a consignment is a schema error.
   - The reference is an exact one, and the page writes the consignment's own SSCCs.
2. `direct`, with a link: `GET https://customeriberia.dachser.com/api/utilidades/seguimiento-publico/detalle`
   with the pasted URL's query string reused verbatim — only the path is rewritten, so no
   access parameter is dropped or reordered. The HTML page calls this same JSON endpoint.
   - Any other number without a link raises `InputRequiredError`.
   - 404 is not-found.
   - HTTP 500 is not-found only on the exact null-result signature: `code: ERR_APP_500`, the
     detail API's `path`, and a message naming `resultadoDetExp` and `null`. Every other 500
     stays `UpstreamHttpError` so an outage never reads as "no such shipment" and stops retries.
   - The echoed `numUnico` must match the parcel's number.

## Notes

- The URL is a credential and is replayed server-side, so `validateDachserTrackingUrl()` is an
  allowlist (SSRF and leak risk): HTTPS, exact host and path, no userinfo, non-default port or fragment,
  every query key allowlisted, no duplicates, no control characters, values ≤256 characters.
  `numeroUnico` must match the parcel's number (after stripping spaces, dots, dashes), and it
  needs a `hash` or a `clave` plus 8-digit `fecha`.
  It gives the link back in one form: no slash after the path, the bare number, its access
  parameters without percent-encoding.
- The host's `carriers.ts` calls the validator when a parcel is created or edited, so a bad
  link is rejected at entry. It throws `TypeError`, which the API boundary turns into a 400.
- Never write the URL to logs, issues, metrics, fixtures or docs. Tests use a made-up number
  and an all-`A` hash.
- No status codes: `descripcionIncidencia` (per event) and `estadoExpedicion` (shipment) are
  free text, mostly Spanish, sometimes EN/FR/DE/IT. Both are matched as accent-folded
  substrings in priority order: negatives ("no entregado") before the delivery words they
  contain, and a rescheduled appointment ("fecha de entrega", "cita") is `in_transit`, never
  delivered.
- Unmatched event wording is `in_transit` with "Dachser tracking update". Descriptions are a
  fixed English vocabulary; the raw wording is not retained because the endpoint mixes
  languages per customer. The parcel app's review (`statusMap`) leaves that update open, since
  the stored scan does not keep the wording it replaced.
- Times: ISO-8601 keeps its offset; `dd/MM/yyyy` and `yyyy-MM-dd` forms (optional clock) are
  read in `Europe/Madrid`.
- The estimate is the first of `fechaEntregaAplazada`, `fCompromiso`, `fechaPrimeraEntrega`,
  dropped once delivered.
- The sender's name and the recipient's name and address are read as the reply gives them:
  `nombreRemitente`, `nombreDestinatario` and `direccionDestinatario`, or the records the page's
  script reads, `datosRemitente` and `datosConsignatario`. Contact details, the sender's address,
  the signature and internal per-event notes are not. The script shows a weight (`peso`) without
  its unit, so it is not read either.

### Shipmentpointer

- The status is read from its icon's name, the same in every language, as the help page lists
  them: delivered, in distribution (out for delivery), inbound (handled at a depot), outbound
  (main carriage), not delivered (waiting for an appointment, refused, wrong address) and cancelled.
  "No status" is a consignment announced only. The English words are the fallback.
- The German page is asked for, as its `dd.MM.yyyy HH:mm` can't be misread; `Accept-Language: en`
  still gives English labels. The clock is the depot's, by the country "Via" names, else Germany's.
- "Info" names who signed for a delivered consignment. On any other status it is not read.
- The consignee's postcode is masked on the page and is not read, nor are the order and
  delivery-note numbers.

## Limitations

- An unknown shipment or wrong link reads as not-found only some of the time. Dachser's server
  leaves the message out of most of these 500s, and without it the reply is the one any other
  unhandled failure of the endpoint gets: `ERR_APP_500` is its catch-all code and the message
  is the only field that names the failure. Those replies stay `UpstreamHttpError`, so the same
  link can alternate between not-found and an upstream error.
- No scan locations on event rows.
- Needles are masculine singular ("registrado", "aceptado"): "expedición registrada" falls to
  the neutral update, and "expedición recogida" hits `ready_for_pickup` before `accepted`.
  Fixing it needs a real capture showing which forms Dachser sends.
- The shipmentpointer keeps a consignment for some months and shows its current status alone:
  the answer is `summary_only`, one scan at the depot it names.

## Testing

`npm run test:carriers:live -- carriers/dachser` (no env vars). It sends a
made-up number and hash and accepts either the null-result not-found or the generic 500, and a
made-up SSCC, which the shipmentpointer doesn't find.
