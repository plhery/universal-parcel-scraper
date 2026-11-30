# Sandahls

Sandahls is a family-owned Swedish transport group based in Värnamo since 1949. Sandahls Logistik
carries road freight, from business and home deliveries to temperature-controlled, express and
international shipments, and Real Rail Sweden runs its rail freight.

## How it works

Its tracker is its own Opter Track & Trace server at `portal.sandahlsbolagen.se/opter`, read by the
shared Opter reader described in [Cargobus's README](../cargobus/README.md):

1. `direct`: `GET /opter/tt/api/internal/<number>`, the page's own request, which answers JSON
   without a session or key.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

An empty `SearchResults` without an `UnknownSearchResult` is the page's answer for a number it does
not know.

## Notes

- Sandahls' page declares year-first dates, the layout Opter documents, and times in any other
  layout are a schema failure. Rows keep their wall clocks with no instant.
- Binding, staging, the signatory and the fields left out are the shared reader's, as Cargobus's
  README describes.

## Limitations

- The found layout is read from Opter's client code; no found reply has been seen. The live check
  covers the request and the not-found answer.

## Numbers

No public page shows a Sandahls number, so there is no rule and detection never offers the carrier.
The tests use made-up numbers.

## Links

`/opter/TT?keyword=<number>` on `portal.sandahlsbolagen.se` opens one parcel.

## Testing

`SANDAHLS_TRACKING_NUMBER=… SANDAHLS_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/sandahls`
