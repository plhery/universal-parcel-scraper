# ASL

ASL (Advanced & Simple Logistics) of Hong Kong ships and fulfils orders for online sellers, with
offices in mainland China, Vietnam, the United States and the United Kingdom. Its site is asl-global.net.

## How it works

1. `direct`: one `POST https://asl-global.net/api/v1/tracking/track-routings` with `{"trackings":["{number}"]}`, as
   the Track & Trace page sends it, with no cookie, token or CAPTCHA.
2. `retry`: one more request when the first fails to reach the service or hangs. The first gets half of the budget.

## Notes

- The reply has an entry for each number asked, which names it. An entry whose status is `not-found` is the only
  not-found answer; a reply that is not a success, or that lacks the number asked, is inconclusive.
- The page names five statuses: Not Found, Info Received, In Transit, Delivered and Exception. Delivered and Exception
  settle the parcel's stage, unless a row names a failed attempt, a return or customs. Otherwise the rows give the stage
  by the shared wording rules, and Info Received or In Transit stands when no row gives one.
- Row times carry their offset and the page draws them in UTC: each is an instant.
- The page's code defaults to `portal.asl-asia.net`, which redirects to the same service on asl-global.net.
- The service limits how often one address asks and answers beyond that with HTTP 429.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the page's script draws. The live check covers
  the route and its not-found answer.
- No delivery estimate, weight or delivery carrier.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier: parcels reach it
by an explicit carrier or a universal provider's carrier name. The page takes up to twenty numbers, one per line; the
adapter asks one, of 5 to 40 letters, digits and hyphens.

## Links

The page takes numbers only in its form, so no address opens one shipment.

## Testing

Set `ASL_ASIA_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/asl-asia`. The not-found check asks an invented number, or
`ASL_ASIA_UNKNOWN_NUMBER` when set.
