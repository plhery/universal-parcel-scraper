# TAP Air Cargo

TAP Air Cargo waybills are tracked on its own e-Tracking.

TAP Air Cargo is the freight arm of TAP Air Portugal, carrying cargo on its passenger network from Lisbon and
Porto. Its site, tapcargo.com, tracks its air waybills.

## Numbers

Its air waybills are the prefix 047 and eight digits, the last the remainder by seven of the seven before it. No
public page shows one, so there is no rule.

## How it works

The e-Tracking form posts the waybill as JSON, `{"AirwayBillNumber":"047<serial>"}`, to
`/api/cargo/cargo-flight-list?functionName=retrieveCargoETracking`, without a login or CAPTCHA. The reply is the
cargo system's waybill: its number, airports and cargo messages, each with a code, wording, station, day and time.
The adapter posts the same and reads the messages. A lookup that fails to reach the tracker or hangs gets one more
try.

- HTTP 400 with "Could not find AWB" and the same waybill is not found. Any other 400, an error message or a reply
  for another waybill is inconclusive.
- A waybill without messages or flight legs has no history yet.
- HTTP 429 is a rate limit, and another HTTP answer, such as a block page, an unavailable tracker.

## Notes

- The messages keep the order the cargo system received them in, as each station writes on its own clock. Their
  times name no zone, so they stay wall clocks, and their place is the station's airport code.
- Codes stage the messages. A delivery stands under later messages. A pickup notice or a delivery away from the
  waybill's destination is a step on the way. Pre-manifests, manifests, documents, customs reports and releases,
  and discrepancies keep the stage before them.
- The tracking page's own table reads flight legs (`Routing.line`) instead. When a waybill has no messages, the
  adapter reads those legs, dated by day and placed as the page does: an arrival at its arrival, any other code at
  the flight's departure.
- The tracker does not check the serial's check digit, so the adapter does.
- No public waybill is known, so the found reply is synthetic, in the layout of the cargo system's reply, and no
  rule offers TAP Air Cargo.

## Links

The tracking page opens a waybill at `/en/e-tracking-results` (or `/pt/resultados-e-tracking`) with the prefix in
`ciaCode` and the eight digits in `awb`. No link rule reads it.

## Testing

Set `TAP_CARGO_TRACKING_NUMBER` outside the repository for a found waybill and run
`npm run test:carriers:live -- carriers/tap-cargo`. The not-found check asks an invented waybill with a valid check
digit, or `TAP_CARGO_UNKNOWN_NUMBER` when set.
