# Alfta Frakt

Alfta Frakt is a transport and logistics company in Alfta, Hälsingland, with warehouses in Stockholm
and Gävle, working across Sweden.

## How it works

Alfta Frakt's Opter Track & Trace page at `alftafraktse.opter.cloud` is read by the shared Opter
reader described in [Cargobus's README](../cargobus/README.md):

1. `direct`: `GET /tt/api/internal/<number>`, the page's own request, which answers JSON without a
   session or key.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

An empty `SearchResults` without an `UnknownSearchResult` is the page's answer for a number it does
not know.

## Notes

- Alfta Frakt's page declares year-first dates, the layout Opter documents, and times in any other
  layout are a schema failure. Rows keep their wall clocks with no instant.
- Binding, staging, the signatory and the fields left out are the shared reader's, as Cargobus's
  README describes.

## Limitations

- The found layout is read from Opter's client code; no found reply has been seen. The live check
  covers the request and the not-found answer.

## Numbers

No public page shows an Alfta Frakt number, so there is no rule and detection never offers the
carrier. The tests use made-up numbers.

## Links

`/tt?keyword=<number>` on `alftafraktse.opter.cloud` opens one parcel. Opter hosts many carriers, so
only Alfta Frakt's subdomain is read.

## Testing

`ALFTA_FRAKT_TRACKING_NUMBER=… ALFTA_FRAKT_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/alfta-frakt`
