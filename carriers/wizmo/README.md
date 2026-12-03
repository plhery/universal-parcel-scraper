# Wizmo

Wizmo references are tracked on its own tracker.

Wizmo is a Canadian cross-border e-commerce consolidator. It moves parcels into and out of Canada
and the US and hands them to a final-mile carrier such as DHL eCommerce, Canada Post or UPS. Its
site is shipwizmo.com.

## Numbers

Its references are `WD` and ten digits, which `wizmo-1` suggests at low confidence; the Aramex
rules for two letters and ten digits share the shape. Its tracker also answers the final-mile
carrier's number, which stays with that carrier: the adapter takes Wizmo's references only.

## How it works

The tracking page requests `GET /api/track-shipment?tracking_code=` on shipwizmo.com without an
account, session or CAPTCHA; the adapter asks the same. The reply echoes the number, names the
final-mile carrier and its tracking link, and lists the events with a status code, wording, place
and time. A lookup that fails to reach the tracker, hangs or meets its HTTP 502 gets one more try.

- HTTP 404 with "No tracking data found for this number" is not found.
- A reply without events reads the tracker's latest status, or has no history without one.
- A reply for another number, or another error, is inconclusive. HTTP 429 or a throttling error
  is a rate limit, a firewall's check a challenge, and a redirect, another 404, a 502 after the
  retry or another status an unavailable tracker.

## Notes

- When the reply names a carrier the catalog knows, the result reports it as `delivery_carrier`:
  the page opens that carrier's tracker with the same number, so the confirmation lookup asks it
  under the reference. A name the catalog does not know, such as an untracked letter service,
  names no partner.
- Events are staged by their wording, else by their status code as `statuses.json` records the
  page's script. A delivery or cancellation the reply states as its latest status settles the
  parcel.
- Event times without a zone are kept as wall clocks; one with an offset is an instant.
- The tracker is slow to answer a reference it does not hold, longer than recognition allows, so
  lookups get a longer budget and recognition does not ask it.
- No public reference resolves on the current tracker, so the found reply is synthetic, in the
  layout the page's script reads. Archived replies belong to the older `/api/v1/portal/track/`
  interface.

## Links

The tracking page opens a reference from its path.

## Testing

Set `WIZMO_TRACKING_NUMBER` outside the repository for a found reference and run
`npm run test:carriers:live -- carriers/wizmo`. The not-found check asks an invented reference,
or `WIZMO_UNKNOWN_NUMBER` when set.
