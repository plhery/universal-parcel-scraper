# QuickTrack Global

QuickTrack Global, also QuickTrack Logistics, is a Hong Kong e-commerce logistics firm: warehousing, fulfilment and
parcel lines from China to the United States, the United Kingdom, the European Union and Australia. Its site,
quicktrackglobal.com, tracks parcels on a service of its dropshipping platform, app.dropshipchinapro.com.

## How it works

1. `direct`: one `GET https://app.dropshipchinapro.com/api/quickTrack/query?trackNo={number}`, as the site's
   tracking page sends it, with no cookie, token or CAPTCHA.
2. `retry`: one more request when the first fails to reach the service or hangs. The first gets half of the budget.

## Notes

- A number the firm does not hold leaves the reply's list empty: only that is not found. A reply that is not a success
  is inconclusive.
- The page draws the first entry: its rows and a status that says delivered when it is 2. The adapter reads the same
  entry, calls the parcel delivered on that status and stages the rows by the shared wording rules otherwise.
- Rows give no zone and are written in several countries: each keeps its wall clock in `local_time`.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the page's script draws. The live check covers
  the route and its not-found answer.
- The reply does not repeat the number in the fields the page reads, so the entry is taken as the number's. No delivery
  estimate, weight or delivery carrier.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier: parcels reach it
by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and hyphens.

## Links

The tracking page looks numbers up in place, so no address names one and the catalog gives no tracking link.

## Testing

Set `QUICKTRACK_GLOBAL_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/quicktrack-global`. The not-found check asks an invented number, or
`QUICKTRACK_GLOBAL_UNKNOWN_NUMBER` when set.
