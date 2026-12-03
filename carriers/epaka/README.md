# epaka.pl

epaka.pl waybills are tracked on its public API.

epaka.pl, from Łuków, books shipments with partner couriers for businesses and private senders, runs its own drop-off
points and sells its own economy service. Its tracker finds a shipment by epaka's order number or the courier's
waybill.

## Numbers

No public page shows an epaka order number, so there is no rule.

## How it works

The tracking page renders its answer on the server. epaka's public REST API, documented at `api.epaka.pl`, has a
tracking call without sign-in: `GET api.epaka.pl/v1/tracking?labelNumber=` with the courier's waybill. It answers the
scans' time, code and status text, and the courier that carries the parcel. The adapter asks for the waybill alone,
with the JSON content type the API requires. A lookup that fails to reach the API or hangs gets one more try.

- HTTP 404 with the message "Nie znaleziono trackingu." ("tracking not found") is a waybill epaka does not hold: not
  found. For an eight-digit number, which the tracking page reads as epaka's own order number, it is inconclusive.
- A reply without scans has no history yet.
- HTTP 400 with an error on `labelNumber` is a waybill the API refuses. HTTP 429 is a rate limit, Cloudflare's
  browser check a challenge, and another HTTP answer, a 404 without that message included, an unavailable API.

## Notes

- epaka relays each courier's own wording and codes, mostly in Polish, so the shared wording rules stage the scans
  and many stay without a stage.
- The courier is named by epaka's courier id, from its public courier list, else by its name. The waybill asked is
  that courier's own number, so the courier is the delivery partner under the same number. epaka's economy and
  drop-off services name no partner. The courier's logo is dropped.
- The reply does not repeat the waybill, so it cannot be checked against the one asked.
- A time without an offset is kept as a wall clock.
- The order-number lookup of the tracking page renders HTML that no script describes, so it is not used.
- No public waybill is known, so the found reply is synthetic, in the layout of the API's OpenAPI document, and no
  rule offers epaka.

## Links

The tracking page opens a lookup at an address that holds a courier key and the number, such as
`/sledzenie-przesylek/epakaid/` and an order number. No link rule reads it.

## Testing

Set `EPAKA_TRACKING_NUMBER` outside the repository for a found waybill and run
`npm run test:carriers:live -- carriers/epaka`. The not-found check asks an invented waybill, or `EPAKA_UNKNOWN_NUMBER`
when set.
