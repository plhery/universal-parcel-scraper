# Wizmo

Wizmo parcels use enabled universal providers. There is no dedicated adapter.

Wizmo is a Canadian cross-border e-commerce consolidator. It moves parcels into and out of Canada
and the US and hands them to a final-mile carrier such as DHL eCommerce, Canada Post or UPS. Its
site is shipwizmo.com.

## Numbers

Its references are `WD` and ten digits, which `wizmo-1` suggests at low confidence; the Aramex
rules for two letters and ten digits share the shape. Its tracker also answers the final-mile
carrier's number, which stays with that carrier.

## Why there is no adapter

The current tracking page sends a number of a known final-mile shape, such as UPS's or Canada
Post's, straight to that carrier's tracker. For any other number it requests
`GET /api/track-shipment?tracking_code=` on shipwizmo.com, without an account or secondary input.
That answers a number it does not hold with HTTP 404 and an error. For a final-mile number it
holds, it echoes the number and lists that carrier's events, their clocks without a zone, with
the carrier's tracking link, which the page then opens. Those parcels are tracked with the
final-mile carrier itself. Archived replies belong to the older `/api/v1/portal/track/`
interface. No public Wizmo reference is known, so the current reply to one is unverified and
native retrieval remains disabled.

## Links

The tracking page opens a reference from its path.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
