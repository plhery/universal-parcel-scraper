# Xportel

Xportel orders are tracked on its own tracker.

Xportel, run by Boggletree Technologies of New Delhi, ships Indian sellers' exports and hands them to
carriers such as USPS, Royal Mail, FedEx, Aramex and DPD for delivery. Its site is xportel.com.

## Numbers

Its tracker takes Xportel order numbers, one or several separated by commas. No public page shows
one, so there is no rule. The delivering carrier's number on a forwarded parcel belongs to that
carrier.

## How it works

The tracking page asks `GET https://api.xportel.com/api/external/order-tracking/order-number/<number>` for one
order, without a session, and the adapter does the same.

- The reply holds the order's timeline: milestones with codes (booked, picked up, in transit, delivered, returned,
  exception, lost, cancelled), each with the delivering carrier's checkpoints. The checkpoints are the history,
  staged by their milestone; a milestone reached without checkpoints, such as the booking, is a row of its own.
- An order the API does not hold gets HTTP 404 with an error whose message says the order was not found: not
  found. It once answered with HTTP 500 and that message as the error, which still reads as not found. Another
  HTTP 404 means the tracker moved, another HTTP 500 is inconclusive, and HTTP 429 is a rate limit.

## Notes

- The page reads a time without an offset as UTC, so the adapter does too; a time with an offset keeps it.
- An exception or loss milestone without checkpoints is a step the order may still reach, as on the page, so it
  is left out.
- The last-mile carrier and its number are kept when the catalog knows the carrier by Xportel's name for it and the
  number is one of that carrier's own. The drop country is read, and the drop city until a
  checkpoint names it. The pickup city is not.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's script reads.

## Links

`tracking.xportel.com/?trackingNumber=<number>` looks the order up on load, and the library reads the
number from `trackingNumber`.

## Testing

Set `XPORTEL_TRACKING_NUMBER` outside the repository for a found order and run
`npm run test:carriers:live -- carriers/xportel`. The not-found check asks the page's example number, or
`XPORTEL_UNKNOWN_NUMBER` when set.
