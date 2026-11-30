# itide

itide is a Norwegian courier and freight company at Borgeskogen in Stokke, Vestfold, with a branch
at Alnabru in Oslo. It carries express and courier shipments, parcels and general cargo, and offers
warehousing and third-party logistics.

## How it works

The Spor en sending form on itide's site sends the number to its Opter Track & Trace page at
`itideno.opter.cloud`, read by the shared Opter reader described in [Cargobus's
README](../cargobus/README.md):

1. `direct`: `GET /tt/api/internal/<number>`, the page's own request, which answers JSON without a
   session or key.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

An empty `SearchResults` without an `UnknownSearchResult` is the page's answer for a number it does
not know.

## Notes

- itide's page declares day-first dates; times in that layout or Opter's documented year-first one
  are read, and any other layout is a schema failure. Rows keep their wall clocks with no instant.
- Binding, staging, the signatory and the fields left out are the shared reader's, as Cargobus's
  README describes.

## Limitations

- The found layout is read from Opter's client code; no found reply has been seen. The live check
  covers the request and the not-found answer.

## Numbers

The tracking form's example is a seventeen-digit number. Plain digits are shared with many carriers,
so there is no rule and detection never offers the carrier. The tests use made-up numbers.

## Links

`/tt?keyword=<number>` on `itideno.opter.cloud` opens one parcel. Opter hosts many carriers, so only
itide's subdomain is read.

## Testing

`ITIDE_TRACKING_NUMBER=… ITIDE_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/itide`
