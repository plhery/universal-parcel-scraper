# Cargobus

Cargobus (T Grupp OÜ) is an Estonian parcel and pallet carrier that moves parcels on intercity
buses and by courier, with terminal links to Latvia and Lithuania. Its site is cargobus.ee.

## How it works

Its tracker at cargobusee.opter.cloud is a tenant of the Opter transport system's Track & Trace
page, read by the shared reader in [opter.ts](opter.ts):

1. `direct`: the page's own request, `GET /tt/api/internal/<number>`, which answers JSON without a
   session, key, CAPTCHA or browser. When the reply asks the page to search again in another
   terminology (`ChangeTerminology` with a `DTT_Id`), the reader asks once more at
   `/tt/api/internal/<number>/<DTT_Id>`, as the page does.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

An empty `SearchResults` without an `UnknownSearchResult` is the page's answer for a number it does
not know. A page, a browser check, a redirect or a refused request keeps its failure kind.

## Notes

- An order is bound to the whole number by its freight bill or one of the packages its log lists.
  An order the page found by its own number or a reference the reply does not repeat is
  indeterminate, as is a reply with several orders.
- `UnknownSearchResult` is a package or freight bill the system scanned without an order; the page
  lists its scans, and so does the result.
- Rows are staged by the statuses Opter's documentation lists, in English and the five Nordic and
  Baltic languages its pages use, then by the shared wording rules. The page's delivery progress
  marks an order delivered whatever its office named the proof of delivery.
- Rows keep their wall clocks with no instant, as the reply gives no zone. Times are read in Opter's
  documented year-first layout and the day-first layout Cargobus's page declares; any other layout
  is a schema failure.
- The sender's name, the recipient's name and address and the name on the delivery's proof of
  delivery are kept. The office's settings can hide the recipient, the addresses, or the addresses
  of a delivered order on its page; what they hide is not read.
- The weight is left out because the reply states no unit, and the driver or vehicle because the
  reply does not tell the two apart. The proof of delivery's comment and remark are left out until a
  real reply shows what offices write there. The sender's address, scan positions and the proof of
  delivery's signature and photo are never kept, and the office's estimate is named in
  `unread_estimates`.
- The page's requests to change a delivery date or entry code, sign or rate a delivery are never
  made.

## Limitations

- The found layout is read from Opter's client code; no found reply has been seen. The live check
  covers the request and the not-found answer.
- Cargobus's own proof-of-delivery names are not known beyond the documentation's examples.

## Numbers

Its waybill numbers have no published layout, so there is no rule and detection never offers the
carrier. The one public number, from a court record, is in [numbers.json](numbers.json); the
tracker does not find it. The tests use made-up numbers.

## Links

The tracker opens a number from its `keyword` parameter.

## Testing

`CARGOBUS_TRACKING_NUMBER=… CARGOBUS_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/cargobus`
