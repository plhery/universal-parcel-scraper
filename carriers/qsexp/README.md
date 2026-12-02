# Qishen International Freight

Qishen International Freight (齐申国际货运, 上海齐申国际货运代理有限公司) is a Shanghai forwarder for air freight,
express and duties-paid lines. Its site is qsexp.com, whose tracking page is `www.qsexp.com/TrackQuery/`.

## How it works

1. `direct`: one `POST https://www.qsexp.com/api_trace.php` with `{"noList": number}`, the request the tracking page
   makes. The site relays it to its OMS's guest lookup; no cookie or token is needed.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- The reply lists a waybill for each number asked, even one the OMS does not hold: such a waybill carries only the
  number asked, with no OMS number, state or row, and is read as not found. Any code but 0, or an empty list, is an
  unfinished lookup.
- Only the waybill whose tracking, OMS or reference number is the one asked is read; a reply without it is refused.
- Rows are read as the page reads them: newest first, each with its wall clock, status and place. The waybill's
  delivered or exception state stages the parcel when no row's wording does. Its channel is read as the service and
  its destination as the country. A waybill with no row yet is listed without a history.

## Limitations

- No Qishen International Freight parcel has been seen found under a public number: the found reply is read as the
  tracking page reads it, and rows are staged by the shared wording rules. The live check covers the route and its
  not-found answer.
- No delivery estimate or weight. The page takes the number from a form, so the catalog has no tracking link.

## Numbers

No public page shows a Qishen International Freight number, so there is no rule and detection never offers the
carrier: parcels reach it by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40
letters, digits and hyphens.

## Testing

Set `QSEXP_TRACKING_NUMBER` (and `QSEXP_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/qsexp`.
