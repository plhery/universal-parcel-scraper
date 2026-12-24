# Moova

Moova parcels are tracked on Moova's recipient tracking page.

Moova SAS, an Argentine company founded in 2018, delivers the last mile for businesses with a
network of independent couriers in Argentina, Chile, Colombia, Guatemala, Mexico, Peru and Uruguay.
Its site is moova.io.

## Numbers

Its tracker takes the shipment's id, a UUID, which carries no mark of the carrier, so there is no rule.

## How it works

The recipient's tracking page on Moova's dashboard asks Moova's guest service,
`api-prod.moova.io/guest/shippings/{id}`, for the shipment by its id alone, without a login or CAPTCHA.
The adapter asks the same route for the shipment's id, status, creation, type and status history, with
the recipient, the sender and the courier the page shows, and reads each row's status code and time. A lookup that fails to reach the service or hangs gets one
more try.

- HTTP 404 with the message "No se encontró el envío ID" naming the id is an id Moova does not hold:
  not found.
- A shipment with no status rows and no creation time has no history yet.
- A reply for another id, a 404 naming another id, or an error reply is inconclusive. HTTP 429 is a
  rate limit; another 404, a redirect or a refusal is an unavailable tracker.

## Notes

- Each row is worded with the page's Spanish label for its code, and an incidence with its reason. The
  page counts an incidence with the recipient or client absent as a visit, so it is a failed attempt.
- While the code says the courier travels to the recipient, the page warns of other stops first and
  shows the day's delivery window, so it reads as out for delivery.
- The page adds the shipment's creation as waiting for the package when no row says so; so does the
  adapter.
- Times come in UTC, which the page converts to the destination's clock, so they are instants.
- The company the page says the parcel was sent by is the sender. Its courier collects the parcel and
  brings it, and is named from the way to the recipient on. The delivery's row names who took it. A
  return pickup gives none of these: it goes from the visitor to the company.
- The courier's position and, on the delivery's row, the receiver's identity document, telephone and
  signature are not read.
- The found fixture is a public sample's reply, with the courier's positions blanked.

## Links

Tracking links carry the id as `id` on the dashboard's `/external` page, which finds it only in lower
case with its hyphens. Links with the id in the
path also carry a key that lets the recipient change the delivery, so they are not read.

## Testing

Set `MOOVA_TRACKING_NUMBER` outside the repository for a known shipment and run
`npm run test:carriers:live -- carriers/moova`. The not-found check asks an invented id, or
`MOOVA_UNKNOWN_NUMBER` when set.
