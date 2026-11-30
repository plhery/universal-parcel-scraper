# A2B

A2B (A to B Finland Oy) is a Helsinki courier for companies in Helsinki, Espoo, Vantaa and the Turku
and Tampere regions, with vans and trucks that run on biogas made from waste or on wind power. It
carries express shipments, home deliveries for web shops and temperature-controlled food.

## How it works

A2B's tracker is an Opter Track & Trace page at `a2bfi.opter.cloud`, read by the shared Opter reader
described in [Cargobus's README](../cargobus/README.md):

1. `direct`: `GET /tt/api/internal/<number>`, the page's own request, which answers JSON without a
   session or key.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

An empty `SearchResults` without an `UnknownSearchResult` is the page's answer for a number it does
not know.

## Notes

- A2B's page is in Finnish and declares day-first dates without leading zeros, as `3.4.2026`.
  Times are read in that layout, with or without the zeros, and in Opter's documented year-first
  one; any other layout is a schema failure. Rows keep their wall clocks with no instant.
- Binding, staging, the signatory and the fields left out are the shared reader's, as Cargobus's
  README describes.

## Limitations

- The found layout is read from Opter's client code; no found reply has been seen. The live check
  covers the request and the not-found answer.

## Numbers

No public page shows an A2B number, so there is no rule and detection never offers the
carrier. The tests use made-up numbers.

## Links

`/TT?keyword=<number>` on `a2bfi.opter.cloud` opens one parcel. Opter hosts many carriers, so only A2B's
subdomain is read.

## Testing

`A2B_FI_TRACKING_NUMBER=… A2B_FI_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/a2b-fi`
