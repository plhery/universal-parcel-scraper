# Domesa

Domesa parcels are tracked on its own tracker.

Documentos Mercantiles S.A. (Domesa), founded in 1975, is a licensed Venezuelan courier that carries
documents and parcels across Venezuela. Its site is portal.domesa.com.ve.

## Numbers

Its guías are numeric. The public ones are old enough that the tracker no longer holds them, so there is no rule.

## How it works

The tracking form posts the guías as `comprobante` to `wp-json/domesa-resources/get-tracking`, with a reCAPTCHA
token that the route does not check. The adapter posts the guía alone, without a token or session, and reads the
reply's row for it: the scans' wording, times and offices, the status, the promised delivery day, the weight, the
destination and who took the parcel. A lookup that fails to reach the tracker or hangs gets one more try.

- A row that reads "Guia … no encontrada" for the guía, or an empty answer, is a guía the tracker does not hold:
  not found.
- A row without a status or scans has no history yet; a status without scans is a summary.
- A reply without a row for the guía is inconclusive. HTTP 429 is a rate limit, and another HTTP answer an
  unavailable tracker.

## Notes

- Scans and statuses carry no codes, so the shared wording rules stage them. The row's status sets the current
  stage when the rules read it; otherwise the scans do.
- A scan's time has no offset and is kept as a wall clock, as the page shows it.
- The promised delivery day is kept until the guía is delivered or returned.
- "Persona que Recibe" is who took a delivered parcel, and "Ciudad de Destino" all the page shows of the recipient's
  address. The reply also names the sender and the recipient, which the page leaves out, as the adapter does. The town
  of origin and the scans' addresses are not kept.
- The server sends its certificate without the intermediate that issued it, which Node does not fetch itself, so
  the adapter trusts that intermediate for its own requests.
- Domesa numbers its guías densely, so an invented guía of the current length can be someone's; the live check
  uses a longer one.
- No public guía answers, so the found reply is synthetic, in the layout the tracking page's script reads.

## Links

The tracker has no per-shipment address, so there are no tracking links.

## Testing

Set `DOMESA_TRACKING_NUMBER` outside the repository for a known guía and run
`npm run test:carriers:live -- carriers/domesa`. The not-found check asks an invented guía, or
`DOMESA_UNKNOWN_NUMBER` when set.
