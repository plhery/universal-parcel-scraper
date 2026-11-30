# Småfrakt

Småfrakt is a Swedish carrier of parcels and pallets on its own routes in Mälardalen and Stockholm.
It also runs express and direct vans, temperature-controlled courier work with certified sensors,
and ADR transport.

## How it works

Småfrakt's Opter Track & Trace page lives at `smafraktse.opter.cloud`, read by the shared Opter
reader described in [Cargobus's README](../cargobus/README.md):

1. `direct`: `GET /tt/api/internal/<number>`, the page's own request, which answers JSON without a
   session or key.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

An empty `SearchResults` without an `UnknownSearchResult` is the page's answer for a number it does
not know.

## Notes

- Småfrakt's page declares year-first dates, the layout Opter documents, and times in any other
  layout are a schema failure. Rows keep their wall clocks with no instant.
- The page lives at `/TT`; the server's paths ignore case, so the reader's `/tt/api/internal/`
  request reaches it.
- The page shows Opter's statuses in Swedish, which the shared list covers.
- Binding, staging, the signatory and the fields left out are the shared reader's, as Cargobus's
  README describes.

## Limitations

- The found layout is read from Opter's client code; no found reply has been seen. The live check
  covers the request and the not-found answer.

## Numbers

No public page shows a Småfrakt number, so there is no rule and detection never offers the carrier.
The tests use made-up numbers.

## Links

`/TT?keyword=<number>` on `smafraktse.opter.cloud` opens one parcel. Opter hosts many carriers, so
only Småfrakt's subdomain is read.

## Testing

`SMAFRAKT_TRACKING_NUMBER=… SMAFRAKT_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/smafrakt`
