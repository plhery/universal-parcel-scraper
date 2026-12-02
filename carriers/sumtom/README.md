# Sumtom

Sumtom (三通供应链, 三通物流有限公司) is a Guangzhou forwarder for cross-border e-commerce parcels. Its site,
sumtom.cn, sends its order search to its ECCANG order system (易仓订单系统) on `119.23.34.110:8088`, which answers
the lookup.

## How it works

1. `direct`: one GET of the order system's tracker, `/default/index/track?trackNos=<number>`, the page its tracking
   form posts to. No session, account or image code is needed: the form on `get-track-detail` asks for an image code
   only for its own POST.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs. The first gets half of the
   budget, so the retry fits in the rest.

The page is read by the ECCANG reader in `eccang.ts`, which other forwarders on the same order system can share.

- The page lists each shipment it finds by its tracking number, the forwarder's waybill or the customer's reference.
  The shipment read is the one whose row names the whole number; a list without it is no answer.
- An unknown number leaves one empty row, which is not found. Any other page, a browser check or a moved route is
  never read as a missing parcel.
- Asked by the waybill or the reference, the row's tracking number is the number the parcel travels under onward.
- The page shows nothing of an unknown number, so a link to it cannot be checked without a found one, and the catalog
  gives the tracker's search page instead.

## Notes

- No Sumtom parcel has been seen. A found page is read in the layout the software gives on
  [CENTEX](../centex/README.md)'s site, and the firm's own texts have not been seen, so a row takes the shared
  wording rules and the rest keep no stage.
- Scans state no offset and come from China and from the destination, so each keeps its wall clock.
- The order system answers over plain HTTP only.

## Limitations

No delivery estimate, weight, sender or recipient.

## Numbers

No public page shows one of its numbers, so there is no rule and the corpus holds no sample. Detection never offers
the carrier: parcels reach it by an explicit carrier or a universal provider's carrier name. The adapter asks for any
number of 6 to 40 letters and digits with a digit.

## Testing

Set `SUMTOM_TRACKING_NUMBER` (and `SUMTOM_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/sumtom`.
