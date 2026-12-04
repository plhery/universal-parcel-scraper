# Trailer Bridge

Trailer Bridge shipments are tracked on QuickTrack, its own tracker.

Trailer Bridge, from Jacksonville, Florida, ships trailers, containers and vehicles between the mainland, Puerto Rico
and the US Virgin Islands.

## Numbers

QuickTrack takes a booking number, an equipment number or the last eight characters of a VIN, so there is no rule.

## How it works

The tracking page posts the reference in the address to `quicktrack.trailerbridge.com/DB/Submit`, as `inputKind`
and `value`, with an empty body and without a session or CAPTCHA. The reply is the shipment's status, its
references, voyage, ports and estimated arrival date, or an error message. Digits that fit QuickTrack's booking
numbers are asked as a booking number, then as an equipment number when the booking is unknown; anything else is
asked as an equipment number. A lookup that fails to reach the tracker or hangs gets one more try.

- "Shipping status not found." is a reference the tracker does not hold: not found.
- A reply without a status has no history yet.
- Another error message, such as a failed database access, or a reply naming another booking or equipment
  number, is inconclusive. HTTP 429 is a rate limit, and another HTTP answer an unavailable tracker.

## Notes

- The reply holds the current status only, without a time, so the result is a summary. The shared wording rules
  stage the status, which the page shows in capitals.
- The estimated arrival day is kept until the shipment has arrived. An estimate in a form the adapter does not
  read is named in `unread_estimates`.
- The VIN, the voyage, the ports and the page's message are not kept.
- The last eight characters of a VIN are only part of an identifier, so the adapter does not ask them.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's script reads.

## Links

The tracker takes the number only from its form, so no address opens one shipment.

## Testing

Set `TRAILER_BRIDGE_TRACKING_NUMBER` outside the repository for a known booking or equipment number and run
`npm run test:carriers:live -- carriers/trailer-bridge`. The not-found check asks an invented equipment number,
or `TRAILER_BRIDGE_UNKNOWN_NUMBER` when set.
