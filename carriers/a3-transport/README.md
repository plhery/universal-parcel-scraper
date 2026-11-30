# A3 Transport

A3 Transport is a Norwegian carrier with a terminal in Sandnes, serving Rogaland and parts of
Vestland and Agder. It runs economy routes, express and distribution, and stores goods in its
warehouse.

## How it works

The site's Sporing link opens A3 Transport's Opter Track & Trace page at
`a3transportno.opter.cloud`, read by the shared Opter reader described in
[Cargobus's README](../cargobus/README.md):

1. `direct`: `GET /tt/api/internal/<number>`, the page's own request, which answers JSON without a
   session or key.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

An empty `SearchResults` without an `UnknownSearchResult` is the page's answer for a number it does
not know.

## Notes

- A3 Transport's page declares day-first dates. Times are read in that layout and Opter's documented
  year-first one, and any other layout is a schema failure. Rows keep their wall clocks with no
  instant.
- Binding, staging, the signatory and the fields left out are the shared reader's, as Cargobus's
  README describes.

## Limitations

- The found layout is read from Opter's client code; no found reply has been seen. The live check
  covers the request and the not-found answer.

## Numbers

No public page shows an A3 Transport number, so there is no rule and detection never offers the
carrier. The tests use made-up numbers.

## Links

`/tt?keyword=<number>` on `a3transportno.opter.cloud` opens one parcel. Opter hosts many carriers,
so only A3 Transport's subdomain is read.

## Testing

`A3_TRANSPORT_TRACKING_NUMBER=… A3_TRANSPORT_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/a3-transport`
