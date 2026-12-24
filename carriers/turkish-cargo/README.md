# Turkish Cargo

Turkish Cargo, the cargo arm of Turkish Airlines, tracks freight on a master air waybill with its IATA prefix 235.
The adapter takes the eleven digits with or without the prefix's dash and checks the serial's mod-7 digit.

## How it works

1. `direct`: the tracking page's own JSON request, `onlineServices/shipmentTracking`, posted for the prefix and
   serial with a browser's User-Agent. No session or token is needed, but PerimeterX guards the service: a client
   that names itself, a datacenter address or a burst of requests gets its 403 block page.
2. `trawl`: the browser service opens the tracking page with `awbPrefix=235&awbNumber=<serial>` in its address,
   which makes the page post the search itself. The [helper](../../trawl/turkish-cargo-browser.mjs) listens before
   navigating and keeps only replies to a request for the whole waybill. When `TURKISH_CARGO_FALLBACK_PROXY_URL`
   is set and PerimeterX refused the service's own address, the same read runs once more with the whole browser
   context on that proxy, and the step records which route answered.
3. Recognition makes the `direct` request alone, never the browser service, and asks nothing for a serial whose
   check digit fails.

## Numbers

Eleven digits that open with 235 are offered to Turkish Cargo first (`turkish-cargo-1`, low confidence), as the
prefix names the airline. Bare eleven digits are shared with GLS and many other carriers, and the rule cannot
check the serial's digit, so recognition settles the carrier.

## Notes

- Each row carries its Cargo-IMP code, kept as the provider code, and the station where it happened. Times are
  that station's wall clock without a zone; an airport the catalog knows gets its zone, marked as chosen by place.
- Bookings (`BKD`) come first, one per booked leg, dated when the booking record was last written, which can be
  after the freight moved. That time is on Turkish Cargo's clock in Istanbul, not the station's: a booking for a leg
  from Toronto otherwise reads hours after the parcel was added, while ParcelsApp's copy of it, at the same second,
  is the Istanbul time in UTC. Bookings are shown only while nothing has moved yet.
- Booked legs not yet flown become planned events: a departure without its departure row, an arrival without its
  arrival row.
- `NFD` and `DLV` away from the waybill's destination are a transfer between flights, so they read as in transit.
- Turkish Cargo reuses serials, so an old waybill can answer with a later shipment.
- A PerimeterX refusal, as JSON or as its HTML page, is a challenge and never a missing waybill. A waybill listed
  without rows is listed but has no history yet.

## Limitations

- PerimeterX's press-and-hold check is not solved: the page does not search again after it.
- The country comes from the destination airport's time zone, so it is left out where countries share the zone or have
  several. The waybill's origin, pieces and estimated arrival are not kept.
- The page takes the prefix and serial as separate parameters, so the catalog links to the empty tracking page.

## Testing

`TURKISH_CARGO_TRACKING_NUMBER=… TURKISH_CARGO_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/turkish-cargo`
