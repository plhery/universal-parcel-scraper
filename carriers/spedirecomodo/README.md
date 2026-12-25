# SpedireComodo

SpedireComodo, run by METAXY in Milan, is a shipping service for businesses and private senders. It books shipments
with partner couriers. Tracked through its public tracking page.

## How it works

1. `direct`: a GET of `https://www.spedirecomodo.it/Tracking/GetTracking`, which sets an anti-forgery cookie and gives
   its form's token, then a POST of the order number with that token to `/Tracking/_GetTracking`, as the page's script
   does. It needs no account.
2. `retry`: one more attempt, in a new session, when a request fails to reach the site or hangs. The first gets half of
   the budget, so the retry fits in the rest.

- The tracking block must name the requested whole order; another order is inconclusive.
- An order it does not hold gets "Spedizione non trovata" naming the number, which is not found. A token the site
  refuses, a block page, a refusal, a rate limit or a redirect is never not found.
- Detection does not offer the carrier, so preflight does not ask the adapter.

## Notes

- Rows carry a wall clock and a status, SpedireComodo's own steps and those it copies from the courier, with no code
  or place. Times are returned as `local_time` for the facade to date in Italy.
- The courier shows only as a logo, so the result names no delivery partner.
- The block names the recipient's town and postcode, `receiver_address`, and the weight of an order of one parcel,
  `weight_kg`; under several parcels nothing says whose weight it is. The sender's town, and the order's key for
  printing its label in the block's script, are not read.

## Limitations

- No place, estimate or proof of delivery.
- The adapter takes SpedireComodo order numbers only. The courier's own waybill is tracked by that courier.

## Numbers

Its search page describes its order number as seven digits and a letter, eight letters and digits as GLS's track ids
are, so there is no rule. The sample and its source are in [`numbers.json`](numbers.json).

## Links

The share link the tracking block gives, `spedirecomodo.it/Tracking/GetTracking#TrackingNumber=<number>`, and the
address the search form writes, `spedirecomodo.it/Tracking/Track?trackingNumber=<number>`, both open one order.

## Testing

`npm run test:carriers:live -- carriers/spedirecomodo`, with `SPEDIRECOMODO_TRACKING_NUMBER` and optionally
`SPEDIRECOMODO_UNKNOWN_NUMBER` set outside the repository.
