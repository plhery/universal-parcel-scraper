# NK Logistic

NK Logistic parcels are tracked on its own tracker.

NK Logistic, run by Nowe Kolory Gołdys, Zabojszcz sp.k. in Warsaw, ships Polish online sellers'
orders to Romania, Hungary, Bulgaria, Greece and Cyprus, with a fulfilment warehouse in Oradea and
local customer support. Its site is nklogistic.pl.

## Numbers

No public page shows one of its parcel numbers or states their layout, so there is no rule.

## How it works

The tracking page posts the number as `parcelNumber`, in JSON, to
`api.nklogistic.pl/noweKoloryParcelApi/api/v1/getParcelHistory/` without a session or CAPTCHA. The
adapter does the same and reads the parcel's statuses: their code, wording and date. A lookup that
fails to reach the tracker or hangs gets one more try.

- A reply with `success` false and the error `ERROR_103` is a number the tracker does not hold: not
  found. The page words it "Nie znaleziono paczki o numerze".
- A parcel with none of the statuses the page shows has no history yet.
- Another error, or statuses of another number, is inconclusive. HTTP 429 is a rate limit; another
  HTTP answer or a web page in place of JSON is an unavailable tracker.

## Notes

- The page shows only the statuses whose code it lists and leaves the others out; the adapter does
  the same. Each code sets its status's stage, as `statuses.json` records it. The wording beside it is
  free text.
- A status date without an offset is kept as a wall clock, as the page shows it.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's script
  reads, and no rule offers NK Logistic.

## Links

Tracking links carry the number as `awb` on the tracker.

## Testing

Set `NK_LOGISTIC_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/nk-logistic`. The not-found check asks an invented number, or
`NK_LOGISTIC_UNKNOWN_NUMBER` when set.
