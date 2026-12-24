# Hey Couriers

Hey Couriers, in North Rocks near Sydney, delivers parcels to homes in Sydney, Melbourne, Brisbane,
Adelaide and Perth. Much of its work is the last leg for other networks, such as CouriersPlease and
DAI Post, so many parcels it delivers carry their numbers. Its site is heycouriers.com.au.

## How it works

1. `direct`: one
   `GET https://app.services.heycouriers.com.au/tracking/package-tracking-details/?hawb={number}`,
   the JSON service its tracking page asks, with that page as origin and referrer. It needs no
   cookie, token or browser.
2. `retry`: the request once more when it fails to reach the service or hangs. The first try
   gets half of the budget, so the retry fits in the rest.

- The service answers a known parcel with its statuses, an unknown number with `Package not
  found.`, read as not found, and a parcel it lists without a status with `No delivery statuses
  found for this package.`, read as a listing with no history. Any other refusal is
  indeterminate. A redirect or a 404 is a moved route, a firewall page is a challenge and a 429
  is a rate limit.
- The reply must carry the whole number asked. The service matches case, and labels print
  capitals, so the number is upper-cased before the request.

## Notes

- Each status has a wording and a minute without a zone. The network spans three time zones and
  the reply does not say which applies, so the minutes stay `local_time`.
- Newest first: a later minute goes first, and statuses of one minute keep the reply's order.
- The current status is the result's when the map lists it; otherwise the newest status the map
  or the shared wording rules know gives the stage. Its API documentation says `In Transit` is the
  delivery round, so it reads as out for delivery.
- The recipient's address and the driver's note on the delivery are read. Each status also has the
  driver's coordinates and an address. The delivery's locate the recipient's door, so the parser
  reads none of them. The origin, piece count and shipping date are not read either.

## Limitations

- No places, no expected delivery, no codes and no proof of delivery.

## Numbers

No public page states the layout of its tracking numbers, so there is no rule. Its tracker looks
parcels up by their label's barcode, which is often the sending network's number. The example
packages in its API documentation are known to the tracker.

## Links

Tracking links open its tracker with the number in the `trackingNumber` parameter.

## Testing

`npm run test:carriers:live -- carriers/hey-couriers`, with `HEY_COURIERS_TRACKING_NUMBER` and
optionally `HEY_COURIERS_UNKNOWN_NUMBER` set outside the repository.
