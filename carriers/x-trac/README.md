# X-TRAC

X-TRAC is a logistics company near Chicago that tracks e-commerce parcels in the United States.

## Numbers

Its public API documentation gives a tracking number made of EXTRA and eleven digits as its
example. `x-trac-1` claims EXTRA and eleven digits with high confidence because no other carrier
uses that prefix.

## How it works

1. `direct`: one GET, as the tracking page at `https://www.xtrac-express.com/tracking` sends it, with
   no key, cookie or CAPTCHA: the number as `trackNumbers` to
   `https://www.xtrac-express.com/api/public/tracking/query`.
2. `retry`: one more try when a request fails to reach the tracker or hangs.

The reply is code 200 with a row per number the tracker holds: the number, a status code and the
scans. No row, or the not-found status code, is not found; any other code is a refusal, which is
inconclusive, and HTTP 429 is the API's limit of ten requests a second. The page and the API take
several numbers separated by commas; the adapter asks for one and refuses input with commas. Other
references the tracker may hold are taken as 6 to 40 letters, digits and hyphens, with a digit.

The reply layout comes from X-TRAC's [API documentation](https://www.xtrac-express.com/api-document)
and the tracking page's script: no public page shows a current number, so no found reply has been
seen live.

## Notes

- A scan's time is read as UTC, as the API documentation states.
- The parcel's stage is its status code. A newest scan out for delivery, at customs, after a failed
  attempt or waiting for pickup says more than the code for in transit, and leads instead.
- The tracking page's script shows the town, state and postcode of the destination, which the API
  documentation does not list; they are read when the reply holds them.
- The documentation's example scan gives the label's creation as its place; a place that is one of
  X-TRAC's status wordings is dropped.

## Limitations

- The weight is not read: the documentation gives it in grams and the tracking page shows it in
  pounds. The page's delivery estimate is three days from the visit, not X-TRAC's, and is not read.

## Testing

Set `XTRAC_TRACKING_NUMBER` (and `XTRAC_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/x-trac`.
