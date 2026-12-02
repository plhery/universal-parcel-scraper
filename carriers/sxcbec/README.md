# SXCBEC

SXCBEC (山西跨境电商物流有限公司) is a Shanxi cross-border e-commerce forwarder. Its site is sxcbec.com, whose
tracking page is `www.sxcbec.com/index/index/tracking.html`.

## How it works

1. `direct`: one `POST https://www.sxcbec.com/index/index/tracking` with `code={number}`, the request the tracking
   page makes, with no cookie or token.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- The reply lists an entry for each number asked, even one the firm does not hold: such an entry carries only the
  number asked, with no waybill, status or row, and is read as not found. Any code but 1 is an unfinished lookup.
- Only the entry whose query, waybill or tracking number is the one asked is read; a reply without it is refused.
- Rows are read as the page reads them: newest first, each with its wall clock, text and place. The entry's
  delivered, out-for-delivery or returned code stages the parcel when no row's wording does. Its destination country
  and its tracking number (跟踪号) are kept. An entry with no row yet is listed without a history.

## Limitations

- No SXCBEC parcel has been seen found under a public number: the found reply is read as the tracking page reads it,
  and rows are staged by the shared wording rules. The live check covers the route and its not-found answer.
- No delivery estimate or weight. The page takes the number from a form, so the catalog has no tracking link.

## Numbers

No public page shows an SXCBEC number, so there is no rule and detection never offers the carrier: parcels reach it
by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and hyphens.

## Testing

Set `SXCBEC_TRACKING_NUMBER` (and `SXCBEC_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/sxcbec`.
