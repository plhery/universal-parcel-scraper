# Southwest Airlines Cargo

Southwest Airlines Cargo waybills are tracked on Southwest's own public tracker.

Southwest Airlines Cargo carries airport-to-airport and same-day freight on Southwest's flights across the US.

## Numbers

Its air waybills are the prefix 526 and eight digits, a shape every airline shares, so there is no rule. The adapter
takes the waybill with or without its prefix and refuses one whose last digit is not the first seven digits'
remainder by seven.

## How it works

The tracking page at `swacargo.com/swacargo_com_ui/manage/tracking` asks `cargoapi.swab2b.com/v1/shipments/<waybill>`, the
prefix and serial run together, without a session or CAPTCHA. The adapter does the same and gives the tracking
details page's steps as scans: Booked, Tendered and Manifested at the origin's airport, then On Hand and Delivered at
the destination's once every lot is received or collected. A lookup that fails to reach the tracker or hangs gets one
more try.

- HTTP 404 with `Air waybill not found` is a waybill the tracker does not hold: not found.
- A waybill without a step date has no history yet.
- A reply for another waybill, or another message, is inconclusive. HTTP 429 is a rate limit, and another HTTP answer
  an unavailable tracker.

## Notes

- No public page shows a Southwest waybill, so the found fixture is synthetic, in the layout the tracking page's
  script reads.
- The current stage is the latest step's, unless the waybill's status says delivered, cancelled or void or a lot's status
  says missing, lost or escalated; a discrepancy keeps the stage before it.
- An ISO time keeps the offset it states; a time written `MM/DD/YYYY hh:mm AM` is kept as a wall clock.
- The page's En Route step reads piece scans from `shipments/<waybill>/pieces/scans`, which the adapter does not ask.
- The shipper, the consignee with the address, who collected the freight, the service, the cargo lines' weight and a
  single piece's size are read. The shipper's address, flights and the cargo's contents are left out.

## Links

The results page reads `trackingInfo`, the air waybill written with its prefix and a hyphen; the catalog's link
template cannot rewrite a number that way, so there is none.

## Testing

Set `SOUTHWEST_CARGO_TRACKING_NUMBER` outside the repository for a found waybill and run
`npm run test:carriers:live -- carriers/southwest-cargo`. The not-found check asks an invented waybill, or
`SOUTHWEST_CARGO_UNKNOWN_NUMBER` when set.
