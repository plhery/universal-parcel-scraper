# ADS International

ADS International Express Sdn Bhd, of Subang Jaya, Selangor, is a Malaysian freight forwarder,
customs broker and express courier. Its site is ads-intl.com.

## Numbers

Its tracker takes an ADS waybill number, another carrier's waybill number or a customer reference,
chosen from a list. No public page shows an ADS waybill number, so there is no rule.

## Retrieval

The adapter asks `ads-intl.com/wp-json/ads/v1/tracking?type=waybill&number=<number>` as the
tracking page does, without a session. A waybill it does not hold gets HTTP 404 with the error code
`not_found`, which the adapter reads as not found.

A reply can list several shipments; the adapter reads the one with the asked waybill, or the only
one. It keeps the waybill, the consignee, the destination, the service, the current status and the
history's activities, dates, times and places, and drops the package details. Dates are read day first, as
Malaysia writes them, and kept as wall clocks.

## Limitations

No public waybill has shown a found reply, so the found layout follows the page's script and the
fixture is synthetic.

## Links

`ads-intl.com/track-shipment/?type=waybill&number=<number>` looks an ADS waybill up on load. The
library reads the number from `number` only when `type` is `waybill`, because the other types carry
another carrier's number or a customer's reference.

## Testing

```sh
ADS_INTL_TRACKING_NUMBER=<waybill> npx vitest run --config vitest.carriers-live.config.ts carriers/ads-intl/adapter.live.test.ts
```
