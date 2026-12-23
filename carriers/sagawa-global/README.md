# SGH Global Japan

SGH Global Japan, formerly Sagawa Global Express, is SG Holdings' international arm. Its SGX
tracker covers international courier shipments into Japan from the group's stations abroad,
which Sagawa Express delivers after customs. Parcels Sagawa sends abroad from Japan are on
SAGAWA OMS, Sagawa's tracker for international e-commerce shipments, under a twelve-digit
registration number. Tracked through the SGX tracker's page, then SAGAWA OMS's.

## How it works

1. `direct`: one `GET https://tracking.sagawa-sgx.com/sgx/trackeng.asp?ENC=ENG&CAT=AWB&AWB={number}`,
   the address the tracking form on SGH Global Japan's support page opens, with the English
   page. It needs no cookie, token, key or browser. The page echoes the air waybill and lists
   its scans oldest first.
2. `retry`: the same request once more after a failed connection or a timeout.
3. `oms`: for a number SGX does not know, one
   `GET https://e-seller.sagawa-exp.co.jp/Track/Result?mode=9&ids={number}`, the address
   SAGAWA OMS's tracking form opens for a registration number, with the cookie
   `CKSNG_CURRENT_TRACK_LANG=en-US` its language menu sets for English. It needs no token, key or
   browser. When SAGAWA OMS has no data either, SGX's not-found stands.

- An air waybill the tracker does not know is HTTP 200 with `No Record.`, which is not found.
  A Sagawa Express domestic waybill that never went through SGX gets the same answer. A 404 or
  a redirect is a moved route.
- When a lookup matches several records, the tracker lists their air waybills instead of a
  shipment. That answer is inconclusive.
- The tracker matches the whole number only, and the page must echo the number asked.
- The tracker fails with its server's HTTP 500 page for some numbers it cannot read, such as
  all zeros; that stays inconclusive.
- SAGAWA OMS answers an unknown number with HTTP 200 and `No data.` under the number. Its
  panel and its shipment table must both echo the number asked. A redirect or a 404 is a moved
  route.
- Recognition makes the same requests. With no detection rule, preflight does not ask SGX.

## Notes

- Each scan's clock is its station's wall clock to the minute, with no zone. Histories start
  at stations abroad, so the clocks stay `local_time`.
- The history lists the flight's expected arrival at the Japanese airport among the scans. It
  is a forecast and is dropped.
- `CLEARANCE RELEASE` and `Out For Delivery` are in transit. `Out For Delivery` is the
  hand-over to Sagawa Express at the airport, which delivers a day or more later.
- Sagawa Express's scans after the hand-over carry no place of their own: the page shows the
  destination station on them, which is not kept. The `[STAMP]` after `Delivered` says how the
  parcel was received and is dropped.
- The shipper's reference, the origin and destination stations and the proof of delivery are
  not kept.
- Once Sagawa Express has the parcel, the page's footer names its domestic waybill with a link
  to Sagawa Express's tracker. The adapter reports it as the delivery carrier's number, usually
  the air waybill itself, and leaves the lookup to the Sagawa Express adapter.
- The tracker also has an XML endpoint, `xmltrack.asp`, with status codes. Its details mix in
  internal references, so the adapter reads the page.
- SAGAWA OMS lists its rows newest first, by status rather than by clock. Each row has a status
  code, which every language of the page shares, and the stage comes from it. Rows 500 and 550
  are the delivering carrier's scans: their detail is the scan, and a rule that reads its
  wording gives the stage before the code does. On the other rows the detail names a place,
  kept as the location, or the flight's own update.
- SAGAWA OMS's clocks are each place's wall clock to the second, with no zone: the warehouse in
  Japan and the take-off, then the destination country. A scan of the delivering carrier in the
  United States is dated on the clock of the gateway's airport ("RECEIVED LAX Gateway") or of the
  state it ends with. The landing and the clearance name the country alone and are dated on the
  gateway's clock, once the gateway's scan names it. The other rows stay `local_time`.
- The row that hands the parcel to its delivering carrier names it on a line of its own,
  `Last Mile Provider : DHLec Ground` for DHL eCommerce in the United States. The adapter then
  reports DHL eCommerce with the courier number the shipment's table gives. Other delivering
  carriers are not named until a page shows them.
- The shipper's order number, the countries and the company column on SAGAWA OMS are not kept.

## Limitations

- No estimated delivery, weight or service. SGX's scans have no instant.
- The tracker keeps a shipment for about two months after delivery.

## Numbers

SGX air waybills have twelve digits with the Sagawa Express check digit, and the tracker gives
the same number as the Sagawa Express domestic waybill. The sagawa rule already offers Sagawa
Express for that shape, so no rule claims it for SGX. Air waybills from Los Angeles can instead
start with IDA and twelve digits; the IDexpress rule leaves that layout alone, and no rule
claims it because one waybill shows it. The nine-digit references with a hyphenated suffix that
shippers give belong to the tracker's REF# search, not to an air waybill. SAGAWA OMS's
registration numbers have the same twelve-digit layout. The samples and their sources are in
[`numbers.json`](numbers.json).

## Links

`tracking.sagawa-sgx.com/sgx/trackeng.asp?ENC=JPN&CAT=AWB&AWB={number}` opens one air waybill,
as the tracking form on SGH Global Japan's support page builds it. Links that set `CAT` to a
reference or account search carry other identifiers in the same parameter.

`e-seller.sagawa-exp.co.jp/Track/Result?mode=9&ids={number}` opens one SAGAWA OMS registration
number. Other modes ask for an order number or a delivering carrier's number, and a list of
numbers asks for several; those links are left alone.

## Testing

`npm run test:carriers:live -- carriers/sagawa-global`, with `SAGAWA_GLOBAL_TRACKING_NUMBER` and
optionally `SAGAWA_GLOBAL_UNKNOWN_NUMBER` and a SAGAWA OMS registration number in
`SAGAWA_OMS_TRACKING_NUMBER` set outside the repository.
