# deliver-e

deliver-e is IAG Cargo's cross-border e-commerce parcel service, built with SmartKargo and flown by the IAG airlines,
starting with lanes between the United Kingdom and North America. Its site is deliver-e.com.

It is its own carrier, not an alias of `iag-cargo`: IAG Cargo's air cargo is tracked under airline air waybills on
another system, and deliver-e parcels under SmartKargo's e-commerce waybills on this one.

## How it works

1. `direct`: one `GET https://www.deliver-e.com/ecomtracking?axb={air waybill}`, the tracking page in the lowercase
   spelling the host answers without a redirect, with no cookie or token. The first try gets half of the budget.
2. `retry`: one more request when the first fails to reach the page or hangs.

## Notes

- The page is SmartKargo's EcomTracking portal, read by [DeliverDirect's reader](../deliverdirect/ecomtracking.ts) with
  DeliverDirect's status map. The [DeliverDirect README](../deliverdirect/README.md) covers identity, not found, stations
  and clocks.
- The host reads the same SmartKargo backend as DeliverDirect's and Kart2Door's and answers every firm's air waybills,
  so the prefix, not the host, says whose parcel it is. The adapter refuses DeliverDirect's `XDL` waybills before any
  request with the reason `other_carrier`, and asks other prefixes.
- Its table writes the date month first with dashes, where DeliverDirect's writes it day first with slashes; the
  reader takes the order from the separator and checks it against the graphic list.

## Limitations

- No public deliver-e waybill is known, and no deliver-e prefix: the found fixture is the page this host gives for
  DeliverDirect's public sample, read for its layout.
- No detection rule, as no public deliver-e number has been seen. Links open by `axb` or `awbNumber` on
  `/EcomTracking`, which redirects to `/ecomtracking`; `/tracking` is not a page on this host. A link that also carries
  `awbPrefix` is an airline air waybill's and names no carrier.

## Testing

Set `DELIVER_E_TRACKING_NUMBER` (and optionally `DELIVER_E_UNKNOWN_NUMBER`) outside the repository and run
`npm run test:carriers:live -- carriers/deliver-e`. Without them only the not-found answer for an invented waybill runs.
