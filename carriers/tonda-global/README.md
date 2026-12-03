# Tonda Global

Tonda Global (通达全球) is a Qingdao supply-chain company running parcel and charter lines between China, Korea and
Mongolia. Its site is tarrive.com.

## How it works

1. `direct`: one `POST https://api.tarrive.com/track/Track/QueryTrack` with `{hawbCodeList: [number], token}`, the
   request the tracking page at `www.tarrive.com/track` makes. The token is the one the page's script gives every
   visitor. No session or CAPTCHA.
2. `retry`: one more request when the first fails to reach the lookup or hangs. The first gets half of the budget.

## Notes

- An empty list is the answer for a number the firm does not hold. A reply without `success`, such as a refused
  token, is an unfinished lookup.
- Only the order whose `shipperHawbCode` is the number asked is read.
- The page draws an order's rows from `items` (`trackContent`) or from `trackList` (`trackDesc`); the adapter reads
  either. Rows keep their wall clock, newest first, as the reply gives no zone. The consignee's country is kept as the
  destination. An order with no row yet is listed without a history.
- `www.tarrive.com/track` redirects to `/track/` and drops the query, so the catalog link opens `/track/?q=`.

## Limitations

- No Tonda Global waybill has been seen found under a public number: the found reply is read as the tracking page
  reads it, and rows are staged by the shared wording rules. The live check covers the route and its not-found answer.
- The rows name no place. No delivery estimate.

## Numbers

No public page shows a Tonda Global number, so there is no rule and detection never offers the carrier: parcels reach
it by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters and digits.

## Testing

`TONDA_GLOBAL_TRACKING_NUMBER=… TONDA_GLOBAL_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/tonda-global`
