# EKING Express

EKING Express flies parcels from China to Korea, clears them through Korean customs and delivers them with its own
drivers or hands them to a Korean courier. Its tracker at track.ekingex.com takes up to 40 waybill numbers at once.

## How it works

1. `direct`: one `GET https://track.ekingex.com/api.php?numbers=<number>`, the request the tracking page makes, with
   no cookie or token.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- Only `null` under the number asked is not found. Any other status but HTTP 200 and a reply that does not list the
  number are errors.
- Rows come as status keys. Each event's description is the page's English label for its key, followed by the Korean
  customs wording and the public note the page shows beneath it; the key is the event's provider code and gives its
  stage. The page writes any customs key it has no label for as a customs update, and so does the adapter.
- A row's time is read in the zone the row names, else in the one its source implies, as the page does: Korea time for
  customs, the old back office and the drivers' app, Beijing time otherwise. A zone other than these two or an
  unreadable time is an error.
- The shipment's status key drives the page's banner and the result's stage. `forwarded` means a Korean courier took
  the parcel; the reply does not name that courier or its number, so the parcel stays in transit.
- Delivery photos are not read.

## Limitations

- No EKING waybill has been seen found: the found reply is read as the tracking page's script draws it. The live check
  covers the route and its not-found answer.
- No location, weight or expected delivery.

## Numbers

No public page shows an EKING waybill number, so there is no rule and detection never offers the carrier. The adapter
takes 5 to 40 letters and digits with a digit.

## Links

The tracking page does not read a number from its address.

## Testing

Set `EKING_EXPRESS_TRACKING_NUMBER` (and `EKING_EXPRESS_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/eking-express`.
