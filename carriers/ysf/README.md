# YSF

YSF (易斯福, YSF (Shenzhen) Scm Co.,Ltd., YSF Advanced Logistics) is a Shenzhen cross-border forwarder. Its site is
ysf56.com, whose tracking page is `www.ysf56.com/track/`.

## How it works

1. `direct`: one `POST https://www.ysf56.com/proxy.php` with `{"nos":[number],"lan":0}`, as the tracking page asks it,
   with no cookie or token.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- The reply holds one record per number. A record with status -1 and no row is the answer for a number the firm holds
  nothing under; the page badges it "Query failed". A record for another number is refused, and a reply with no
  record, as for a request without a number, is an unfinished lookup.
- Rows are read as the page reads them: sorted latest first, each with its wall clock, text and place. The record's
  own status stages the parcel as delivered (3) or returned (8) only when no row is staged.
- The record's track number is read as the last-mile number when it differs from the one asked. Who signed is read on a
  delivered record, and the destination country as a code or a name. The page's template hides the weight and writes
  it in kilograms, which is read. The delivery date is left out: its row gives the same clock.
- A record with no row yet is listed without a history.

## Limitations

- No YSF parcel has been seen found under a public number: the found reply is read as the tracking page reads it, and
  rows are staged by the shared wording rules. The live check covers the route and its not-found answer.
- No delivery estimate.

## Numbers

No public page shows a YSF number, so there is no rule and detection never offers the carrier: parcels reach it by an
explicit carrier or a universal provider's carrier name. The adapter takes 6 to 30 letters and digits with a digit, as
the page does.

## Links

The catalog links to the tracking page with the number, which it looks up on load.

## Testing

Set `YSF_TRACKING_NUMBER` (and `YSF_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/ysf`.
