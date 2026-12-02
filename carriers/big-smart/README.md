# Big Smart

Big Smart is a Mexican last-mile and middle-mile delivery company; its Big Pack service delivers
e-commerce parcels the same or next day.

## Numbers

Archived replies of its tracking API give each parcel a Big Smart tracking number, mostly of 16
digits. The tracker also finds a parcel by an alternative tracking number from the shipper's
system, such as MXFDD followed by digits. No rule claims Big Smart numbers. The tracking numbers
carry no prefix and fall inside other carriers' all-digit shapes, and alternative numbers take each
shipper's own shape.

## How it works

1. `direct`: one GET, as the tracking page at `https://bigsmart.mx/en/tracking/` sends it, to
   `https://api.bigsmart.mx/api/order-logs/{number}` with `populate=true`, `summary=true` and
   `language=en`, and the visitor bearer the tracker's script gives every visitor. No account,
   cookie or CAPTCHA.
2. `retry`: one more try when a request fails to reach the tracker or hangs.

A number the tracker does not hold gets HTTP 404 with its own message; a 404 without it is a moved
service. When the API refuses the bearer, the adapter reads the current one from the tracking
page's script, once, and asks again. The script masks the bearer with a byte key; the adapter
carries it unmasked.

The reply is the order with its events. The adapter reads the order that names the number as its
tracking number, its reference or its alternative number, case aside; an order naming none of them
is inconclusive. Alternative numbers keep their case, which the tracker may need.

## Notes

- Events are staged by Big Smart's codes, then by its tracker's stage titles, then by the shared
  rules on the activity.
- An event's place is the town and state of the station it left or reached, as the tracker shows
  it. On the delivery round, codes 301 to 360 and 370, the tracker shows the recipient's town and
  state instead, and so does the adapter.
- An event's time is its wall clock in `local_time`: the API states no zone.
- The order's delivery estimate is a day, read until the parcel is delivered.
- Only the events, their places and the estimate are read. The order carries more, the recipient's
  details among them; the parser leaves all of it in the reply.

## Limitations

- Archived samples are no longer held by the tracker, and no current public number is known, so the
  reply layout comes from archived replies and the fields the tracking page's script reads.
- Proof-of-delivery files (`orders/pdf-evidence/`) are not read.

## Testing

Set `BIG_SMART_TRACKING_NUMBER` (and `BIG_SMART_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/big-smart`.
