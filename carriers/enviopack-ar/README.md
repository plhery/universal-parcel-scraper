# Envíopack Argentina

Envíopack Argentina parcels are tracked on its own tracker.

Envíopack is an Argentine logistics operator: fulfilment, last-mile delivery including bulky goods,
B2B distribution and same-day service, with software that links shops to couriers. It gives each
shipment its own number, and its tracker names the courier that delivers when a partner does.
Its Mexican operation has its own tracker (`enviopack-mx`), which this adapter's code also serves.

## Numbers

No public page shows an Envíopack number, so there is no rule. The adapter takes 5 to 40 letters
and digits with a digit; the tracker's form asks for at least five characters.

## How it works

The tracking page reads `GET api.enviopack.com/tracking/<number>` without a session or CAPTCHA,
and the adapter asks the same. A reply lists the shipments under the number: the courier that
delivers, and the scans oldest first, each a day, a month, a minute and a message. A lookup that
fails to reach the tracker or hangs gets one more try.

- HTTP 404 with the message "No existe un envío con el nº de tracking informado", or an empty list,
  is not found. The page words it "No encontramos resultados para tu búsqueda".
- A shipment without scans has no history yet. The page words it "Aún no hay información sobre el
  estado de este envío".
- Several shipments under one number, a shipment for another number, or a refusal (HTTP 400) is
  inconclusive. HTTP 429 is a rate limit; any other HTTP answer, a 404 without that message
  among them, is an unavailable tracker.

## Notes

- A scan's time has no year: it takes the latest year that keeps it no later than the day after
  the lookup in Argentina, and within a month after the scan listed after it. It is kept as a wall
  clock, as the page shows it.
- Envíopack's own steps (at the seller's, ready to leave, taken by the courier, delivered) are
  staged by the wordings in the tracking page's texts; the couriers' messages fall to the shared
  wording rules. Phone numbers, e-mail addresses and who received the parcel are cut from
  them; the person is `signed_by` on a delivery, without the identity document beside the name.
- The courier is named as the delivery carrier when the catalog knows its name in Argentina and the
  number fits that courier's own formats: the shipment then travels under the courier's number.
- The destination town and province are `receiver_address`. The courier company's phone, the
  delivery mode and the delivery estimate, which neither of Envíopack's trackers shows, are not read.
- No public number is known, so the found reply is synthetic, in the layout the tracking pages'
  scripts read.

## Links

The tracker takes the number as its path, so `tracking.enviopack.com.ar/<number>` opens one
shipment.

## Testing

Set `ENVIOPACK_AR_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/enviopack-ar`. The not-found check asks an invented number,
or `ENVIOPACK_AR_UNKNOWN_NUMBER` when set.
