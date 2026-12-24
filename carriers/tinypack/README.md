# TinyPack

TinyPack parcels are tracked on TinyPack's tracking page.

Tiny Pack, Distribuidora y Transportadora del Pacífico S.A. de C.V., based in Mazatlán and in business
since 1971, carries parcels and freight between its branches across northern and central Mexico. Its
site is tinypack.mx.

## Numbers

Its tracker takes a guía of two to five letters, a branch's prefix, and up to fourteen digits. No public
guía is known, so there is no rule.

## How it works

The tracking page at tinypack.mx/rastreo asks TinyPack's public service,
`api-portal.tinypack.mx/publicos/servicios/rastreo-cp-cyd`, for the guía alone in `TramaDeCPoEmbarque`,
without a login or CAPTCHA. The adapter asks the same way. The reply is the guía's record, with its
status code and its dates of documentation, of reception at the destination branch and of delivery, and
the guía's departures from and arrivals at branches. A lookup that fails to reach the service or hangs
gets one more try.

- HTTP 404 with the error row "La Trama ingresada no existe o está cancelada" is a guía TinyPack does not
  hold, or one it cancelled: not found.
- A record without dates or moves has no history yet.
- A record for another guía or another error row is inconclusive. HTTP 429 is a rate limit; a 404
  without the error row, a redirect or a refusal is an unavailable tracker.

## Notes

- The page sends a guía whose prefix is three or four letters ending in L in lower case, with `00`
  before its digits, and the service matches the digits without their leading zeros. The adapter sends
  the same and binds the reply to the guía's letters and digits.
- The page also takes an embarque number. Its reply names no guía to check it against, so the adapter
  takes guías only.
- Branch moves and documentation carry a day without a clock; the delivery carries its day and time.
  They are wall clocks in Mexico.
- Like the page, the adapter lists a branch's departure or arrival once, and none dated after the
  destination branch received the guía.
- The stage follows the record's status code. At the destination branch, a guía the recipient collects
  there (OCURRE) is ready for pickup.
- The page labels the sender `Remitente`, the recipient `Destinatario` and who received the parcel
  `Recibe`.
- The city the record sends the parcel to is the recipient's address; it gives no street. The payment
  terms and the origin city are not read.
- The found fixture is synthetic, in the reply's layout, as no public guía is known.

## Links

Tracking links carry the guía as `codigo` on the `rastreo` page at tinypack.mx.

## Testing

Set `TINYPACK_TRACKING_NUMBER` outside the repository for a known guía and run
`npm run test:carriers:live -- carriers/tinypack`. The not-found check asks an invented guía, or
`TINYPACK_UNKNOWN_NUMBER` when set.
